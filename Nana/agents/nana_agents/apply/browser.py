"""The visible browser window Nana fills forms in, and leaves open for you to review and submit.

Nana starts its own Edge (or Chrome) with a separate profile folder (Nana/browser-profile), so it
never touches your everyday browser profile, cookies or saved passwords. The browser listens for
automation on 127.0.0.1 only. Nana connects, fills a new tab, then disconnects: the window stays
open after the task ends, and you click Submit there yourself.
"""
from __future__ import annotations

import logging
import os
import socket
import subprocess
import sys
import time
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path

from playwright.sync_api import Page, sync_playwright

from nana_agents.config import Settings
from nana_agents.errors import PermanentError

log = logging.getLogger(__name__)

_CANDIDATES = (
    r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
    r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
    r"C:\Program Files\Google\Chrome\Application\chrome.exe",
    r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
    "/usr/bin/microsoft-edge",
    "/usr/bin/google-chrome",
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
)


def find_browser(settings: Settings) -> Path:
    if settings.browser_path is not None:
        if settings.browser_path.exists():
            return settings.browser_path
        raise PermanentError(f"NANA_BROWSER_PATH points to {settings.browser_path}, which does not exist.")
    for candidate in _CANDIDATES:
        if Path(candidate).exists():
            return Path(candidate)
    raise PermanentError("No Edge or Chrome found. Install one, or set NANA_BROWSER_PATH in .env to its .exe.")


def _listening(port: int) -> bool:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.settimeout(0.5)
        return sock.connect_ex(("127.0.0.1", port)) == 0


def ensure_browser(settings: Settings) -> None:
    """Start Nana's browser window unless it is already open."""
    port = settings.browser_debug_port
    if _listening(port):
        return
    exe = find_browser(settings)
    settings.browser_profile_dir.mkdir(parents=True, exist_ok=True)
    args = [f"--remote-debugging-port={port}", f"--user-data-dir={settings.browser_profile_dir}",
            "--no-first-run", "--no-default-browser-check", "about:blank"]
    # No inherited handles: the browser must not hold the worker's console or log pipes open.
    quiet = {"stdin": subprocess.DEVNULL, "stdout": subprocess.DEVNULL, "stderr": subprocess.DEVNULL, "close_fds": True}
    if sys.platform == "win32":
        # `start` makes the browser outlive the worker: stop-nana.bat ends the worker's process tree,
        # and a form you are still reviewing must not close with it.
        subprocess.Popen(["cmd", "/c", "start", "", str(exe), *args], creationflags=subprocess.CREATE_NO_WINDOW, **quiet)
    else:
        subprocess.Popen([str(exe), *args], start_new_session=True, env=os.environ.copy(), **quiet)
    deadline = time.monotonic() + 30
    while not _listening(port):
        if time.monotonic() > deadline:
            raise RuntimeError(f"Started {exe.name} but it did not open port {port} within 30 s. "
                               "If that Edge profile is already open without automation, close that window and retry.")
        time.sleep(0.5)
    log.info("opened Nana's browser window (%s, profile %s)", exe.name, settings.browser_profile_dir)


@contextmanager
def form_page(settings: Settings) -> Iterator[Page]:
    """A new tab in Nana's browser window. It stays open after this block; Playwright only disconnects."""
    ensure_browser(settings)
    with sync_playwright() as p:
        browser = p.chromium.connect_over_cdp(f"http://127.0.0.1:{settings.browser_debug_port}", timeout=30000)
        context = browser.contexts[0] if browser.contexts else browser.new_context()
        yield context.new_page()
