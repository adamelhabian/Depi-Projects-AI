"""API v1 router package."""
from src.backend.app.routers.automation import router as automation_router
from src.backend.app.routers.rag_endpoints import router as rag_router
from src.backend.app.routers.risk_endpoints import router as risk_router
from src.backend.app.routers.segmentation_endpoints import router as segmentation_router
from src.backend.app.routers.revenue_forecast_endpoints import router as revenue_router
from src.backend.app.routers.dropout_endpoints import router as dropout_router

__all__ = ["automation_router", "dropout_router", "rag_router",
           "revenue_router", "risk_router", "segmentation_router"]
