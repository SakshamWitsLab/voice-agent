"""Audio helpers: format sniffing, a keyless mock chime, and a small in-memory store."""

from __future__ import annotations

import io
import math
import struct
import time
import uuid
import wave
from dataclasses import dataclass


def sniff_mime(data: bytes, fallback: str = "audio/webm") -> str:
    head = data[:16]
    if head.startswith(b"RIFF") and data[8:12] == b"WAVE":
        return "audio/wav"
    if head.startswith(b"OggS"):
        return "audio/ogg"
    if head.startswith(b"ID3") or head[:2] in (b"\xff\xfb", b"\xff\xf3"):
        return "audio/mpeg"
    if head[4:8] == b"ftyp":
        return "audio/mp4"
    if head.startswith(b"\x1aE\xdf\xa3"):
        return "audio/webm"
    if head.startswith(b"fLaC"):
        return "audio/flac"
    return fallback


def extension_for(mime: str) -> str:
    return {
        "audio/wav": "wav",
        "audio/x-wav": "wav",
        "audio/webm": "webm",
        "audio/ogg": "ogg",
        "audio/mpeg": "mp3",
        "audio/mp3": "mp3",
        "audio/mp4": "m4a",
        "audio/flac": "flac",
        "audio/pcm": "pcm",
    }.get(mime, "bin")


def tone_wav(seconds: float = 0.9, sample_rate: int = 24000) -> bytes:
    """A soft two-note chime. Proves the audio path with no provider at all."""
    frames = bytearray()
    total = int(seconds * sample_rate)
    notes = [(523.25, 0.0, 0.55), (783.99, 0.45, 0.45)]
    for i in range(total):
        t = i / sample_rate
        value = 0.0
        for freq, start, length in notes:
            if start <= t < start + length:
                local = (t - start) / length
                env = math.sin(math.pi * local) ** 2  # smooth in and out
                value += 0.28 * env * math.sin(2 * math.pi * freq * t)
        value = max(-1.0, min(1.0, value))
        frames += struct.pack("<h", int(value * 32767))

    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sample_rate)
        wf.writeframes(bytes(frames))
    return buf.getvalue()


@dataclass
class AudioBlob:
    id: str
    data: bytes
    mime: str
    created: float


class AudioStore:
    """Tiny TTL cache so the browser can fetch generated speech by URL."""

    def __init__(self, max_items: int = 32, ttl_s: int = 900) -> None:
        self.max_items = max_items
        self.ttl_s = ttl_s
        self._items: dict[str, AudioBlob] = {}

    def _evict(self) -> None:
        now = time.time()
        for key in [k for k, v in self._items.items() if now - v.created > self.ttl_s]:
            self._items.pop(key, None)
        while len(self._items) > self.max_items:
            oldest = min(self._items.items(), key=lambda kv: kv[1].created)[0]
            self._items.pop(oldest, None)

    def put(self, data: bytes, mime: str) -> str:
        self._evict()
        token = uuid.uuid4().hex[:12]
        self._items[token] = AudioBlob(token, data, mime, time.time())
        return token

    def get(self, token: str) -> AudioBlob | None:
        blob = self._items.get(token)
        if blob and time.time() - blob.created <= self.ttl_s:
            return blob
        return None


store = AudioStore()
