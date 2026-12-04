"""Safe defaults for isolated tests; production configuration remains mandatory."""

import os

os.environ.setdefault("DATABASE_URL", "sqlite:///:memory:")
os.environ.setdefault("SECRET_KEY", "test-only-secret-key-not-for-production")
os.environ.setdefault("EDUWISE_AUTOMATION_OPERATOR_TOKEN", "test-operator")
os.environ.setdefault("EDUWISE_AUTOMATION_CALLBACK_TOKEN", "test-workflow")
