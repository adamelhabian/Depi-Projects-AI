"""Shared pieces of the ML routers: bearer-token guard, coded validation errors, localized models.

Every ML router answers failures with ``{"detail": {"code", "message", "fields"}}``, like
``risk_endpoints.py``, because the website's server only forwards ``detail.code``.
"""

from collections.abc import Callable, Coroutine
from typing import Annotated, Any

from fastapi import Depends, HTTPException, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from fastapi.routing import APIRoute
from fastapi.security import HTTPAuthorizationCredentials
from pydantic import BaseModel, Field

from src.backend.api.v1.automation_endpoints import _require_token, bearer


class Localized(BaseModel):
    en: str
    ar: str


class LocalizedList(BaseModel):
    en: list[str]
    ar: list[str]


class ErrorDetail(BaseModel):
    code: str
    message: str
    fields: list[str] = Field(default_factory=list)


class ErrorBody(BaseModel):
    detail: ErrorDetail


# Request-validation codes for routers that take student records, most fundamental first.
STUDENT_MESSAGES = {
    "INVALID_REQUEST": "Send a JSON object with only the documented fields.",
    "INVALID_STUDENT_DATA": "Student measurements must use the documented types and ranges.",
    "INSUFFICIENT_DATA": "Provide at least one recorded attendance or academic measurement.",
    "INVALID_IMPROVEMENTS": "What-If changes must set at least one known measurement within its range.",
}


def student_error_code(error: dict) -> str:
    """Same rules as risk_endpoints, extended to a ``students`` list for batch requests."""
    loc, kind = tuple(error.get("loc", ()))[1:], error.get("type")  # drop the leading "body"
    if loc[:1] == ("improvements",):
        return "INVALID_IMPROVEMENTS"
    if kind in ("extra_forbidden", "json_invalid") or loc == ("students",):
        return "INVALID_REQUEST"
    if loc in ((), ("student",)) or (len(loc) == 2 and loc[0] == "students"):
        return "INSUFFICIENT_DATA" if kind == "value_error" else "INVALID_REQUEST"
    return "INVALID_STUDENT_DATA"


def validation_detail(errors: list[dict], code_for: Callable[[dict], str], messages: dict[str, str]) -> dict:
    """Name a validation failure without echoing the submitted values."""
    codes = [code_for(error) for error in errors]
    code = next((code for code in messages if code in codes), "INVALID_REQUEST")
    fields = {
        ".".join(part for part in error.get("loc", ())[1:] if isinstance(part, str))
        for error, error_code in zip(errors, codes, strict=True) if error_code == code
    }
    return {"code": code, "message": messages[code], "fields": sorted(fields - {""})}


def coded_route(code_for: Callable[[dict], str], messages: dict[str, str]) -> type[APIRoute]:
    """Build a route class that answers validation failures with a coded ``detail``."""

    class CodedValidationRoute(APIRoute):
        def get_route_handler(self) -> Callable[[Request], Coroutine[Any, Any, Response]]:
            handle = super().get_route_handler()

            async def coded(request: Request) -> Response:
                try:
                    return await handle(request)
                except RequestValidationError as error:
                    detail = validation_detail(error.errors(), code_for, messages)
                    return JSONResponse(status_code=422, content={"detail": detail})

            return coded

    return CodedValidationRoute


def require_token(env_name: str) -> Callable[..., None]:
    """Dependency that checks the bearer token stored in the environment variable `env_name`."""

    def dependency(credentials: Annotated[HTTPAuthorizationCredentials | None, Depends(bearer)]) -> None:
        _require_token(env_name, credentials)

    return dependency


def model_unavailable(name: str) -> HTTPException:
    return HTTPException(503, {"code": "MODEL_UNAVAILABLE", "message": f"The {name} model is unavailable."})
