"""The contract: env names, fallback behavior, breaker, guardrails, export."""

from __future__ import annotations

import pytest

from app import config, export, pipeline, registry
from app.providers import llm as llm_provider
from app.trace import ProviderError


@pytest.fixture(autouse=True)
def clean_state(monkeypatch):
    pipeline.breaker_reset()
    for name in config.all_env_names():
        monkeypatch.delenv(name, raising=False)
    yield
    pipeline.breaker_reset()


def _cfg(**overrides) -> config.VoiceConfig:
    base = config.VoiceConfig(
        stt=config.STTConfig(provider="browser", model="web-speech", fallback=["mock"]),
        llm=config.LLMConfig(provider="mock", model="mock-1", fallback=[]),
        tts=config.TTSConfig(provider="mock", model="mock-1", voice="tone", fallback=[]),
    )
    for dotted, value in overrides.items():
        section, field = dotted.split(".")
        setattr(getattr(base, section), field, value)
    return base


def test_env_names_are_derived_not_written():
    assert config.env_name("stt", "vad_silence_ms") == "VOICE_STT_VAD_SILENCE_MS"
    assert config.env_name("llm", "provider") == "VOICE_LLM_PROVIDER"
    assert config.env_name("runtime", "timeout_ms") == "VOICE_TIMEOUT_MS"
    assert len(config.all_env_names()) == len(set(config.all_env_names()))


def test_env_round_trip(monkeypatch):
    tuned = _cfg(
        **{
            "llm.temperature": 0.35,
            "tts.speed": 1.25,
            "stt.vad_silence_ms": 420,
            "stt.noise_cancellation": False,
            "stt.echo_cancellation": False,
        }
    )
    text = export.env(tuned)
    for line in text.splitlines():
        if line.startswith("VOICE_") and "=" in line:
            key, _, value = line.partition("=")
            monkeypatch.setenv(key, value.strip('"'))
    reloaded = config.load_from_env(config.VoiceConfig())
    assert reloaded == tuned


def test_compose_and_clients_render_every_env_name():
    cfg = _cfg()
    for fmt in ("env", "compose", "python", "typescript", "curl"):
        body = export.render(fmt, cfg)
        assert body.strip()
    compose = export.render("compose", cfg)
    for name in config.all_env_names():
        if name not in ("VOICE_API_KEY",):
            assert name in compose


async def test_missing_key_falls_back_to_next_provider():
    cfg = _cfg(**{"llm.provider": "openai", "llm.model": "gpt-4o-mini", "llm.fallback": ["mock"]})
    config.apply(cfg, mirror_env=False)
    result = await pipeline.run_turn(cfg=cfg, text="I need a refund")
    stages = [(a.stage, a.provider, a.ok, a.kind) for a in result.trace.attempts]
    assert ("llm", "openai", False, "missing_key") in stages
    assert ("llm", "mock", True, None) in stages
    assert result.reply
    assert result.audio and result.audio.startswith(b"RIFF")
    assert result.trace.total_cost_usd == 0


async def test_provider_exception_falls_back_and_trips_breaker(monkeypatch):
    cfg = _cfg(
        **{
            "llm.provider": "mock",
            "llm.fallback": ["mock"],
            "runtime.retries": 0,
        }
    )
    config.apply(cfg, mirror_env=False)
    calls = {"n": 0}

    async def flaky(**kwargs):
        calls["n"] += 1
        raise ProviderError("upstream exploded", provider="mock", kind="http")

    monkeypatch.setattr(llm_provider, "chat", flaky)
    with pytest.raises(pipeline.PipelineError) as err:
        await pipeline.run_turn(cfg=cfg, text="hi")
    assert err.value.stage == "llm"
    kinds = [a.kind for a in err.value.trace.attempts if a.stage == "llm"]
    assert kinds[0] == "http"

    # next turn: the tripped circuit skips the provider without calling it again
    with pytest.raises(pipeline.PipelineError):
        await pipeline.run_turn(cfg=cfg, text="hi again")
    assert calls["n"] == 1


async def test_unknown_provider_does_not_crash_the_chain():
    cfg = _cfg(**{"tts.provider": "ghost", "tts.fallback": ["mock"]})
    config.apply(cfg, mirror_env=False)
    result = await pipeline.run_turn(cfg=cfg, text="hello")
    assert result.audio is not None
    tts_attempts = [a for a in result.trace.attempts if a.stage == "tts"]
    assert tts_attempts[0].kind == "config"
    assert tts_attempts[-1].ok and tts_attempts[-1].provider == "mock"


async def test_guardrails_redact_and_mask():
    cfg = _cfg(**{"runtime.pii_redaction": True, "runtime.profanity_filter": True})
    config.apply(cfg, mirror_env=False)
    assert pipeline.apply_guardrails("mail me at a.b@c.com or +1 415 555 0100", cfg) == "mail me at [email] or [phone]"
    assert pipeline.apply_guardrails("this is shit", cfg) == "this is s**t"


async def test_memory_carries_between_turns_and_resets():
    cfg = _cfg(**{"llm.provider": "mock", "llm.fallback": [], "llm.memory_turns": 4})
    config.apply(cfg, mirror_env=False)
    await pipeline.run_turn(cfg=cfg, text="first", session_id="s1")
    assert len(pipeline.history("s1")) == 2
    await pipeline.run_turn(cfg=cfg, text="second", session_id="s1")
    assert len(pipeline.history("s1")) == 4
    pipeline.clear_session("s1")
    assert pipeline.history("s1") == []


def test_smart_defaults_pick_keyless_when_no_keys():
    cfg = registry.smart_defaults()
    assert cfg.stt.provider == "browser"
    assert cfg.stt.noise_cancellation is True
    assert cfg.stt.echo_cancellation is True
    assert cfg.llm.provider == "mock"
    assert cfg.tts.provider == "edge"
    assert cfg.tts.fallback == ["mock"]


def test_validate_flags_missing_key_and_unknown_model():
    cfg = _cfg(**{"llm.provider": "openai", "llm.model": "not-a-model", "llm.fallback": []})
    messages = " | ".join(i["message"] for i in registry.validate(cfg))
    assert "OPENAI_API_KEY" in messages
    assert "not-a-model" in messages
