"""One gateway to the LLM, over the OpenAI-compatible protocol (design section 13.1).

llama.cpp, LM Studio, Ollama, vLLM and most cloud providers speak this
protocol, so pointing Nana at another model is a .env change, not a code change.
Everything the model returns is treated like untrusted input: constrained at
generation time when the server supports it, and always validated on arrival.
"""
from __future__ import annotations

import json
import re
import time
from dataclasses import dataclass
from typing import Any, TypeVar

import openai
from pydantic import BaseModel, ValidationError

from nana_agents.config import Settings
from nana_agents.errors import LLMOutputError

T = TypeVar("T", bound=BaseModel)

_CODE_FENCE = re.compile(r"^```(?:json)?\s*|\s*```$", re.IGNORECASE)


class _Ping(BaseModel):
    ok: bool
    word: str


@dataclass(frozen=True)
class CheckStep:
    name: str
    ok: bool
    detail: str


class LLMClient:
    def __init__(self, settings: Settings) -> None:
        self._base_url = settings.llm_base_url
        self._model = settings.llm_model
        self._response_format = settings.llm_response_format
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
        mode = response_format or self._response_format
        schema_json = schema.model_json_schema()
        extra: dict[str, Any] = {}
        if mode == "json_schema":
            extra["response_format"] = {"type": "json_schema", "json_schema": {"name": schema.__name__, "schema": schema_json}}
        elif mode == "json_object":
            extra["response_format"] = {"type": "json_object"}
        if mode != "json_schema":
            system = f"{system}\n\nReply with only a JSON object matching this JSON Schema:\n{json.dumps(schema_json)}"

        messages: list[dict[str, str]] = [{"role": "system", "content": system}, {"role": "user", "content": user}]
        last_error = ""
        for _attempt in range(2):
            response = self._client.chat.completions.create(model=self._model, temperature=0, messages=messages, **extra)
            content = (response.choices[0].message.content or "").strip()
            try:
                return schema.model_validate_json(_CODE_FENCE.sub("", content))
            except ValidationError as exc:
                last_error = exc.errors()[0]["msg"] if exc.errors() else str(exc)
                messages += [
                    {"role": "assistant", "content": content},
                    {"role": "user", "content": f"That reply was not valid ({last_error}). Reply again with only the JSON object."},
                ]
        raise LLMOutputError(f"model {self._model!r} returned invalid JSON twice: {last_error}")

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
                model=self._model, temperature=0, messages=[{"role": "user", "content": "Reply with the single word: ready"}]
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
