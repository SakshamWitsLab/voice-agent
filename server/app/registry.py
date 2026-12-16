"""Provider catalog access + config validation + smart first-run defaults."""

from __future__ import annotations

import json
from functools import lru_cache
from pathlib import Path
from typing import Any

from . import config

CATALOG_PATH = Path(__file__).resolve().parent / "catalog" / "providers.json"

STAGES = ("stt", "llm", "tts")

# Auto-pick order for smart defaults. Local servers (faster-whisper, ollama,
# piper) are excluded on purpose: they are keyless, so they'd win every time
# even when nothing is listening. They stay selectable in the studio.
PREFERENCE: dict[str, list[str]] = {
    "stt": ["groq", "openai", "deepgram", "elevenlabs", "browser", "mock"],
    "llm": ["groq", "openai", "gemini", "anthropic", "openrouter", "mock"],
    "tts": ["elevenlabs", "openai", "deepgram", "cartesia", "edge", "mock"],
}


@lru_cache(maxsize=1)
def catalog() -> dict[str, Any]:
    with CATALOG_PATH.open() as fh:
        return json.load(fh)


def providers(stage: str) -> list[dict[str, Any]]:
    return catalog().get(stage, [])


def get(stage: str, provider_id: str) -> dict[str, Any] | None:
    for p in providers(stage):
        if p["id"] == provider_id:
            return p
    return None


def model(stage: str, provider_id: str, model_id: str) -> dict[str, Any] | None:
    provider = get(stage, provider_id)
    if not provider:
        return None
    for m in provider.get("models", []):
        if m["id"] == model_id:
            return m
    return None


def default_model(stage: str, provider_id: str) -> str:
    provider = get(stage, provider_id)
    if not provider or not provider.get("models"):
        return ""
    return provider["models"][0]["id"]


def default_voice(provider_id: str) -> str:
    provider = get("tts", provider_id)
    if not provider or not provider.get("voices"):
        return ""
    return provider["voices"][0]["id"]


def available(provider: dict[str, Any]) -> bool:
    return config.key_present(provider.get("key_env"))


def provider_view(stage: str) -> list[dict[str, Any]]:
    """Catalog entries decorated with live availability for the UI."""
    out = []
    for p in providers(stage):
        item = dict(p)
        item["configured"] = available(p)
        item["key_present"] = bool(p.get("key_env")) and available(p)
        out.append(item)
    return out


def full_catalog() -> dict[str, Any]:
    return {
        "stages": {stage: provider_view(stage) for stage in STAGES},
        "keys": config.key_map(),
        "wires": catalog().get("_meta", {}).get("wires", {}),
        "note": catalog().get("_meta", {}).get("prices", ""),
    }


# ── smart defaults ────────────────────────────────────────────────────────
def smart_defaults() -> config.VoiceConfig:
    """Pick the best chain from whatever keys exist right now."""
    cfg = config.VoiceConfig()

    def pick(stage: str, tail: list[str]) -> tuple[str, list[str]]:
        order = PREFERENCE[stage]
        live = [
            pid
            for pid in order
            if (p := get(stage, pid)) and available(p) and pid not in tail
        ]
        if not live:
            return tail[0], tail[1:]
        return live[0], live[1:] + tail

    stt_primary, stt_rest = pick("stt", ["browser", "mock"])
    cfg.stt.provider = stt_primary
    cfg.stt.model = default_model("stt", stt_primary)
    cfg.stt.fallback = [p for p in dict.fromkeys(stt_rest) if p != stt_primary][:3]

    llm_primary, llm_rest = pick("llm", ["mock"])
    cfg.llm.provider = llm_primary
    cfg.llm.model = default_model("llm", llm_primary)
    cfg.llm.fallback = [p for p in dict.fromkeys(llm_rest) if p != llm_primary][:3]

    tts_primary, tts_rest = pick("tts", ["edge", "mock"])
    cfg.tts.provider = tts_primary
    cfg.tts.model = default_model("tts", tts_primary)
    cfg.tts.voice = default_voice(tts_primary)
    cfg.tts.fallback = [p for p in dict.fromkeys(tts_rest) if p != tts_primary][:3]

    return cfg


# ── validation ────────────────────────────────────────────────────────────
def validate(cfg: config.VoiceConfig) -> list[dict[str, str]]:
    issues: list[dict[str, str]] = []
    for stage in STAGES:
        section = getattr(cfg, stage)
        chain = [section.provider] + list(section.fallback)
        seen: set[str] = set()
        for idx, pid in enumerate(chain):
            if pid in seen:
                issues.append(
                    {
                        "level": "warn",
                        "stage": stage,
                        "message": f"{pid} appears twice in the {stage.upper()} chain.",
                    }
                )
            seen.add(pid)
            provider = get(stage, pid)
            if not provider:
                issues.append(
                    {
                        "level": "error",
                        "stage": stage,
                        "message": f"Unknown {stage.upper()} provider '{pid}'.",
                    }
                )
                continue
            if not available(provider):
                issues.append(
                    {
                        "level": "warn",
                        "stage": stage,
                        "message": f"{provider['label']} has no {provider['key_env']} set; it will be skipped.",
                    }
                )
            if idx == 0 and getattr(section, "model", ""):
                model_id = section.model
                if not model(stage, pid, model_id):
                    issues.append(
                        {
                            "level": "warn",
                            "stage": stage,
                            "message": f"{model_id} is not a known {provider['label']} model.",
                        }
                    )
    if cfg.tts.provider == "edge" and cfg.tts.format not in ("mp3", ""):
        issues.append(
            {
                "level": "warn",
                "stage": "tts",
                "message": "edge-tts only emits mp3; the format setting is ignored.",
            }
        )
    if cfg.llm.temperature > 1.5:
        issues.append(
            {"level": "warn", "stage": "llm", "message": "Temperature above 1.5 gets incoherent."}
        )
    return issues


def chain(stage: str, section: Any) -> list[str]:
    return [p for p in dict.fromkeys([section.provider] + list(section.fallback)) if p]
