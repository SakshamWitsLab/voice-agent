"""Shared HTTP plumbing for provider adapters."""

from __future__ import annotations

import json
import os
from typing import Any

import httpx

from ..trace import ProviderError


def key_for(provider: dict[str, Any]) -> str:
    """Read a provider's key at call time, so a .env edit is picked up live."""
    env = provider.get("key_env")
    return os.environ.get(env, "").strip() if env else ""


def _summarize(resp: httpx.Response) -> str:
    try:
        payload: Any = resp.json()
    except (json.JSONDecodeError, ValueError):
        return resp.text[:220].strip() or "no body"
    if isinstance(payload, dict):
        err = payload.get("error")
        if isinstance(err, dict):
            return str(err.get("message") or err)[:220]
        if err:
            return str(err)[:220]
        for key in ("message", "detail", "error_message"):
            if payload.get(key):
                return str(payload[key])[:220]
    return json.dumps(payload)[:220]


async def request(
    method: str,
    url: str,
    *,
    provider: str,
    headers: dict[str, str] | None = None,
    json_body: dict[str, Any] | None = None,
    content: bytes | None = None,
    data: dict[str, Any] | None = None,
    files: dict[str, Any] | None = None,
    timeout: float = 15.0,
) -> httpx.Response:
    try:
        async with httpx.AsyncClient(timeout=timeout, follow_redirects=True) as client:
            resp = await client.request(
                method,
                url,
                headers=headers,
                json=json_body,
                content=content,
                data=data,
                files=files,
            )
    except httpx.TimeoutException as exc:
        raise ProviderError(f"{provider}: timed out after {timeout:.0f}s", provider=provider, kind="timeout") from exc
    except httpx.HTTPError as exc:
        raise ProviderError(f"{provider}: unreachable ({exc.__class__.__name__})", provider=provider, kind="network") from exc

    if resp.status_code >= 400:
        raise ProviderError(
            f"{provider}: HTTP {resp.status_code} — {_summarize(resp)}",
            provider=provider,
            kind="http",
        )
    return resp
