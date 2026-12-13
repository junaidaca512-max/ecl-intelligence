"""Translate database errors into HTTP responses.

Workflow functions raise errors with SQLSTATE codes and user-readable messages; those messages are
safe to show. Unexpected errors are logged and returned without internal detail.
"""

import logging

import asyncpg
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse

log = logging.getLogger("ecl_api")

# SQLSTATE -> (HTTP status, whether the database message is safe to show)
_MAP: dict[str, tuple[int, bool]] = {
    "42501": (403, True),   # insufficient privilege / RLS violation / our authorisation checks
    "P0002": (404, True),   # not found (our functions)
    "22023": (422, True),   # invalid parameter (our validation)
    "P0001": (409, True),   # immutability / state conflicts
    "23505": (409, False),  # unique violation
    "23503": (422, False),  # foreign key violation
    "23514": (422, False),  # check violation
    "22P02": (422, False),  # invalid text representation
    "22007": (422, False),  # invalid date
    "22008": (422, False),  # date out of range
}

_FRIENDLY = {
    "23505": "A record with these details already exists.",
    "23503": "A referenced record does not exist or is not accessible.",
    "23514": "The values provided are not valid.",
    "22P02": "A value has the wrong format.",
    "22007": "A date has the wrong format.",
    "22008": "A date is out of range.",
}


def install(app: FastAPI) -> None:
    @app.exception_handler(asyncpg.PostgresError)
    async def _pg_error(request: Request, exc: asyncpg.PostgresError) -> JSONResponse:
        code = getattr(exc, "sqlstate", None) or ""
        status, safe = _MAP.get(code, (500, False))
        if status == 500:
            log.exception("Unhandled database error", exc_info=exc)
            detail = "Unexpected error. The request was not applied."
        elif safe:
            detail = getattr(exc, "message", None) or str(exc)
            if code == "42501" and ("row-level security" in detail or detail.startswith("permission denied")):
                detail = "You do not have permission to do this."
        else:
            detail = _FRIENDLY.get(code, "The request is not valid.")
        return JSONResponse({"detail": detail, "code": code}, status_code=status)
