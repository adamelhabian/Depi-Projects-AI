"""API v1 router package."""
from src.backend.api.v1.automation_endpoints import router as automation_router
from src.backend.api.v1.rag_endpoints import router as rag_router
from src.backend.api.v1.risk_endpoints import router as risk_router

__all__ = ["automation_router", "rag_router", "risk_router"]
