"""Safe defaults for isolated tests; production configuration remains mandatory."""

import os

os.environ.setdefault("DATABASE_URL", "sqlite:///:memory:")
os.environ.setdefault("SECRET_KEY", "test-only-secret-key-not-for-production")
os.environ.setdefault("EDUWISE_DROPOUT_TOKEN", "test-dropout")
os.environ.setdefault("EDUWISE_SEGMENTATION_TOKEN", "test-segmentation")
os.environ.setdefault("EDUWISE_REVENUE_TOKEN", "test-revenue")
os.environ.setdefault("EDUWISE_RISK_TOKEN", "test-risk")
os.environ.setdefault("EDUWISE_RAG_TOKEN", "test-rag")
os.environ.setdefault("EDUWISE_AUTOMATION_OPERATOR_TOKEN", "test-operator")
os.environ.setdefault("EDUWISE_AUTOMATION_CALLBACK_TOKEN", "test-workflow")
