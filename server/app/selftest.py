"""Free, cheap key probes. No tokens are spent here."""

from __future__ import annotations

import time
from typing import Any

from . import config, registry
from .providers.http import key_for, request
from .trace import ProviderError

# provider id -> (stage, method, url, auth style)
PROBES: dict[str, tuple[str, str, str]] = {
    "openai": ("GET", "/models", "bearer"),
    "groq": ("GET", "/models", "bearer"),
    "openrouter": ("GET", "/models", "bearer"),
    "anthropic": ("GET", "/v1/models", "anthropic"),
    "elevenlabs": ("GET", "/user", "elevenlabs"),
    "deepgram": ("GET", "https://api.deepgram.com/v1/projects", "token"),
    "cartesia": ("GET", "https://api.cartesia.ai/voices", "cartesia"),
    "ollama": ("GET", "http://localhost:11434/api/tags", "none"),
    "faster-whisper": ("GET", "http://localhost:8001/v1/models", "none"),
    "piper": ("GET", "http://localhost:8002/v1/models", "none"),
}

STATIC_BASE = {
    "gemini": "https://generativelanguage.googleapis.com/v1beta/models",
}


def _headers(style: str, key: str) -> dict[str, str]:
    if style == "bearer":
        return {"Authorization": f"Bearer {key}"}
    if style == "anthropic":
        return {"x-api-key": key, "anthropic-version": "2023-06-01"}
    if style == "elevenlabs":
        return {"xi-api-key": key}
    if style == "token":
        return {"Authorization": f"Token {key}"}
    if style == "cartesia":
        return {"X-API-Key": key, "Cartesia-Version": "2024-06-10"}
    return {}


async def probe(stage: str, provider: dict[str, Any]) -> dict[str, Any]:
    pid = provider["id"]
    key = key_for(provider)
    base = {"stage": stage, "provider": pid, "label": provider["label"]}

    if provider["wire"] in ("mock", "browser"):
        return {**base, "status": "keyless", "ms": 0, "detail": "local, nothing to probe"}
    if pid == "edge":
        return {**base, "status": "keyless", "ms": 0, "detail": "no credentials required"}
    if provider.get("key_env") and not key:
        return {**base, "status": "missing", "ms": 0, "detail": f"{provider['key_env']} not set"}

    if pid == "gemini":
        url = f"{STATIC_BASE['gemini']}?key={key}"
        method, style = "GET", "none"
    elif pid in PROBES:
        method, path, style = PROBES[pid]
        url = path if path.startswith("http") else provider["base_url"].rstrip("/") + path
        if pid == "cartesia":
            url = "https://api.cartesia.ai/voices"
    else:
        return {**base, "status": "skip", "ms": 0, "detail": "no probe defined"}

    started = time.perf_counter()
    try:
        await request(method, url, provider=pid, headers=_headers(style, key), timeout=8.0)
        return {
            **base,
            "status": "ok",
            "ms": int((time.perf_counter() - started) * 1000),
            "detail": "credentials accepted",
        }
    except ProviderError as exc:
        return {
            **base,
            "status": "fail",
            "ms": int((time.perf_counter() - started) * 1000),
            "detail": str(exc)[:200],
        }


async def run() -> dict[str, Any]:
    results: list[dict[str, Any]] = []
    cache: dict[str, dict[str, Any]] = {}
    for stage in registry.STAGES:
        for provider in registry.providers(stage):
            # Probe each vendor once, but report it under every stage it serves.
            if provider["id"] not in cache:
                cache[provider["id"]] = await probe(stage, provider)
            results.append({**cache[provider["id"]], "stage": stage, "label": provider["label"]})
    return {
        "keys": config.key_map(),
        "results": results,
        "ok": sum(1 for r in results if r["status"] in ("ok", "keyless")),
    }
