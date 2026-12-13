"""ECL Intelligence API (Phase 1: foundation)."""

import logging
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from . import errors
from .config import get_settings
from .db import close_pool, open_pool
from .routers import audit, clients, evidence, organisations, periods, reviews

logging.basicConfig(level=logging.INFO)


@asynccontextmanager
async def lifespan(_: FastAPI):
    await open_pool()
    yield
    await close_pool()


def create_app() -> FastAPI:
    settings = get_settings()
    app = FastAPI(title="ECL Intelligence API", version="0.1.0", lifespan=lifespan,
                  docs_url="/docs", redoc_url=None)
    app.add_middleware(
        CORSMiddleware,
        allow_origins=[settings.web_origin],
        allow_credentials=False,
        allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE"],
        allow_headers=["Authorization", "Content-Type", "X-Request-Id"],
        expose_headers=["Content-Disposition", "X-Content-SHA256"],
    )

    @app.middleware("http")
    async def security_headers(request, call_next):
        response = await call_next(request)
        response.headers.setdefault("X-Content-Type-Options", "nosniff")
        response.headers.setdefault("Cache-Control", "no-store")
        response.headers.setdefault("Referrer-Policy", "no-referrer")
        return response

    errors.install(app)

    @app.get("/health")
    async def health():
        return {"status": "ok"}

    for r in (organisations.router, clients.router, periods.router, reviews.router, evidence.router, audit.router):
        app.include_router(r, prefix="/api")
    return app


app = create_app()
