"""HTTP surface: config, catalog, turns, previews, export, selftest."""

from __future__ import annotations

import time
from typing import Any

from fastapi import APIRouter, Depends, File, Form, Header, HTTPException, UploadFile
from fastapi.responses import PlainTextResponse, Response
from pydantic import BaseModel, Field

from . import audio as audio_utils
from . import config as config_module
from . import export, pipeline, registry, selftest
from . import providers
from .trace import ProviderError

router = APIRouter(prefix="/api")
STARTED = time.time()


# ── auth ──────────────────────────────────────────────────────────────────
def require_key(x_voice_key: str | None = Header(default=None)) -> None:
    expected = config_module.current().runtime.api_key
    if expected and x_voice_key != expected:
        raise HTTPException(status_code=401, detail="invalid or missing X-Voice-Key")


# ── payloads ──────────────────────────────────────────────────────────────
class TurnRequest(BaseModel):
    text: str | None = None
    session_id: str | None = None
    duration_ms: int = 0


class PreviewTTSRequest(BaseModel):
    text: str = Field(min_length=1, max_length=2000)
    provider: str | None = None
    model: str | None = None
    voice: str | None = None
    speed: float | None = None
    pitch: float | None = None
    style: str | None = None


# ── state ─────────────────────────────────────────────────────────────────
def _state() -> dict[str, Any]:
    cfg = config_module.current()
    return {
        "config": cfg.model_dump(),
        "env": config_module.flat(cfg),
        "env_text": config_module.env_text(cfg),
        "warnings": registry.validate(cfg),
        "keys": config_module.key_map(),
        "breaker": pipeline.breaker_snapshot(),
    }


@router.get("/health")
async def health() -> dict[str, Any]:
    cfg = config_module.current()
    chains = {stage: registry.chain(stage, getattr(cfg, stage)) for stage in registry.STAGES}
    live = {
        stage: [
            pid
            for pid in registry.chain(stage, getattr(cfg, stage))
            if (p := registry.get(stage, pid)) and registry.available(p)
        ]
        for stage in registry.STAGES
    }
    return {
        "ok": True,
        "version": __import__("app").__version__,
        "uptime_s": int(time.time() - STARTED),
        "chains": chains,
        "live": live,
        "keys": config_module.key_map(),
        "breaker": pipeline.breaker_snapshot(),
    }


@router.get("/catalog")
async def catalog() -> dict[str, Any]:
    return registry.full_catalog()


@router.get("/config")
async def get_config() -> dict[str, Any]:
    return _state()


@router.put("/config")
async def put_config(payload: config_module.VoiceConfig) -> dict[str, Any]:
    cfg = config_module.apply(payload)
    return _state()


@router.post("/config/reset")
async def reset_config() -> dict[str, Any]:
    config_module.apply(registry.smart_defaults())
    return _state()


@router.get("/voices/{provider_id}")
async def voices(provider_id: str) -> dict[str, Any]:
    provider = registry.get("tts", provider_id)
    if not provider:
        raise HTTPException(status_code=404, detail=f"unknown TTS provider '{provider_id}'")
    items = await providers.tts.list_voices(provider)
    return {"provider": provider_id, "voices": items}


# ── turns ─────────────────────────────────────────────────────────────────
def _finish(result: pipeline.TurnResult) -> dict[str, Any]:
    if result.audio:
        token = audio_utils.store.put(result.audio, result.audio_mime)
        result.audio_url = f"/api/audio/{token}"
    return result.as_dict()


@router.post("/turn", dependencies=[Depends(require_key)])
async def turn(payload: TurnRequest) -> dict[str, Any]:
    if not payload.text or not payload.text.strip():
        raise HTTPException(status_code=400, detail="send text, or post audio to /api/turn/audio")
    cfg = config_module.current()
    try:
        result = await pipeline.run_turn(
            cfg=cfg, text=payload.text, session_id=payload.session_id, duration_ms=payload.duration_ms
        )
    except pipeline.PipelineError as exc:
        raise HTTPException(status_code=502, detail={"stage": exc.stage, "message": str(exc), "trace": exc.trace.as_dict()}) from exc
    return _finish(result)


@router.post("/turn/audio", dependencies=[Depends(require_key)])
async def turn_audio(
    audio: UploadFile = File(...),
    session_id: str = Form(default=""),
    duration_ms: int = Form(default=0),
) -> dict[str, Any]:
    data = await audio.read()
    if not data:
        raise HTTPException(status_code=400, detail="empty audio upload")
    mime = audio_utils.sniff_mime(data, audio.content_type or "audio/webm")
    cfg = config_module.current()
    try:
        result = await pipeline.run_turn(
            cfg=cfg,
            audio=data,
            mime=mime,
            session_id=session_id or None,
            duration_ms=duration_ms,
        )
    except pipeline.PipelineError as exc:
        raise HTTPException(status_code=502, detail={"stage": exc.stage, "message": str(exc), "trace": exc.trace.as_dict()}) from exc
    return _finish(result)


@router.post("/session/{session_id}/reset")
async def reset_session(session_id: str) -> dict[str, str]:
    pipeline.clear_session(session_id)
    return {"session_id": session_id, "status": "cleared"}


@router.get("/audio/{token}")
async def get_audio(token: str) -> Response:
    blob = audio_utils.store.get(token)
    if not blob:
        raise HTTPException(status_code=404, detail="audio expired or unknown")
    return Response(
        content=blob.data,
        media_type=blob.mime,
        headers={"Cache-Control": "private, max-age=600", "Accept-Ranges": "bytes"},
    )


# ── previews ──────────────────────────────────────────────────────────────
@router.post("/stt/preview", dependencies=[Depends(require_key)])
async def stt_preview(audio: UploadFile = File(...), duration_ms: int = Form(default=0)) -> dict[str, Any]:
    cfg = config_module.current()
    provider = registry.get("stt", cfg.stt.provider)
    if not provider:
        raise HTTPException(status_code=400, detail=f"unknown provider '{cfg.stt.provider}'")
    data = await audio.read()
    mime = audio_utils.sniff_mime(data, audio.content_type or "audio/webm")
    started = time.perf_counter()
    try:
        result = await providers.stt.transcribe(
            provider=provider,
            model_id=cfg.stt.model,
            data=data,
            mime=mime,
            language=cfg.stt.language,
            timeout=cfg.runtime.timeout_ms / 1000,
        )
    except ProviderError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    return {
        "text": result.text,
        "language": result.language,
        "provider": result.provider,
        "ms": int((time.perf_counter() - started) * 1000),
        "duration_ms": duration_ms,
    }


@router.post("/tts/preview", dependencies=[Depends(require_key)])
async def tts_preview(payload: PreviewTTSRequest) -> dict[str, Any]:
    cfg = config_module.current()
    provider_id = payload.provider or cfg.tts.provider
    provider = registry.get("tts", provider_id)
    if not provider:
        raise HTTPException(status_code=400, detail=f"unknown provider '{provider_id}'")
    started = time.perf_counter()
    try:
        result = await providers.tts.synthesize(
            provider=provider,
            model_id=payload.model or (cfg.tts.model if provider_id == cfg.tts.provider else registry.default_model("tts", provider_id)),
            voice=payload.voice or (cfg.tts.voice if provider_id == cfg.tts.provider else registry.default_voice(provider_id)),
            text=payload.text,
            speed=payload.speed if payload.speed is not None else cfg.tts.speed,
            pitch=payload.pitch if payload.pitch is not None else cfg.tts.pitch,
            style=payload.style if payload.style is not None else cfg.tts.style,
            fmt=cfg.tts.format,
            sample_rate=cfg.tts.sample_rate,
            timeout=cfg.runtime.timeout_ms / 1000,
        )
    except ProviderError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    token = audio_utils.store.put(result.data, result.mime)
    return {
        "audio_url": f"/api/audio/{token}",
        "provider": result.provider,
        "ms": int((time.perf_counter() - started) * 1000),
        "chars": len(payload.text),
    }


# ── diagnostics + export ──────────────────────────────────────────────────
@router.post("/selftest")
async def selftest_run() -> dict[str, Any]:
    return await selftest.run()


@router.post("/breaker/reset")
async def breaker_reset() -> dict[str, str]:
    pipeline.breaker_reset()
    return {"status": "circuits closed"}


@router.get("/export", dependencies=[Depends(require_key)])
async def export_config(format: str = "env") -> PlainTextResponse:
    cfg = config_module.current()
    if format not in export.FORMATS:
        raise HTTPException(status_code=400, detail=f"format must be one of {export.FORMATS}")
    body = export.render(format, cfg)
    return PlainTextResponse(
        body,
        media_type=export.MIME[format],
        headers={"Content-Disposition": f'attachment; filename="{export.FILENAME[format]}"'},
    )
