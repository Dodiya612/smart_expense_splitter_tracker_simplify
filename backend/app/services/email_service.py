"""Outgoing email through Brevo's transactional HTTPS API (US-04).

The hosting plan blocks outbound SMTP ports, so mail goes to
POST https://api.brevo.com/v3/smtp/email (header ``api-key``) with a 10-second timeout.
Sending never raises: a missing configuration, an error answer or a timeout is logged
and the caller carries on. Logs never contain the recipient address, the link or a token.
"""

from __future__ import annotations

import html
import logging

import httpx

from app.core.config import settings

logger = logging.getLogger(__name__)

BREVO_SEND_URL = "https://api.brevo.com/v3/smtp/email"
TIMEOUT_SECONDS = 10.0


def _reset_bodies(name: str, link: str, minutes: int) -> tuple[str, str]:
    greeting = f"Hi {name}," if name else "Hi,"
    text = (
        f"{greeting}\n\n"
        "Someone asked to reset the password for your Coinscious account.\n\n"
        f"To choose a new password, open this link (valid for {minutes} minutes):\n{link}\n\n"
        "If you didn't ask for this, you can ignore this email. Your password stays the same.\n"
    )
    safe_link = html.escape(link, quote=True)
    page = (
        f"<p>{html.escape(greeting)}</p>"
        "<p>Someone asked to reset the password for your Coinscious account.</p>"
        f'<p><a href="{safe_link}">Choose a new password</a> (valid for {minutes} minutes).</p>'
        f"<p>If the button doesn't work, copy this link into your browser:<br>{safe_link}</p>"
        "<p>If you didn't ask for this, you can ignore this email. Your password stays the same.</p>"
    )
    return text, page


async def send_password_reset_email(to: str, name: str, link: str) -> bool:
    """Send the reset link. Returns True when Brevo accepted the email, False otherwise."""
    if not settings.BREVO_API_KEY or not settings.EMAIL_FROM:
        logger.warning("Password reset email not sent: BREVO_API_KEY or EMAIL_FROM is not configured.")
        return False

    minutes = settings.PASSWORD_RESET_TTL_MINUTES
    text, page = _reset_bodies(name, link, minutes)
    body = {
        "sender": {"name": settings.EMAIL_FROM_NAME, "email": settings.EMAIL_FROM},
        "to": [{"email": to, "name": name} if name else {"email": to}],
        "subject": "Reset your Coinscious password",
        "htmlContent": page,
        "textContent": text,
    }
    headers = {"api-key": settings.BREVO_API_KEY, "content-type": "application/json", "accept": "application/json"}
    try:
        async with httpx.AsyncClient(timeout=TIMEOUT_SECONDS) as client:
            response = await client.post(BREVO_SEND_URL, json=body, headers=headers)
    except httpx.TimeoutException:
        logger.warning("Password reset email not sent: the email service timed out.")
        return False
    except httpx.HTTPError as exc:
        logger.warning("Password reset email not sent: %s talking to the email service.", type(exc).__name__)
        return False

    if response.status_code not in (200, 201, 202):
        logger.warning("Password reset email not sent: the email service answered HTTP %s.", response.status_code)
        return False
    return True
