"""Turn database errors that reach the request boundary into 409/422 instead of 500.

Services validate input first; these handlers are the safety net for anything
the schemas and services did not catch (races on unique keys, values that do
not fit a column, ...). get_db() rolls the session back before they run.
"""
import logging

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from sqlalchemy.exc import DataError, IntegrityError

logger = logging.getLogger(__name__)

# MySQL reports "Column ... cannot be null" (ER_BAD_NULL_ERROR) as an
# IntegrityError, but it is invalid input rather than a conflict.
MYSQL_BAD_NULL_ERROR = 1048


def _mysql_error_code(exc: Exception) -> int | None:
    args = getattr(getattr(exc, "orig", None), "args", None) or ()
    return args[0] if args and isinstance(args[0], int) else None


async def integrity_error_handler(request: Request, exc: IntegrityError) -> JSONResponse:
    logger.warning("IntegrityError on %s %s: %s", request.method, request.url.path, exc.orig)
    if _mysql_error_code(exc) == MYSQL_BAD_NULL_ERROR:
        return JSONResponse(status_code=422, content={"detail": "A required field cannot be null"})
    return JSONResponse(status_code=409, content={"detail": "The request conflicts with existing data"})


async def data_error_handler(request: Request, exc: DataError) -> JSONResponse:
    logger.warning("DataError on %s %s: %s", request.method, request.url.path, exc.orig)
    return JSONResponse(status_code=422, content={"detail": "A value is too long or out of range for its field"})


def register_database_error_handlers(app: FastAPI) -> None:
    app.add_exception_handler(IntegrityError, integrity_error_handler)
    app.add_exception_handler(DataError, data_error_handler)
