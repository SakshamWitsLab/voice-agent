"""The orchestrator: chains, retries, circuit breaking, guardrails, memory."""

from __future__ import annotations

import asyncio
import re
import time
import uuid
from dataclasses import dataclass, field
from typing import Any, Awaitable, Callable, TypeVar

from . import config as config_module
from . import registry
from .providers import llm as llm_provider
from .providers import stt as stt_provider
from .providers import tts as tts_provider
from .trace import Attempt, ProviderError, TurnTrace, llm_cost, stt_cost, tts_cost

T = TypeVar("T")

EMAIL_RE = re.compile(r"[\w.+-]+@[\w-]+\.[\w.]+")
PHONE_RE = re.compile(r"\+?\d[\d\s().-]{7,}\d")
CARD_RE = re.compile(r"\b(?:\d[ -]*?){13,16}\b")
PROFANITY = ["damn", "shit", "fuck", "bitch", "asshole", "bastard"]

# provider id -> monotonic timestamp until which we skip it
_BREAKER: dict[str, float] = {}
_SESSIONS: dict[str, list[dict[str, str]]] = {}
MAX_SESSIONS = 64


class PipelineError(Exception):
    def __init__(self, stage: str, message: str, trace: TurnTrace) -> None:
        super().__init__(message)
        self.stage = stage
        self.trace = trace


@dataclass
class TurnResult:
    turn_id: str
    session_id: str
    transcript: str
    reply: str
    language: str = "unknown"
    audio: bytes | None = None
    audio_mime: str = "audio/mpeg"
    audio_url: str | None = None
    trace: TurnTrace = field(default_factory=TurnTrace)
    over_budget: bool = False

    def as_dict(self) -> dict[str, Any]:
        return {
            "turn_id": self.turn_id,
            "session_id": self.session_id,
            "transcript": self.transcript,
            "reply": self.reply,
            "language": self.language,
            "audio_url": self.audio_url,
            "audio_mime": self.audio_mime,
            "over_budget": self.over_budget,
            "trace": self.trace.as_dict(),
        }


# ── circuit breaker ───────────────────────────────────────────────────────
def breaker_open(provider_id: str) -> bool:
    until = _BREAKER.get(provider_id)
    if until is None:
        return False
    if time.monotonic() >= until:
        _BREAKER.pop(provider_id, None)
        return False
    return True


def breaker_snapshot() -> dict[str, int]:
    now = time.monotonic()
    return {k: int(v - now) for k, v in _BREAKER.items() if v > now}


def breaker_reset() -> None:
    _BREAKER.clear()


# ── guardrails ────────────────────────────────────────────────────────────
def redact(text: str) -> str:
    text = EMAIL_RE.sub("[email]", text)
    text = CARD_RE.sub("[card]", text)
    text = PHONE_RE.sub("[phone]", text)
    return text


def mask_profanity(text: str) -> str:
    for word in PROFANITY:
        text = re.sub(rf"\b{word}\b", word[0] + "*" * (len(word) - 2) + word[-1], text, flags=re.I)
    return text


def apply_guardrails(text: str, cfg: config_module.VoiceConfig) -> str:
    if cfg.runtime.pii_redaction:
        text = redact(text)
    if cfg.runtime.profanity_filter:
        text = mask_profanity(text)
    return text


# ── session memory ────────────────────────────────────────────────────────
def history(session_id: str) -> list[dict[str, str]]:
    return _SESSIONS.get(session_id, [])


def remember(session_id: str, user: str, assistant: str, turns: int) -> None:
    if turns <= 0:
        _SESSIONS.pop(session_id, None)
        return
    convo = _SESSIONS.setdefault(session_id, [])
    convo.extend([{"role": "user", "content": user}, {"role": "assistant", "content": assistant}])
    del convo[: max(0, len(convo) - turns * 2)]
    while len(_SESSIONS) > MAX_SESSIONS:
        _SESSIONS.pop(next(iter(_SESSIONS)))


def clear_session(session_id: str) -> None:
    _SESSIONS.pop(session_id, None)


# ── chain runner ──────────────────────────────────────────────────────────
async def _run_chain(
    *,
    stage: str,
    chain: list[str],
    trace: TurnTrace,
    call: Callable[[dict[str, Any]], Awaitable[Any]],
    model_for: Callable[[dict[str, Any]], str],
) -> Any:
    cfg = config_module.current()
    timeout_s = cfg.runtime.timeout_ms / 1000
    retries = max(0, cfg.runtime.retries)
    last_error: Exception | None = None

    for pid in chain:
        provider = registry.get(stage, pid)
        if provider is None:
            trace.add(
                Attempt(stage, pid, "", ok=False, error="unknown provider", kind="config")
            )
            continue
        model_id = model_for(provider)
        if not registry.available(provider):
            trace.add(
                Attempt(
                    stage,
                    pid,
                    model_id,
                    ok=False,
                    error=f"missing {provider.get('key_env')}",
                    kind="missing_key",
                )
            )
            last_error = ProviderError(f"{pid}: missing key", provider=pid, kind="missing_key")
            continue
        if breaker_open(pid):
            trace.add(
                Attempt(stage, pid, model_id, ok=False, error="circuit open", kind="circuit")
            )
            continue

        for try_no in range(retries + 1):
            started = time.perf_counter()
            try:
                result = await asyncio.wait_for(call(provider), timeout=timeout_s)
            except Exception as exc:  # noqa: BLE001 - every failure falls through to the next provider
                ms = int((time.perf_counter() - started) * 1000)
                if isinstance(exc, asyncio.TimeoutError):
                    err = ProviderError(f"{pid}: timed out after {timeout_s:.0f}s", provider=pid, kind="timeout")
                elif isinstance(exc, ProviderError):
                    err = exc
                else:
                    err = ProviderError(f"{pid}: {exc.__class__.__name__} — {exc}", provider=pid, kind="error")
                trace.add(
                    Attempt(
                        stage,
                        pid,
                        model_id,
                        ms=ms,
                        ok=False,
                        error=str(err),
                        kind=err.kind,
                        detail={"try": try_no + 1},
                    )
                )
                last_error = err
                if err.kind in ("unsupported", "input"):
                    break
                continue

            ms = int((time.perf_counter() - started) * 1000)
            _BREAKER.pop(pid, None)
            attempt = Attempt(stage, pid, model_id, ms=ms, ok=True, detail={"try": try_no + 1})
            attempt.cost_usd = float(getattr(result, "cost", 0.0) or 0.0)
            extra = getattr(result, "detail", None)
            if isinstance(extra, dict):
                attempt.detail.update(extra)
            trace.add(attempt)
            return result

        _BREAKER[pid] = time.monotonic() + max(1, cfg.runtime.circuit_breaker_s)

    raise PipelineError(
        stage,
        f"every {stage.upper()} provider failed: {last_error or 'no providers in chain'}",
        trace,
    )


def _chunks(text: str, size: int) -> list[str]:
    if len(text) <= size:
        return [text]
    parts: list[str] = []
    remaining = text
    while remaining:
        cut = remaining.rfind(" ", 0, size)
        if cut < size // 2:
            cut = min(size, len(remaining))
        parts.append(remaining[:cut].strip())
        remaining = remaining[cut:].strip()
    return [p for p in parts if p]


# ── the turn ──────────────────────────────────────────────────────────────
async def run_turn(
    *,
    cfg: config_module.VoiceConfig,
    audio: bytes | None = None,
    mime: str = "audio/webm",
    text: str | None = None,
    session_id: str | None = None,
    duration_ms: int = 0,
) -> TurnResult:
    trace = TurnTrace()
    session_id = session_id or uuid.uuid4().hex[:10]
    turn_id = uuid.uuid4().hex[:10]

    async def _guarded() -> TurnResult:
        # ── STT ──
        if text is not None and text.strip():
            transcript = text.strip()
            language = cfg.stt.language if cfg.stt.language != "auto" else "en"
            trace.add(Attempt("stt", "typed", "-", ok=True, detail={"source": "typed"}))
        else:
            stt_chain = registry.chain("stt", cfg.stt)

            def stt_model(provider: dict[str, Any]) -> str:
                return cfg.stt.model if provider["id"] == cfg.stt.provider else registry.default_model("stt", provider["id"])

            async def do_stt(provider: dict[str, Any]) -> stt_provider.STTResult:
                model_id = stt_model(provider)
                result = await stt_provider.transcribe(
                    provider=provider,
                    model_id=model_id,
                    data=audio,
                    mime=mime,
                    language=cfg.stt.language,
                    timeout=cfg.runtime.timeout_ms / 1000,
                    seed=len(trace.attempts),
                )
                if not result.text:
                    raise ProviderError(
                        f"{provider['id']}: empty transcript", provider=provider["id"], kind="empty"
                    )
                result.cost = stt_cost(
                    registry.model("stt", provider["id"], model_id), duration_ms / 1000
                )
                result.detail.update({"duration_s": round(duration_ms / 1000, 2), "chars": len(result.text)})
                return result

            stt_result = await _run_chain(
                stage="stt", chain=stt_chain, trace=trace, call=do_stt, model_for=stt_model
            )
            transcript = apply_guardrails(stt_result.text, cfg)
            language = stt_result.language

        if not transcript:
            raise PipelineError("stt", "nothing was heard — no transcript", trace)

        # ── LLM ──
        messages = [*history(session_id), {"role": "user", "content": transcript}]
        if cfg.llm.memory_summary and len(messages) > cfg.llm.memory_turns * 2 + 1:
            messages = messages[-cfg.llm.memory_turns * 2 - 1 :]

        def llm_model(provider: dict[str, Any]) -> str:
            return cfg.llm.model if provider["id"] == cfg.llm.provider else registry.default_model("llm", provider["id"])

        async def do_llm(provider: dict[str, Any]) -> llm_provider.LLMResult:
            model_id = llm_model(provider)
            result = await llm_provider.chat(
                provider=provider,
                model_id=model_id,
                system=cfg.llm.system_prompt,
                messages=messages,
                temperature=cfg.llm.temperature,
                top_p=cfg.llm.top_p,
                max_tokens=cfg.llm.max_tokens,
                timeout=cfg.runtime.timeout_ms / 1000,
                seed=len(trace.attempts),
            )
            if not result.text:
                raise ProviderError(f"{provider['id']}: empty completion", provider=provider["id"], kind="empty")
            result.cost = llm_cost(
                registry.model("llm", provider["id"], model_id),
                result.prompt_tokens,
                result.completion_tokens,
            )
            result.detail.update(
                {"prompt_tokens": result.prompt_tokens, "completion_tokens": result.completion_tokens}
            )
            return result

        llm_result = await _run_chain(
            stage="llm", chain=registry.chain("llm", cfg.llm), trace=trace, call=do_llm, model_for=llm_model
        )
        reply = apply_guardrails(llm_result.text, cfg)

        # ── TTS ──
        audio_bytes: bytes | None = None
        audio_mime = "audio/mpeg"

        def tts_model(provider: dict[str, Any]) -> str:
            return cfg.tts.model if provider["id"] == cfg.tts.provider else registry.default_model("tts", provider["id"])

        def voice_for(provider: dict[str, Any]) -> str:
            return cfg.tts.voice if provider["id"] == cfg.tts.provider else registry.default_voice(provider["id"])

        async def do_tts(provider: dict[str, Any]) -> tts_provider.TTSResult:
            model_id = tts_model(provider)
            pieces = (
                _chunks(reply, max(60, cfg.tts.chunk_chars))
                if cfg.tts.streaming and cfg.tts.format == "mp3"
                else [reply]
            )
            blobs: list[bytes] = []
            mime_out = "audio/mpeg"
            first_ms: int | None = None
            for idx, piece in enumerate(pieces):
                started = time.perf_counter()
                result = await tts_provider.synthesize(
                    provider=provider,
                    model_id=model_id,
                    voice=voice_for(provider),
                    text=piece,
                    speed=cfg.tts.speed,
                    pitch=cfg.tts.pitch,
                    style=cfg.tts.style,
                    fmt=cfg.tts.format,
                    sample_rate=cfg.tts.sample_rate,
                    timeout=cfg.runtime.timeout_ms / 1000,
                )
                if first_ms is None:
                    first_ms = int((time.perf_counter() - started) * 1000)
                blobs.append(result.data)
                mime_out = result.mime
            cost = tts_cost(registry.model("tts", provider["id"], model_id), len(reply))
            return tts_provider.TTSResult(
                data=b"".join(blobs),
                mime=mime_out,
                provider=provider["id"],
                cost=cost,
                detail={"first_audio_ms": first_ms, "chunks": len(pieces), "chars": len(reply)},
            )

        try:
            tts_result = await _run_chain(
                stage="tts",
                chain=registry.chain("tts", cfg.tts),
                trace=trace,
                call=do_tts,
                model_for=tts_model,
            )
            audio_bytes = tts_result.data
            audio_mime = tts_result.mime
        except PipelineError as exc:
            trace.warn(f"TTS unavailable, returning text only ({exc})")

        remember(session_id, transcript, reply, cfg.llm.memory_turns)

        over_budget = trace.total_cost_usd > cfg.runtime.max_turn_usd
        if over_budget:
            trace.warn(
                f"turn cost ${trace.total_cost_usd:.4f} exceeds the ${cfg.runtime.max_turn_usd:.4f} cap"
            )

        return TurnResult(
            turn_id=turn_id,
            session_id=session_id,
            transcript=transcript,
            reply=reply,
            language=language,
            audio=audio_bytes,
            audio_mime=audio_mime,
            trace=trace,
            over_budget=over_budget,
        )

    try:
        return await asyncio.wait_for(_guarded(), timeout=cfg.runtime.max_turn_seconds)
    except asyncio.TimeoutError as exc:
        trace.warn(f"turn exceeded {cfg.runtime.max_turn_seconds}s")
        raise PipelineError("runtime", "turn exceeded the time budget", trace) from exc
