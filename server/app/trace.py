"""Per-turn trace: every attempt, every millisecond, every cent."""

from __future__ import annotations

import time
from dataclasses import dataclass, field
from typing import Any


class ProviderError(Exception):
    """A single provider attempt failed. The chain moves on."""

    def __init__(self, message: str, *, provider: str = "", kind: str = "error") -> None:
        super().__init__(message)
        self.provider = provider
        self.kind = kind


@dataclass
class Attempt:
    stage: str
    provider: str
    model: str
    ms: int = 0
    ok: bool = False
    error: str | None = None
    kind: str | None = None
    cost_usd: float = 0.0
    detail: dict[str, Any] = field(default_factory=dict)

    def as_dict(self) -> dict[str, Any]:
        return {
            "stage": self.stage,
            "provider": self.provider,
            "model": self.model,
            "ms": self.ms,
            "ok": self.ok,
            "error": self.error,
            "kind": self.kind,
            "cost_usd": round(self.cost_usd, 6),
            "detail": self.detail,
        }


@dataclass
class TurnTrace:
    started: float = field(default_factory=time.perf_counter)
    attempts: list[Attempt] = field(default_factory=list)
    stage_ms: dict[str, int] = field(default_factory=dict)
    warnings: list[str] = field(default_factory=list)
    total_cost_usd: float = 0.0

    def add(self, attempt: Attempt) -> None:
        self.attempts.append(attempt)
        self.total_cost_usd += attempt.cost_usd
        if attempt.ok:
            self.stage_ms[attempt.stage] = self.stage_ms.get(attempt.stage, 0) + attempt.ms

    def warn(self, message: str) -> None:
        self.warnings.append(message)

    def as_dict(self) -> dict[str, Any]:
        return {
            "attempts": [a.as_dict() for a in self.attempts],
            "stage_ms": self.stage_ms,
            "warnings": self.warnings,
            "total_ms": int((time.perf_counter() - self.started) * 1000),
            "cost_usd": round(self.total_cost_usd, 6),
        }


def stt_cost(model: dict[str, Any] | None, duration_s: float) -> float:
    if not model:
        return 0.0
    return (model.get("price", 0.0) or 0.0) * (duration_s / 60.0)


def llm_cost(model: dict[str, Any] | None, prompt_tokens: int, completion_tokens: int) -> float:
    if not model:
        return 0.0
    return (
        prompt_tokens * (model.get("price_in", 0.0) or 0.0)
        + completion_tokens * (model.get("price_out", 0.0) or 0.0)
    ) / 1_000_000


def tts_cost(model: dict[str, Any] | None, chars: int) -> float:
    if not model:
        return 0.0
    return chars * (model.get("price", 0.0) or 0.0) / 1_000_000
