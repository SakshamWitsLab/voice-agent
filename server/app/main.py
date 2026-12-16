"""FastAPI entry point.

    uvicorn app.main:app --port 8787 --reload
"""

from __future__ import annotations

from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles

from . import __version__, config, registry
from .routes import router

DIST = config.ROOT / "web" / "dist"


@asynccontextmanager
async def lifespan(_: FastAPI):
    # 1) keys + overrides from .env, 2) smart defaults from whichever keys exist,
    # 3) explicit VOICE_* vars win over the defaults.
    config.load_env_file()
    config.apply(config.load_from_env(registry.smart_defaults()))
    yield


app = FastAPI(
    title="Voice Agent Service",
    description="Configurable STT -> LLM -> TTS pipeline with ordered fallback chains.",
    version=__version__,
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(router)


if DIST.exists():
    # Production: one process serves the API and the built studio.
    app.mount("/", StaticFiles(directory=DIST, html=True), name="studio")
else:

    @app.get("/", include_in_schema=False)
    async def root() -> dict[str, str]:
        return {
            "service": "voice-agent",
            "version": __version__,
            "studio": "not built — run `cd web && npm run dev` (dev) or `npm run build` (served from here)",
            "api": "/api/health",
            "docs": "/docs",
        }
