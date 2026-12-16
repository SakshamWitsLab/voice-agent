"""Text-to-speech adapters, including the keyless edge-tts default."""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

from .. import audio as audio_utils
from ..trace import ProviderError
from .http import key_for, request

MIME_BY_FORMAT = {
    "mp3": "audio/mpeg",
    "wav": "audio/wav",
    "pcm": "audio/pcm",
    "opus": "audio/ogg",
    "flac": "audio/flac",
}


@dataclass
class TTSResult:
    data: bytes
    mime: str
    provider: str = ""
    sample_rate: int = 24000
    cost: float = 0.0
    detail: dict[str, Any] = field(default_factory=dict)


async def synthesize(
    *,
    provider: dict[str, Any],
    model_id: str,
    voice: str,
    text: str,
    speed: float,
    pitch: float,
    style: str,
    fmt: str,
    sample_rate: int,
    timeout: float,
) -> TTSResult:
    wire = provider["wire"]
    pid = provider["id"]
    fmt = (fmt or "mp3").lower()
    mime = MIME_BY_FORMAT.get(fmt, "audio/mpeg")
    key = key_for(provider)

    if wire == "mock":
        data = audio_utils.tone_wav(0.9, sample_rate or 24000)
        return TTSResult(data=data, mime="audio/wav", provider=pid, sample_rate=sample_rate)

    if wire == "edge":
        return await _edge(voice=voice, text=text, speed=speed, pitch=pitch, provider=pid, timeout=timeout)

    if wire == "openai":
        base = provider["base_url"].rstrip("/")
        body: dict[str, Any] = {
            "model": model_id,
            "voice": voice,
            "input": text,
            "response_format": fmt,
            "speed": max(0.25, min(4.0, speed)),
        }
        if style and style.lower() not in ("", "neutral") and "mini-tts" in model_id:
            body["instructions"] = f"Speak in a {style} tone."
        headers = {"Authorization": f"Bearer {key}"} if key else {}
        resp = await request(
            "POST", f"{base}/audio/speech", provider=pid, headers=headers, json_body=body, timeout=timeout
        )
        return TTSResult(data=resp.content, mime=mime, provider=pid, sample_rate=sample_rate)

    if wire == "elevenlabs":
        base = provider["base_url"].rstrip("/")
        output_format = "mp3_44100_128" if fmt == "mp3" else f"pcm_{sample_rate or 24000}"
        settings: dict[str, Any] = {"stability": 0.5, "similarity_boost": 0.75, "use_speaker_boost": True}
        if "multilingual" in model_id:
            settings["style"] = 0.35
        resp = await request(
            "POST",
            f"{base}/text-to-speech/{voice}?output_format={output_format}",
            provider=pid,
            headers={"xi-api-key": key, "Content-Type": "application/json"},
            json_body={"text": text, "model_id": model_id, "voice_settings": settings},
            timeout=timeout,
        )
        return TTSResult(
            data=resp.content,
            mime="audio/mpeg" if fmt == "mp3" else "audio/pcm",
            provider=pid,
            sample_rate=44100 if fmt == "mp3" else sample_rate,
        )

    if wire == "deepgram":
        params = f"?model={voice}&encoding=mp3"
        if speed and abs(speed - 1.0) > 0.01:
            params += f"&speed={max(0.7, min(1.5, speed))}"
        resp = await request(
            "POST",
            provider["base_url"] + params,
            provider=pid,
            headers={"Authorization": f"Token {key}", "Content-Type": "application/json"},
            json_body={"text": text},
            timeout=timeout,
        )
        return TTSResult(data=resp.content, mime="audio/mpeg", provider=pid, sample_rate=sample_rate)

    if wire == "cartesia":
        body = {
            "model_id": model_id,
            "transcript": text,
            "voice": {"mode": "id", "id": voice},
            "output_format": {
                "container": "mp3" if fmt == "mp3" else "wav",
                "sample_rate": sample_rate or 44100,
                "bit_rate": 128000,
            },
            "speed": "normal" if abs(speed - 1.0) < 0.05 else ("slow" if speed < 1 else "fast"),
        }
        resp = await request(
            "POST",
            provider["base_url"],
            provider=pid,
            headers={
                "X-API-Key": key,
                "Cartesia-Version": "2024-06-10",
                "Content-Type": "application/json",
            },
            json_body=body,
            timeout=timeout,
        )
        return TTSResult(
            data=resp.content,
            mime="audio/mpeg" if fmt == "mp3" else "audio/wav",
            provider=pid,
            sample_rate=sample_rate,
        )

    raise ProviderError(f"{pid}: wire '{wire}' has no TTS adapter", provider=pid, kind="unsupported")


async def _edge(
    *, voice: str, text: str, speed: float, pitch: float, provider: str, timeout: float
) -> TTSResult:
    try:
        import edge_tts
    except ImportError as exc:  # pragma: no cover - dependency is declared
        raise ProviderError(
            "edge-tts is not installed (pip install edge-tts)", provider=provider, kind="unsupported"
        ) from exc

    rate = f"{int(round((speed - 1.0) * 100)):+d}%"
    pitch_str = f"{int(round(pitch)):+d}Hz"
    chunks = bytearray()
    try:
        communicate = edge_tts.Communicate(text, voice, rate=rate, pitch=pitch_str)
        async for chunk in communicate.stream():
            if chunk["type"] == "audio":
                chunks.extend(chunk["data"])
    except Exception as exc:  # edge-tts raises bare exceptions on network issues
        raise ProviderError(f"edge: {exc.__class__.__name__} — {exc}", provider=provider, kind="network") from exc
    if not chunks:
        raise ProviderError("edge: empty audio", provider=provider, kind="empty")
    return TTSResult(data=bytes(chunks), mime="audio/mpeg", provider=provider, sample_rate=24000)


async def list_voices(provider: dict[str, Any], timeout: float = 10.0) -> list[dict[str, Any]]:
    """Live voice list where the vendor supports it, static catalog otherwise."""
    pid = provider["id"]
    key = key_for(provider)
    try:
        if pid == "elevenlabs":
            resp = await request(
                "GET", f"{provider['base_url']}/voices", provider=pid, headers={"xi-api-key": key}, timeout=timeout
            )
            return [
                {"id": v["voice_id"], "label": v.get("name", v["voice_id"]), "tags": ["live"]}
                for v in resp.json().get("voices", [])
            ]
        if pid == "cartesia":
            resp = await request(
                "GET",
                f"{provider['base_url'].rsplit('/tts', 1)[0]}/voices",
                provider=pid,
                headers={"X-API-Key": key, "Cartesia-Version": "2024-06-10"},
                timeout=timeout,
            )
            return [
                {"id": v["id"], "label": v.get("name", v["id"]), "tags": ["live"]}
                for v in resp.json().get("data", [])
            ]
        if pid == "deepgram":
            resp = await request(
                "GET", "https://api.deepgram.com/v1/models", provider=pid, headers={"Authorization": f"Token {key}"}, timeout=timeout
            )
            tts = [
                m for m in resp.json().get("tts", []) if m.get("name")
            ]
            return [{"id": m["name"], "label": m["name"], "tags": ["live"]} for m in tts]
    except ProviderError:
        pass
    return provider.get("voices", [])
