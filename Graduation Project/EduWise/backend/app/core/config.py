import os
from dotenv import load_dotenv

load_dotenv()

DATABASE_URL = os.getenv("DATABASE_URL")
SECRET_KEY = os.getenv("SECRET_KEY")
ALGORITHM = os.getenv("JWT_ALGORITHM", "HS256")
ACCESS_TOKEN_EXPIRE_MINUTES = int(os.getenv("ACCESS_TOKEN_EXPIRE_MINUTES", "30"))
# Comma-separated browser origins allowed by CORS; set it to an empty value to disable CORS.
CORS_ORIGINS = [
    origin.strip()
    for origin in os.getenv("CORS_ORIGINS", "http://localhost:5173,http://127.0.0.1:5173").split(",")
    if origin.strip()
]

if not DATABASE_URL:
    raise ValueError("DATABASE_URL is not configured in .env")
if not SECRET_KEY or SECRET_KEY == "your-long-random-secret-key" or len(SECRET_KEY) < 32:
    raise ValueError(
        "Set a strong, random SECRET_KEY (at least 32 characters) in .env before starting the API: "
        'python -c "import secrets;print(secrets.token_urlsafe(48))"'
    )
