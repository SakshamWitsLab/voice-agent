"""LLM adapters: OpenAI-compatible wire (most vendors), Anthropic wire, and a mock."""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

from ..trace import ProviderError
from .http import key_for, request


@dataclass
class LLMResult:
    text: str
    prompt_tokens: int = 0
    completion_tokens: int = 0
    provider: str = ""
    cost: float = 0.0
    detail: dict[str, Any] = field(default_factory=dict)


MOCK_REPLIES = [
    "I can help with that. I've flagged the duplicate charge, and the refund lands back on your card in three to five business days.",
    "Annual plans are fully refundable for thirty days, no questions asked. After that we prorate whatever is unused.",
    "Done — the delivery is moved to Friday between two and six. You'll get a text when the driver is twenty minutes out.",
    "Each stage keeps an ordered chain. If the first provider fails, the next one answers and the trace records why.",
]


def _mock_reply(user_text: str, seed: int) -> str:
    text = (user_text or "").strip().lower()
    if any(word in text for word in ("refund", "charge", "billing", "invoice")):
        return MOCK_REPLIES[0]
    if "policy" in text or "plan" in text:
        return MOCK_REPLIES[1]
    if any(word in text for word in ("delivery", "ship", "order", "friday")):
        return MOCK_REPLIES[2]
    return MOCK_REPLIES[seed % len(MOCK_REPLIES)]


async def chat(
    *,
    provider: dict[str, Any],
    model_id: str,
    system: str,
    messages: list[dict[str, str]],
    temperature: float,
    top_p: float,
    max_tokens: int,
    timeout: float,
    seed: int = 0,
) -> LLMResult:
    wire = provider["wire"]
    pid = provider["id"]

    if wire == "mock":
        last_user = next((m["content"] for m in reversed(messages) if m["role"] == "user"), "")
        text = _mock_reply(last_user, seed)
        return LLMResult(
            text=text,
            prompt_tokens=max(1, len(system + last_user) // 4),
            completion_tokens=max(1, len(text) // 4),
            provider=pid,
        )

    key = key_for(provider)

    if wire == "openai":
        base = provider["base_url"].rstrip("/")
        body: dict[str, Any] = {
            "model": model_id,
            "messages": [{"role": "system", "content": system}, *messages],
            "temperature": temperature,
            "top_p": top_p,
            "max_tokens": max_tokens,
        }
        headers = {"Authorization": f"Bearer {key}"} if key else {}
        if pid == "openrouter":
            headers["X-Title"] = "voice-agent"
        resp = await request(
            "POST", f"{base}/chat/completions", provider=pid, headers=headers, json_body=body, timeout=timeout
        )
        payload = resp.json()
        try:
            text = payload["choices"][0]["message"]["content"] or ""
        except (KeyError, IndexError) as exc:
            raise ProviderError(f"{pid}: unexpected completion shape", provider=pid, kind="parse") from exc
        usage = payload.get("usage") or {}
        return LLMResult(
            text=text.strip(),
            prompt_tokens=int(usage.get("prompt_tokens") or 0),
            completion_tokens=int(usage.get("completion_tokens") or 0),
            provider=pid,
        )

    if wire == "anthropic":
        base = provider["base_url"].rstrip("/")
        body = {
            "model": model_id,
            "system": system,
            "messages": _normalize_anthropic(messages),
            "temperature": min(temperature, 1.0),
            "top_p": top_p,
            "max_tokens": max_tokens,
        }
        resp = await request(
            "POST",
            f"{base}/v1/messages",
            provider=pid,
            headers={"x-api-key": key, "anthropic-version": "2023-06-01"},
            json_body=body,
            timeout=timeout,
        )
        payload = resp.json()
        blocks = payload.get("content") or []
        text = "".join(b.get("text", "") for b in blocks if b.get("type") == "text")
        usage = payload.get("usage") or {}
        return LLMResult(
            text=text.strip(),
            prompt_tokens=int(usage.get("input_tokens") or 0),
            completion_tokens=int(usage.get("output_tokens") or 0),
            provider=pid,
        )

    raise ProviderError(f"{pid}: wire '{wire}' has no LLM adapter", provider=pid, kind="unsupported")


def _normalize_anthropic(messages: list[dict[str, str]]) -> list[dict[str, str]]:
    cleaned: list[dict[str, str]] = []
    for msg in messages:
        if not msg.get("content"):
            continue
        if cleaned and cleaned[-1]["role"] == msg["role"]:
            cleaned[-1]["content"] += "\n" + msg["content"]
        else:
            cleaned.append({"role": msg["role"], "content": msg["content"]})
    while cleaned and cleaned[0]["role"] != "user":
        cleaned.pop(0)
    return cleaned or [{"role": "user", "content": "Hello"}]
