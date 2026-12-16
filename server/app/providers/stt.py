"""Speech-to-text adapters. One function, five wire formats."""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

from .. import audio as audio_utils
from ..trace import ProviderError
from .http import key_for, request


@dataclass
class STTResult:
    text: str
    language: str = "unknown"
    provider: str = ""
    cost: float = 0.0
    detail: dict[str, Any] = field(default_factory=dict)


MOCK_LINES = [
    "Hey, I was charged twice this month. Can you check that for me?",
    "What is your refund policy for annual plans?",
    "I need to move my delivery to Friday afternoon instead.",
    "Can you explain how the fallback chain works?",
]


async def transcribe(
    *,
    provider: dict[str, Any],
    model_id: str,
    data: bytes | None,
    mime: str,
    language: str,
    timeout: float,
    seed: int = 0,
) -> STTResult:
    wire = provider["wire"]
    pid = provider["id"]

    if wire == "mock":
        return STTResult(
            text=MOCK_LINES[seed % len(MOCK_LINES)], language="en", provider=pid
        )
    if wire == "browser":
        raise ProviderError(
            "browser STT happens in the tab — send the transcript as text",
            provider=pid,
            kind="unsupported",
        )
    if not data:
        raise ProviderError(f"{pid}: no audio received", provider=pid, kind="input")

    key = key_for(provider)
    lang = "" if language in ("", "auto") else language

    if wire == "openai":
        base = provider["base_url"].rstrip("/")
        files = {"file": (f"turn.{audio_utils.extension_for(mime)}", data, mime)}
        form: dict[str, Any] = {"model": model_id, "response_format": "json"}
        if lang:
            form["language"] = lang
        resp = await request(
            "POST",
            f"{base}/audio/transcriptions",
            provider=pid,
            headers=_bearer(key),
            data=form,
            files=files,
            timeout=timeout,
        )
        payload = resp.json()
        return STTResult(
            text=(payload.get("text") or "").strip(),
            language=payload.get("language") or lang or "unknown",
            provider=pid,
        )

    if wire == "deepgram":
        params = {"model": model_id, "smart_format": "true", "punctuate": "true"}
        if lang:
            params["language"] = lang
        resp = await request(
            "POST",
            provider["base_url"],
            provider=pid,
            headers={**_token(key), "Content-Type": mime or "audio/webm"},
            content=data,
            timeout=timeout,
        )
        payload = resp.json()
        try:
            alt = payload["results"]["channels"][0]["alternatives"][0]
        except (KeyError, IndexError) as exc:
            raise ProviderError(f"{pid}: unexpected response shape", provider=pid, kind="parse") from exc
        return STTResult(
            text=(alt.get("transcript") or "").strip(),
            language=payload.get("results", {}).get("channels", [{}])[0].get("detected_language", lang or "unknown"),
            provider=pid,
        )

    if wire == "elevenlabs":
        files = {"file": (f"turn.{audio_utils.extension_for(mime)}", data, mime)}
        form: dict[str, Any] = {"model_id": model_id}
        if lang:
            form["language_code"] = lang
        resp = await request(
            "POST",
            provider["base_url"],
            provider=pid,
            headers={"xi-api-key": key},
            data=form,
            files=files,
            timeout=timeout,
        )
        payload = resp.json()
        return STTResult(
            text=(payload.get("text") or "").strip(),
            language=payload.get("language_code") or lang or "unknown",
            provider=pid,
        )

    raise ProviderError(f"{pid}: wire '{wire}' has no STT adapter", provider=pid, kind="unsupported")


def _bearer(key: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {key}"} if key else {}


def _token(key: str) -> dict[str, str]:
    return {"Authorization": f"Token {key}"} if key else {}
