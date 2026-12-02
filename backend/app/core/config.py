import json
import os
from pathlib import Path
from typing import Any, List
from pydantic import AliasChoices, Field, field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

# Stable paths relative to backend root directory independent of CWD
BACKEND_DIR = Path(__file__).resolve().parent.parent.parent


def get_env_file_path() -> Path:
    """
    Returns an absolute path to the .env file, independent of current working directory.
    If the ENV_FILE environment variable is set:
      - If absolute, it is returned as-is.
      - If relative, it is resolved relative to BACKEND_DIR.
    Otherwise, defaults to BACKEND_DIR / ".env".
    """
    env_override = os.getenv("ENV_FILE")
    if env_override and env_override.strip():
        candidate = Path(env_override.strip())
        return candidate if candidate.is_absolute() else (BACKEND_DIR / candidate).resolve()
    return BACKEND_DIR / ".env"


ENV_FILE_PATH = get_env_file_path()


class Settings(BaseSettings):
    PROJECT_NAME: str = "Smart Expense Splitter Backend"
    ENVIRONMENT: str = "development"
    DEBUG: bool = True
    # Log every SQL statement (T-63, F-01). Off by default; takes effect only when DEBUG is
    # also true. Bound parameters are never logged (the engine sets hide_parameters=True).
    SQL_ECHO: bool = False
    VERSION: str = "0.1.0"

    # Database Configuration
    DATABASE_URL: str = "postgresql+asyncpg://postgres:postgres@localhost:5432/expense_tracker"

    # CORS Configuration
    CORS_ORIGINS: List[str] = [
        "http://localhost:8081",
        "http://127.0.0.1:8081",
        "http://10.0.2.2:8081",
        "http://localhost:3000",
        "http://localhost:19006",
    ]

    # API Documentation Configuration (T-25)
    # None = enabled in development, disabled in production unless explicitly overridden
    ENABLE_DOCS: bool | None = None

    @property
    def docs_enabled(self) -> bool:
        """Determines whether OpenAPI/Swagger/ReDoc documentation endpoints should be mounted."""
        if self.ENABLE_DOCS is not None:
            return self.ENABLE_DOCS
        return self.ENVIRONMENT == "development"

    # Maintenance Banner & System Availability Configuration (US-35 / T-61)
    MAINTENANCE_MODE: bool = False
    MAINTENANCE_MESSAGE: str = (
        "Scheduled maintenance in progress. Coinscious is currently undergoing planned "
        "upgrades and will return shortly."
    )
    MAINTENANCE_START_TIME: str | None = None
    MAINTENANCE_END_TIME: str | None = None

    # JWT Authentication Configuration
    JWT_SECRET_KEY: str = Field(
        default="dev-secret-key-change-in-production-at-least-32-bytes-long",
        validation_alias=AliasChoices("JWT_SECRET_KEY", "JWT_SECRET"),
    )
    JWT_ALGORITHM: str = "HS256"
    ACCESS_TOKEN_EXPIRE_MINUTES: int = 15
    REFRESH_TOKEN_EXPIRE_DAYS: int = 30
    REFRESH_TOKEN_EXPIRE_HOURS_WITHOUT_REMEMBER: int = 24
    JWT_ISSUER: str = "smart-expense-splitter"
    JWT_AUDIENCE: str = "smart-expense-splitter-app"

    # "Continue with Google" (T-75): the OAuth web client id the ID tokens are issued for.
    # Empty = Google sign-in is switched off (POST /auth/google answers 503).
    GOOGLE_CLIENT_ID: str = ""

    # Forgot password (US-04): reset links are emailed through Brevo's HTTPS API (the
    # hosting plan blocks outbound SMTP). Empty BREVO_API_KEY or EMAIL_FROM = no email is sent.
    BREVO_API_KEY: str | None = None
    EMAIL_FROM: str | None = None
    EMAIL_FROM_NAME: str = "Coinscious"
    # Web app address used to build the reset link: <FRONTEND_URL>/reset-password?token=...
    FRONTEND_URL: str | None = None
    PASSWORD_RESET_TTL_MINUTES: int = 30

    # Login Rate Limiting Configuration
    # Rate limiting (T-39). Counters live in PostgreSQL (rate_limit_buckets), so limits hold
    # across workers and instances. Every limit is "<max> requests per <window> seconds".
    # Defaults to ON. Switching it off is only accepted when ENVIRONMENT=development.
    RATE_LIMIT_ENABLED: bool = True
    # Login: attempts per (account, address) window; plus an address-wide and an account-wide
    # ceiling. Successful logins are refunded from the ceilings and clear the pair counter.
    LOGIN_RATE_LIMIT_MAX_ATTEMPTS: int = 5
    LOGIN_RATE_LIMIT_WINDOW_SECONDS: int = 900
    RATE_LIMIT_LOGIN_IP_MAX: int = 20
    RATE_LIMIT_LOGIN_ACCOUNT_MAX: int = 30
    RATE_LIMIT_SIGNUP_IP_MAX: int = 5
    RATE_LIMIT_SIGNUP_WINDOW_SECONDS: int = 3600
    RATE_LIMIT_REFRESH_IP_MAX: int = 120
    RATE_LIMIT_REFRESH_WINDOW_SECONDS: int = 900
    # T-50 change password: attempts per authenticated user (each one verifies the current
    # password, so this caps guessing with a stolen access token). Not refunded on success.
    RATE_LIMIT_PASSWORD_CHANGE_USER_MAX: int = 5
    RATE_LIMIT_PASSWORD_CHANGE_WINDOW_SECONDS: int = 900
    RATE_LIMIT_INVITE_USER_MAX: int = 20
    RATE_LIMIT_INVITE_WINDOW_SECONDS: int = 3600
    RATE_LIMIT_JOIN_USER_MAX: int = 10
    RATE_LIMIT_JOIN_WINDOW_SECONDS: int = 900
    RATE_LIMIT_JOIN_CODE_USER_MAX: int = 10
    RATE_LIMIT_JOIN_CODE_WINDOW_SECONDS: int = 3600
    RATE_LIMIT_INVITE_RESPOND_USER_MAX: int = 30
    RATE_LIMIT_INVITE_RESPOND_WINDOW_SECONDS: int = 900
    RATE_LIMIT_AI_BURST_USER_MAX: int = 20
    RATE_LIMIT_AI_FEEDBACK_USER_MAX: int = 60
    RATE_LIMIT_AI_WINDOW_SECONDS: int = 60
    # Forgot / reset password (US-04): per email address and per client address.
    RATE_LIMIT_FORGOT_PASSWORD_EMAIL_MAX: int = 3
    RATE_LIMIT_FORGOT_PASSWORD_IP_MAX: int = 10
    RATE_LIMIT_FORGOT_PASSWORD_WINDOW_SECONDS: int = 3600
    RATE_LIMIT_RESET_PASSWORD_IP_MAX: int = 20
    RATE_LIMIT_RESET_PASSWORD_WINDOW_SECONDS: int = 900
    # Probability that a counter write also deletes a small batch of expired rows.
    RATE_LIMIT_PURGE_PROBABILITY: float = 0.01
    RATE_LIMIT_PURGE_BATCH: int = 500
    # Name of a request header that a PROXY YOU CONTROL sets to the real client address and
    # overwrites on every request (for example "CF-Connecting-IP" behind Cloudflare). Unset by
    # default: the app never trusts X-Forwarded-For or the socket peer for rate limiting, and
    # address-scoped limits are skipped (with a warning) until this is configured and verified.
    TRUSTED_CLIENT_IP_HEADER: str | None = None

    # Groq LLM Configuration (US-26 / T-23)
    GROQ_API_KEY: str | None = None
    GROQ_MODEL: str = "openai/gpt-oss-20b"

    # AI Feature Flags and Daily Quotas (S2-AI-01)
    AI_ENABLED: bool = True
    AI_QUOTA_CATEGORIZE_DAILY: int = 50
    AI_QUOTA_RECEIPT_DAILY: int = 10
    AI_QUOTA_BUDGET_GOALS_DAILY: int = 5
    AI_QUOTA_ASK_DAILY: int = 20

    # Receipt Storage Configuration (US-16)
    RECEIPT_STORAGE: str = "db"
    SUPABASE_URL: str | None = None
    SUPABASE_SERVICE_KEY: str | None = None
    RECEIPTS_BUCKET: str = "receipts"

    # OCR Pipeline Configuration (US-16 / T-47)
    OCR_SPACE_API_KEY: str | None = Field(
        default="helloworld",
        validation_alias=AliasChoices("OCR_SPACE_API_KEY"),
    )
    OCR_SPACE_ENABLED: bool = True
    OCR_SPACE_TIMEOUT_SECONDS: float = 8.0
    TESSERACT_ENABLED: bool = True
    TESSERACT_TIMEOUT_SECONDS: float = 5.0
    TESSERACT_CMD: str | None = None

    # Bill review (US-16 / T-54). The LLM only structures line items from the OCR text; every
    # number it returns must be printed on the bill. Off, no key or a timeout -> rule-parser items.
    BILL_LINE_ITEMS_LLM_ENABLED: bool = True
    BILL_LINE_ITEMS_TIMEOUT_SECONDS: float = Field(default=10.0, gt=0, le=15)
    # Bill images of deleted expenses, and scans never confirmed, are removed after this many
    # hours by an in-process task that runs at startup and then every interval.
    RECEIPT_CLEANUP_ENABLED: bool = True
    RECEIPT_CLEANUP_INTERVAL_SECONDS: int = Field(default=3600, ge=60)
    RECEIPT_RETENTION_HOURS: int = Field(default=24, ge=1)

    # Recurring expenses (US-14 / T-44). There is no external cron: while the server is up an
    # in-process task runs the generator at startup and then every RECURRING_RUN_INTERVAL_SECONDS,
    # and each successful login catches up that user's rules (bounded by a time limit so login
    # never waits long; the next run finishes anything left). Every run creates at most
    # RECURRING_MAX_OCCURRENCES_PER_RULE_PER_RUN occurrences per rule.
    RECURRING_SCHEDULER_ENABLED: bool = True
    RECURRING_RUN_INTERVAL_SECONDS: int = Field(default=3600, ge=60)
    RECURRING_LOGIN_CATCHUP_ENABLED: bool = True
    RECURRING_LOGIN_CATCHUP_TIMEOUT_SECONDS: float = Field(default=3.0, gt=0, le=30)
    RECURRING_MAX_OCCURRENCES_PER_RULE_PER_RUN: int = Field(default=100, ge=1, le=1000)

    @model_validator(mode="after")
    def validate_jwt_secret_key(self) -> "Settings":
        if self.ENVIRONMENT != "development":
            if (
                self.JWT_SECRET_KEY == "dev-secret-key-change-in-production-at-least-32-bytes-long"
                or len(self.JWT_SECRET_KEY) < 32
            ):
                raise ValueError(
                    "In non-development environments, JWT_SECRET_KEY must not be the default value "
                    "and must be at least 32 characters long."
                )
        return self

    @model_validator(mode="after")
    def validate_rate_limiting_enabled(self) -> "Settings":
        # A mistyped or leftover RATE_LIMIT_ENABLED=false must not silently disable abuse
        # protection in a deployed environment; it is only allowed in development.
        if self.ENVIRONMENT != "development" and not self.RATE_LIMIT_ENABLED:
            raise ValueError(
                "RATE_LIMIT_ENABLED must be true when ENVIRONMENT is not 'development'."
            )
        return self

    @field_validator("DATABASE_URL", mode="before")
    @classmethod
    def normalize_database_url(cls, v: Any) -> str:
        if isinstance(v, str):
            url = v.strip()
            # Normalize driver prefix for SQLAlchemy asyncpg
            if url.startswith("postgres://"):
                url = "postgresql+asyncpg://" + url[len("postgres://"):]
            elif url.startswith("postgresql://") and not url.startswith("postgresql+asyncpg://"):
                url = "postgresql+asyncpg://" + url[len("postgresql://"):]
            
            # asyncpg requires ssl= rather than sslmode=
            if "sslmode=" in url:
                url = url.replace("sslmode=", "ssl=")
            return url
        return v

    @field_validator("CORS_ORIGINS", mode="before")
    @classmethod
    def assemble_cors_origins(cls, v: Any) -> List[str]:
        if isinstance(v, str):
            v_trimmed = v.strip()
            if v_trimmed.startswith("[") and v_trimmed.endswith("]"):
                try:
                    return json.loads(v_trimmed)
                except Exception:
                    pass
            return [origin.strip() for origin in v.split(",") if origin.strip()]
        elif isinstance(v, (list, tuple)):
            return [str(item) for item in v]
        return []

    def __init__(self, *args: Any, **kwargs: Any) -> None:
        if "_env_file" not in kwargs:
            kwargs["_env_file"] = get_env_file_path()
        super().__init__(*args, **kwargs)

    model_config = SettingsConfigDict(
        env_file=ENV_FILE_PATH,
        env_file_encoding="utf-8",
        case_sensitive=True,
        extra="ignore",
    )


settings = Settings()
