"""One gateway to the LLM (design section 13.1).

llama.cpp, LM Studio, Ollama, vLLM and most cloud providers speak the OpenAI-compatible
protocol, so pointing Nana at another model is a .env change, not a code change. Claude has
its own API, so ClaudeClient below talks to it through Anthropic's own SDK. `make_client` picks.
Everything the model returns is treated like untrusted input: constrained at
generation time when the server supports it, and always validated on arrival.
"""
from __future__ import annotations

import json
import logging
import re
import time
from dataclasses import dataclass
from typing import Any, Protocol, TypeVar
from urllib.parse import urlsplit

import openai
from pydantic import BaseModel, ValidationError

from nana_agents.config import Settings
from nana_agents.errors import LLMOutputError, PromptTooLong

log = logging.getLogger(__name__)

T = TypeVar("T", bound=BaseModel)

_CODE_FENCE = re.compile(r"^```(?:json)?\s*|\s*```$", re.IGNORECASE)
_TOO_LONG = re.compile(r"context (?:size|length|window)|maximum context|too many tokens|prompt is too long", re.IGNORECASE)
_LOOPBACK = {"127.0.0.1", "localhost", "::1"}
CHARS_PER_TOKEN = 3.5
# Room kept for the answer (and a thinking model's working) when we know how much the model can hold.
ANSWER_TOKENS = 1500
# Thinking models can think for thousands of words. llama.cpp honours this cap (it has used both names).
LOCAL_THINKING = {"reasoning_budget_tokens": 1024, "thinking_budget_tokens": 1024}
# Our questions are short. Gemini thinks at "medium" unless told, which is slower and costs more.
GEMINI_THINKING = {"reasoning_effort": "low"}
_GEMINI_HOST = "generativelanguage.googleapis.com"


class _Ping(BaseModel):
    ok: bool
    word: str


@dataclass(frozen=True)
class CheckStep:
    name: str
    ok: bool
    detail: str


@dataclass(frozen=True)
class Reply:
    text: str
    tokens: int | None  # prompt + answer as the server counted them; None when it did not say


class Meter(Protocol):
    """Watches spending. `before` raises to stop a call that must not happen, and says how many tokens
    are left for the answer; `after` records what the call cost."""

    def before(self, prompt_tokens: int) -> int: ...

    def after(self, tokens: int, *, estimated: bool) -> None: ...


def is_gemini(base_url: str) -> bool:
    return urlsplit(base_url).hostname == _GEMINI_HOST


def estimate_tokens(text: str) -> int:
    return int(len(text) / CHARS_PER_TOKEN) + 1


def strip_thinking(content: str) -> str:
    """Drop a thinking model's working. Some servers leave it in the answer, sometimes without the opening tag."""
    if "</think>" in content:
        content = content.rsplit("</think>", 1)[1]
    elif content.lstrip().startswith("<think>"):
        return ""
    return content.strip()


class LLMClient:
    """Any OpenAI-compatible server."""

    def __init__(self, settings: Settings, *, meter: Meter | None = None, context_tokens: int | None = None) -> None:
        self._base_url = settings.llm_base_url
        self._model = settings.llm_model
        self._response_format = settings.llm_response_format
        self._meter = meter
        self._context_tokens = context_tokens
        gemini = is_gemini(settings.llm_base_url)
        local = urlsplit(settings.llm_base_url).hostname in _LOOPBACK
        self._thinking = LOCAL_THINKING if local else GEMINI_THINKING if gemini else None
        # "auto" finds out whether the server takes the thinking option; Google documents that Gemini does.
        self._limit_thinking = gemini and settings.llm_response_format != "auto"
        # Google calls temperature deprecated for Gemini 3 and later.
        self._sampling: dict[str, Any] = {} if gemini else {"temperature": 0}
        self._connect(settings)

    def _connect(self, settings: Settings) -> None:
        self._client = openai.OpenAI(
            base_url=settings.llm_base_url,
            api_key=settings.llm_api_key or "not-needed-for-local",
            timeout=settings.llm_timeout_s,
            max_retries=1,
        )

    @property
    def model(self) -> str:
        return self._model

    def complete_json(self, system: str, user: str, schema: type[T], *, response_format: str | None = None) -> T:
        """Ask for JSON matching `schema`; validate it; on a bad reply, ask once more with the error."""
        messages: list[dict[str, str]] = [{"role": "user", "content": user}]
        last_error = ""
        for _attempt in range(2):
            content = self._metered(system, messages, schema, response_format or self._response_format)
            try:
                return schema.model_validate_json(_CODE_FENCE.sub("", content))
            except ValidationError as exc:
                last_error = exc.errors()[0]["msg"] if exc.errors() else str(exc)
                messages += [
                    {"role": "assistant", "content": content or "(empty reply)"},
                    {"role": "user", "content": f"That reply was not valid ({last_error}). Reply again with only the JSON object."},
                ]
        raise LLMOutputError(f"model {self._model!r} returned invalid JSON twice: {last_error}")

    def _metered(self, system: str, messages: list[dict[str, str]], schema: type[BaseModel], mode: str) -> str:
        prompt = estimate_tokens(system + json.dumps(schema.model_json_schema()) + "".join(m["content"] for m in messages))
        if self._context_tokens and prompt + ANSWER_TOKENS > self._context_tokens:
            raise PromptTooLong(f"this needs about {prompt + ANSWER_TOKENS} tokens and the model can hold {self._context_tokens}")
        if self._meter:
            self._answer_limit = self._meter.before(prompt)
        reply = self._ask(system, messages, schema, mode)
        if self._meter:
            self._meter.after(reply.tokens or prompt + estimate_tokens(reply.text), estimated=not reply.tokens)
        return strip_thinking(reply.text)

    def _ask(self, system: str, messages: list[dict[str, str]], schema: type[BaseModel], mode: str) -> Reply:
        """One request. "auto" tries the strictest JSON mode first and steps down when the server refuses it."""
        modes = ("json_schema", "json_object", "none") if mode == "auto" else (mode,)
        for step, current in enumerate(modes):
            try:
                reply = self._send(system, messages, schema, current, limit_thinking=mode == "auto" and step < 2)
            except openai.BadRequestError as exc:
                if _TOO_LONG.search(str(exc)):
                    raise PromptTooLong(f"the model says the text is too long: {str(exc)[:200]}") from exc
                if step + 1 == len(modes) or re.search(r"api.?key", str(exc), re.IGNORECASE):
                    raise
                log.info("the AI server refused JSON mode %s, trying the next one", current)
                continue
            if mode == "auto":
                self._response_format = current  # remember what worked, so the next call asks once
                self._limit_thinking = step < 2
            return reply
        raise AssertionError("unreachable: the last mode either returns or raises")

    _answer_limit: int | None = None

    def _send(self, system: str, messages: list[dict[str, str]], schema: type[BaseModel], mode: str, *, limit_thinking: bool) -> Reply:
        schema_json = schema.model_json_schema()
        options: dict[str, Any] = {}
        if mode == "json_schema":
            options["response_format"] = {"type": "json_schema", "json_schema": {"name": schema.__name__, "schema": schema_json}}
        elif mode == "json_object":
            options["response_format"] = {"type": "json_object"}
        if mode != "json_schema":
            system = f"{system}\n\nReply with only a JSON object matching this JSON Schema:\n{json.dumps(schema_json)}"
        if self._thinking and (limit_thinking or self._limit_thinking):
            options["extra_body"] = self._thinking
        response = self._client.chat.completions.create(
            model=self._model, messages=[{"role": "system", "content": system}, *messages], **self._sampling, **options,
        )
        usage = response.usage
        return Reply(text=(response.choices[0].message.content or "").strip(), tokens=usage.total_tokens if usage else None)

    def check(self) -> list[CheckStep]:
        """Phase 0 smoke test: is the server there, does it answer, can it return schema-valid JSON?"""
        steps: list[CheckStep] = []
        try:
            models = [model.id for model in self._client.models.list().data]
            steps.append(CheckStep("server reachable", True, f"{self._base_url} lists models: {models or 'none'}"))
        except openai.APIConnectionError as exc:
            steps.append(CheckStep("server reachable", False, f"cannot connect to {self._base_url} ({exc.__cause__ or exc})"))
            return steps
        except openai.APIStatusError as exc:
            steps.append(CheckStep("server reachable", True, f"/models answered {exc.status_code}; trying chat anyway"))

        try:
            started = time.monotonic()
            reply = self._client.chat.completions.create(
                model=self._model, messages=[{"role": "user", "content": "Reply with the single word: ready"}],
                **self._sampling, **({"extra_body": self._thinking} if self._limit_thinking else {}),
            )
            text = (reply.choices[0].message.content or "").strip()
            steps.append(CheckStep("plain chat", bool(text), f"{time.monotonic() - started:.1f}s, replied {text[:40]!r}"))
        except openai.OpenAIError as exc:
            steps.append(CheckStep("plain chat", False, str(exc)))
            return steps

        for mode in ("json_schema", "json_object", "none"):
            try:
                started = time.monotonic()
                result = self.complete_json("You are a test endpoint.", 'Return ok=true and word="nana".', _Ping, response_format=mode)
                steps.append(CheckStep(f"JSON output ({mode})", result.ok, f"{time.monotonic() - started:.1f}s; set NANA_LLM_RESPONSE_FORMAT={mode}"))
                break
            except (LLMOutputError, openai.OpenAIError) as exc:
                steps.append(CheckStep(f"JSON output ({mode})", False, str(exc)[:200]))
        return steps


CLAUDE_HOST = "api.anthropic.com"
CLAUDE_MAX_TOKENS = 16_000


class ClaudeClient(LLMClient):
    """Claude, through Anthropic's own SDK: its OpenAI-compatible endpoint is only meant for trying models out."""

    def _connect(self, settings: Settings) -> None:
        import anthropic  # imported here so people who use another provider never load it

        self._anthropic = anthropic
        self._claude = anthropic.Anthropic(
            base_url=settings.llm_base_url.removesuffix("/v1"), api_key=settings.llm_api_key,
            timeout=settings.llm_timeout_s, max_retries=2,
        )

    def _ask(self, system: str, messages: list[dict[str, str]], schema: type[BaseModel], mode: str) -> Reply:
        response = self._claude.messages.create(
            model=self._model, max_tokens=min(CLAUDE_MAX_TOKENS, self._answer_limit or CLAUDE_MAX_TOKENS), system=system, messages=messages,
            output_config={
                "effort": "low",  # short, checked JSON answers; thinking is billed as output
                "format": {"type": "json_schema", "schema": self._anthropic.transform_schema(schema)},
            },
        )
        usage = response.usage
        tokens = usage.input_tokens + usage.output_tokens
        if response.stop_reason != "end_turn":
            # Billed all the same, so it must reach the meter before we give up on it.
            if self._meter:
                self._meter.after(tokens, estimated=False)
            raise LLMOutputError(CLAUDE_STOPS.get(response.stop_reason or "", f"Claude stopped early ({response.stop_reason})"))
        text = next((block.text for block in reversed(response.content) if block.type == "text"), "")
        return Reply(text=text, tokens=tokens)

    def check(self) -> list[CheckStep]:
        try:
            started = time.monotonic()
            result = self.complete_json("You are a test endpoint.", 'Return ok=true and word="nana".', _Ping)
            return [CheckStep("Claude answers", True, f"{self._model} at {self._base_url}"),
                    CheckStep("JSON output (Claude)", result.ok, f"{time.monotonic() - started:.1f}s")]
        except (LLMOutputError, self._anthropic.AnthropicError) as exc:
            return [CheckStep("Claude answers", False, str(exc)[:200])]


CLAUDE_STOPS = {
    "refusal": "Claude declined this request",
    "max_tokens": "Claude ran out of room before it finished its answer",
    "model_context_window_exceeded": "the text is too long for this Claude model",
    "schema_enforcement_failed": "Claude could not give an answer in the shape Nana needs",
}


def make_client(settings: Settings, *, meter: Meter | None = None, context_tokens: int | None = None) -> LLMClient:
    claude = settings.llm_provider == "claude" or urlsplit(settings.llm_base_url).hostname == CLAUDE_HOST
    return (ClaudeClient if claude else LLMClient)(settings, meter=meter, context_tokens=context_tokens)
