"""Google ID token verification for "Continue with Google" (T-75).

The token's RS256 signature is checked against Google's published keys
(https://www.googleapis.com/oauth2/v3/certs, fetched by pyjwt's PyJWKClient with a
5-second timeout and cached), then: audience == GOOGLE_CLIENT_ID, issuer is Google,
not expired, and the email address is verified by Google. Nothing here logs the token
or the email address.

Blocking (the key download uses urllib), so callers run it in a worker thread.
"""

from __future__ import annotations

import hmac
from dataclasses import dataclass
from typing import Any

import jwt
from jwt import PyJWKClient
from jwt.exceptions import PyJWKClientConnectionError

GOOGLE_CERTS_URL = "https://www.googleapis.com/oauth2/v3/certs"
GOOGLE_ISSUERS = frozenset({"accounts.google.com", "https://accounts.google.com"})
JWKS_TIMEOUT_SECONDS = 5.0
JWKS_CACHE_SECONDS = 3600.0
NAME_MAX_LENGTH = 100  # users.name is VARCHAR(100)


class GoogleTokenError(Exception):
    """The ID token is not a valid, verified Google sign-in for this app."""


class GoogleUnavailableError(Exception):
    """Google's signing keys could not be fetched (network problem or timeout)."""


@dataclass(frozen=True)
class GoogleIdentity:
    sub: str
    email: str
    name: str


_jwks_client: PyJWKClient | None = None


def get_jwks_client() -> PyJWKClient:
    """One shared client, so Google's keys are downloaded once and reused."""
    global _jwks_client
    if _jwks_client is None:
        _jwks_client = PyJWKClient(
            GOOGLE_CERTS_URL,
            cache_keys=True,
            lifespan=JWKS_CACHE_SECONDS,
            timeout=JWKS_TIMEOUT_SECONDS,
        )
    return _jwks_client


def _display_name(claims: dict[str, Any], email: str) -> str:
    name = claims.get("name")
    if isinstance(name, str) and name.strip():
        return name.strip()[:NAME_MAX_LENGTH]
    return email.split("@", 1)[0][:NAME_MAX_LENGTH] or "Google user"


def verify_google_id_token(id_token: str, client_id: str, nonce: str | None = None) -> GoogleIdentity:
    """Return the verified identity, or raise GoogleTokenError / GoogleUnavailableError.

    When ``nonce`` is given, the token's ``nonce`` claim must equal it."""
    if not client_id:
        raise GoogleTokenError("Google sign-in is not configured")
    try:
        signing_key = get_jwks_client().get_signing_key_from_jwt(id_token)
    except PyJWKClientConnectionError as exc:
        raise GoogleUnavailableError("Google signing keys could not be fetched") from exc
    except jwt.PyJWTError as exc:
        raise GoogleTokenError("unknown signing key or malformed token") from exc
    try:
        claims: dict[str, Any] = jwt.decode(
            id_token,
            signing_key.key,
            algorithms=["RS256"],
            audience=client_id,
            options={"require": ["exp", "iat", "iss", "aud", "sub"]},
        )
    except jwt.PyJWTError as exc:
        raise GoogleTokenError(type(exc).__name__) from exc

    if claims.get("iss") not in GOOGLE_ISSUERS:
        raise GoogleTokenError("wrong issuer")
    if nonce is not None:
        token_nonce = claims.get("nonce")
        if not isinstance(token_nonce, str) or not hmac.compare_digest(token_nonce, nonce):
            raise GoogleTokenError("nonce does not match")
    email_verified = claims.get("email_verified")
    if email_verified is not True and str(email_verified).lower() != "true":
        raise GoogleTokenError("email not verified")
    email = claims.get("email")
    sub = claims.get("sub")
    if not isinstance(email, str) or "@" not in email or not isinstance(sub, str) or not sub:
        raise GoogleTokenError("missing email or subject")
    email = email.strip().lower()
    return GoogleIdentity(sub=sub, email=email, name=_display_name(claims, email))
