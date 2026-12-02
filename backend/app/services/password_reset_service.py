"""Password reset tokens (US-04): create, look up and use emailed reset links.

The raw token (``secrets.token_urlsafe(32)``) only ever goes into the email link; the
database keeps its SHA-256 hex digest. A token works once, until it expires. Asking for
a new link removes the user's older unused links.
"""

from __future__ import annotations

import hashlib
import secrets
from datetime import datetime, timedelta, timezone
from urllib.parse import quote

from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.models.password_reset import PasswordResetToken
from app.models.user import User


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


def hash_reset_token(raw_token: str) -> str:
    return hashlib.sha256(raw_token.encode("utf-8")).hexdigest()


def reset_link(raw_token: str) -> str | None:
    """<FRONTEND_URL>/reset-password?token=<token>, or None when FRONTEND_URL is not set."""
    base = (settings.FRONTEND_URL or "").strip().rstrip("/")
    if not base:
        return None
    return f"{base}/reset-password?token={quote(raw_token, safe='')}"


async def create_reset_token(db: AsyncSession, user: User) -> str:
    """Replace the user's unused reset links with a new one and commit. Returns the raw token."""
    now = utcnow()
    await db.execute(
        delete(PasswordResetToken).where(
            PasswordResetToken.user_id == user.id,
            PasswordResetToken.used_at.is_(None),
        )
    )
    raw_token = secrets.token_urlsafe(32)
    db.add(
        PasswordResetToken(
            user_id=user.id,
            token_hash=hash_reset_token(raw_token),
            expires_at=now + timedelta(minutes=settings.PASSWORD_RESET_TTL_MINUTES),
            used_at=None,
            created_at=now,
        )
    )
    await db.commit()
    return raw_token


async def lock_usable_token(db: AsyncSession, raw_token: str) -> PasswordResetToken | None:
    """The unused, unexpired token row for this raw token, locked FOR UPDATE; else None."""
    result = await db.execute(
        select(PasswordResetToken)
        .where(
            PasswordResetToken.token_hash == hash_reset_token(raw_token),
            PasswordResetToken.used_at.is_(None),
            PasswordResetToken.expires_at > utcnow(),
        )
        .with_for_update()
    )
    return result.scalar_one_or_none()
