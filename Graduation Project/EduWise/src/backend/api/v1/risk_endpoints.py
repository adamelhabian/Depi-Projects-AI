"""Read-only academic risk routes for the website (evaluate and What-If simulate)."""

from fastapi import APIRouter

router = APIRouter(prefix="/api/v1/risk", tags=["risk"])
