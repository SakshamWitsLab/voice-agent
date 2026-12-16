"""The single source of truth for configuration.

Every field on every model below maps to exactly one environment variable:

    VOICE_<SECTION>_<FIELD>          e.g. VOICE_STT_VAD_SILENCE_MS
    VOICE_<FIELD>                    for the `runtime` section, e.g. VOICE_TIMEOUT_MS

The env var name is *derived* from the field name, never hand-written, so the
loader, the export, and the UI can never drift apart.
"""

from __future__ import annotations

import os
from pathlib import Path
from typing import Any

from dotenv import load_dotenv
from pydantic import BaseModel, Field

# voice-agent/. VOICE_ROOT lets a container or a bundled copy point at the
# directory that holds .env and web/dist.
ROOT = Path(os.environ.get("VOICE_ROOT") or Path(__file__).resolve().parents[2])
ENV_PATH = ROOT / ".env"

TRUTHY = {"1", "true", "yes", "on", "y"}


class STTConfig(BaseModel):
    provider: str = "browser"
    model: str = "web-speech"
    fallback: list[str] = Field(default_factory=lambda: ["mock"])
    language: str = "auto"
    vad_silence_ms: int = 600
    vad_min_speech_ms: int = 250
    barge_in: bool = True
    noise_cancellation: bool = True
    echo_cancellation: bool = True


class LLMConfig(BaseModel):
    provider: str = "mock"
    model: str = "mock-1"
    fallback: list[str] = Field(default_factory=list)
    system_prompt: str = (
        "You are Ava, a warm and concise support agent. "
        "Answer in two sentences at most."
    )
    temperature: float = 0.7
    top_p: float = 1.0
    max_tokens: int = 160
    memory_turns: int = 8
    memory_summary: bool = False


class TTSConfig(BaseModel):
    provider: str = "edge"
    model: str = "edge-neural"
    voice: str = "en-US-AvaNeural"
    fallback: list[str] = Field(default_factory=lambda: ["mock"])
    speed: float = 1.0
    pitch: float = 0.0
    style: str = "neutral"
    format: str = "mp3"
    sample_rate: int = 24000
    streaming: bool = True
    chunk_chars: int = 180


class RuntimeConfig(BaseModel):
    timeout_ms: int = 15000
    retries: int = 1
    circuit_breaker_s: int = 60
    max_turn_seconds: int = 60
    max_turn_usd: float = 0.05
    pii_redaction: bool = False
    profanity_filter: bool = False
    api_key: str = ""
    verbose: bool = False


class VoiceConfig(BaseModel):
    stt: STTConfig = Field(default_factory=STTConfig)
    llm: LLMConfig = Field(default_factory=LLMConfig)
    tts: TTSConfig = Field(default_factory=TTSConfig)
    runtime: RuntimeConfig = Field(default_factory=RuntimeConfig)


SECTIONS: dict[str, type[BaseModel]] = {
    "stt": STTConfig,
    "llm": LLMConfig,
    "tts": TTSConfig,
    "runtime": RuntimeConfig,
}

# Provider credentials live outside the VOICE_ namespace on purpose: they are
# secrets, they are not part of a shareable config, and they are never exported.
KEY_ENVS = [
    "OPENAI_API_KEY",
    "GROQ_API_KEY",
    "GEMINI_API_KEY",
    "ANTHROPIC_API_KEY",
    "ELEVENLABS_API_KEY",
    "DEEPGRAM_API_KEY",
    "CARTESIA_API_KEY",
    "OPENROUTER_API_KEY",
]


# ── env name derivation ───────────────────────────────────────────────────
def env_name(section: str, field: str) -> str:
    if section == "runtime":
        return f"VOICE_{field.upper()}"
    return f"VOICE_{section.upper()}_{field.upper()}"


def all_env_names() -> list[str]:
    names: list[str] = []
    for section, model in SECTIONS.items():
        for field in model.model_fields:
            names.append(env_name(section, field))
    return names


# ── coercion ──────────────────────────────────────────────────────────────
def _coerce(raw: str, annotation: Any) -> Any:
    text = raw.strip()
    if annotation is bool:
        return text.lower() in TRUTHY
    if annotation is int:
        return int(float(text))
    if annotation is float:
        return float(text)
    if annotation is list[str] or annotation == list[str]:
        return [p.strip() for p in text.split(",") if p.strip()]
    return text


def _quote(value: Any) -> str:
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, list):
        return ",".join(str(v) for v in value)
    # One line per value: newlines would break .env / YAML round-trips.
    text = str(value).replace("\r\n", " ").replace("\n", " ").replace("\r", " ")
    if text == "" or any(c in text for c in ' #"\'$`'):
        escaped = text.replace("\\", "\\\\").replace('"', '\\"')
        return f'"{escaped}"'
    return text


# ── load / apply ──────────────────────────────────────────────────────────
def load_env_file() -> None:
    load_dotenv(ENV_PATH, override=False)


def load_from_env(base: VoiceConfig | None = None) -> VoiceConfig:
    data = (base or VoiceConfig()).model_dump()
    for section, model in SECTIONS.items():
        for field, info in model.model_fields.items():
            raw = os.environ.get(env_name(section, field))
            if raw is None:
                continue
            if raw.strip() == "":
                # An explicitly empty value means "empty", not "unset":
                # VOICE_LLM_FALLBACK= must round-trip as [].
                if info.annotation in (list[str], str):
                    data[section][field] = _coerce("", info.annotation)
                continue
            try:
                data[section][field] = _coerce(raw, info.annotation)
            except (TypeError, ValueError):
                continue
    return VoiceConfig(**data)


_current: VoiceConfig | None = None


def current() -> VoiceConfig:
    global _current
    if _current is None:
        _current = load_from_env()
    return _current


def apply(cfg: VoiceConfig, mirror_env: bool = True) -> VoiceConfig:
    """Make `cfg` live for this process (and for anything it spawns)."""
    global _current
    validated = VoiceConfig(**cfg.model_dump())
    _current = validated
    if mirror_env:
        for section, model in SECTIONS.items():
            for field in model.model_fields:
                value = getattr(getattr(validated, section), field)
                os.environ[env_name(section, field)] = _quote(value)
    return validated


def reset() -> VoiceConfig:
    return apply(VoiceConfig())


def flat(cfg: VoiceConfig) -> dict[str, str]:
    out: dict[str, str] = {}
    for section, model in SECTIONS.items():
        for field in model.model_fields:
            out[env_name(section, field)] = _quote(getattr(getattr(cfg, section), field))
    return out


def env_text(cfg: VoiceConfig, include_keys: bool = True) -> str:
    lines: list[str] = []
    if include_keys:
        lines.append("# Provider keys — add only the ones you use.")
        for name in KEY_ENVS:
            lines.append(f"{name}={os.environ.get(name, '')}")
        lines.append("")

    titles = {
        "stt": "STT — speech to text",
        "llm": "LLM — reasoning",
        "tts": "TTS — text to speech",
        "runtime": "Runtime, guardrails, auth",
    }
    for section, model in SECTIONS.items():
        lines.append(f"# {titles[section]}")
        for field in model.model_fields:
            name = env_name(section, field)
            lines.append(f"{name}={_quote(getattr(getattr(cfg, section), field))}")
        lines.append("")
    return "\n".join(lines).rstrip() + "\n"


def key_present(env: str | None) -> bool:
    if not env:
        return True  # keyless provider
    return bool(os.environ.get(env, "").strip())


def key_map() -> dict[str, bool]:
    return {name: bool(os.environ.get(name, "").strip()) for name in KEY_ENVS}
