import uuid
from datetime import datetime
from typing import Any, List, Optional
from pydantic import EmailStr, Field, field_validator
from app.schemas.common import BaseSchema


class UserSignupRequest(BaseSchema):
    name: str = Field(..., min_length=1, max_length=100)
    email: EmailStr
    password: str = Field(..., min_length=8, max_length=128)
    remember_me: bool = False
    device_label: Optional[str] = Field(None, max_length=150)

    @field_validator("name", mode="before")
    @classmethod
    def sanitize_name(cls, v: Any) -> Any:
        if isinstance(v, str):
            return v.strip()
        return v

    @field_validator("email", mode="before")
    @classmethod
    def normalize_email(cls, v: Any) -> Any:
        if isinstance(v, str):
            return v.strip().lower()
        return v


class UserLoginRequest(BaseSchema):
    email: EmailStr
    password: str = Field(..., min_length=1)
    remember_me: bool = False
    device_label: Optional[str] = Field(None, max_length=150)

    @field_validator("email", mode="before")
    @classmethod
    def normalize_email(cls, v: Any) -> Any:
        if isinstance(v, str):
            return v.strip().lower()
        return v


class RefreshTokenRequest(BaseSchema):
    refresh_token: str = Field(..., min_length=1)


class GoogleSignInRequest(BaseSchema):
    """Body of POST /auth/google (T-75): the ID token from Google Identity Services."""

    id_token: str = Field(..., min_length=1, max_length=4096)
    # The random value the app put in the Google request; when sent, the token's nonce
    # claim must match it (stops a replayed token from another sign-in).
    nonce: Optional[str] = Field(None, min_length=16, max_length=256)


class LogoutRequest(BaseSchema):
    refresh_token: Optional[str] = None

    @field_validator("refresh_token", mode="before")
    @classmethod
    def sanitize_refresh_token(cls, v: Any) -> Any:
        if isinstance(v, str):
            v_stripped = v.strip()
            return v_stripped if v_stripped else None
        return v


class UserResponse(BaseSchema):
    id: str
    name: str
    email: str

    @field_validator("id", mode="before")
    @classmethod
    def convert_id(cls, v: Any) -> str:
        if isinstance(v, uuid.UUID):
            return str(v)
        return str(v)


class TokenBundle(BaseSchema):
    access_token: str
    refresh_token: str
    token_type: str = "bearer"
    expires_in: int = 900


class AuthResponse(BaseSchema):
    user: UserResponse
    tokens: TokenBundle


class TokenRefreshResponse(BaseSchema):
    access_token: str
    refresh_token: str
    token_type: str = "bearer"
    expires_in: int = 900


class MessageResponse(BaseSchema):
    message: str


class SessionResponse(BaseSchema):
    id: str
    device_label: Optional[str] = None
    created_at: datetime
    last_seen: datetime
    expires_at: datetime
    remember: bool = False
    is_current: bool = False

    @field_validator("id", mode="before")
    @classmethod
    def convert_id(cls, v: Any) -> str:
        if isinstance(v, uuid.UUID):
            return str(v)
        return str(v)


class SessionListResponse(BaseSchema):
    sessions: List[SessionResponse]


class ChangePasswordRequest(BaseSchema):
    """T-50. Length and strength rules for ``new_password`` are checked in the endpoint so
    each failure gets its own error code; these bounds only stop oversized input early.
    Password values are never echoed back in responses or validation errors."""

    current_password: str = Field(..., min_length=1, max_length=128)
    new_password: str = Field(..., min_length=1, max_length=128)
    confirm_new_password: str = Field(..., min_length=1, max_length=128)


class ForgotPasswordRequest(BaseSchema):
    """US-04. The answer is the same whether or not an account exists for the address."""

    email: EmailStr

    @field_validator("email", mode="before")
    @classmethod
    def normalize_email(cls, v: Any) -> Any:
        if isinstance(v, str):
            return v.strip().lower()
        return v


class ResetPasswordRequest(BaseSchema):
    """US-04. ``token`` comes from the emailed link. ``new_password`` follows exactly the
    change-password strength rules. Neither value is ever echoed back or logged."""

    token: str = Field(..., min_length=1, max_length=200)
    new_password: str = Field(..., min_length=1, max_length=128)


class ChangePasswordResponse(BaseSchema):
    message: str
    # Fresh tokens for THIS device: the old access token stops working once the password
    # changes, and this device's refresh token is rotated as part of the change.
    tokens: TokenBundle
    # Number of other device sessions that were signed out.
    revoked_sessions: int = 0
