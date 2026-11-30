"""Test helpers for T-75: sign real RS256 Google-style ID tokens with a local key and
serve that key instead of Google's JWKS endpoint. No network is used."""

from __future__ import annotations

import time
from dataclasses import dataclass
from typing import Any

import jwt
from cryptography.hazmat.primitives.asymmetric import rsa
from jwt.exceptions import PyJWKClientConnectionError

from app.core import google_auth

CLIENT_ID = "test-client-id.apps.googleusercontent.com"
KID = "test-key-1"

_PRIVATE_KEY = rsa.generate_private_key(public_exponent=65537, key_size=2048)
_OTHER_KEY = rsa.generate_private_key(public_exponent=65537, key_size=2048)


@dataclass
class _SigningKey:
    key: Any


class FakeJwksClient:
    """Stands in for PyJWKClient: returns the local public key, or fails like a network error."""

    def __init__(self, offline: bool = False) -> None:
        self.offline = offline
        self.calls = 0

    def get_signing_key_from_jwt(self, token: str) -> _SigningKey:
        self.calls += 1
        if self.offline:
            raise PyJWKClientConnectionError("Fail to fetch data from the url")
        if jwt.get_unverified_header(token).get("kid") != KID:
            raise jwt.PyJWKClientError("Unable to find a signing key that matches")
        return _SigningKey(_PRIVATE_KEY.public_key())


def install(monkeypatch, offline: bool = False) -> FakeJwksClient:
    fake = FakeJwksClient(offline=offline)
    monkeypatch.setattr(google_auth, "_jwks_client", fake)
    return fake


def make_token(
    *,
    sub: str = "google-sub-123",
    email: str = "asha@example.com",
    name: str | None = "Asha Rao",
    email_verified: Any = True,
    aud: str = CLIENT_ID,
    iss: str = "https://accounts.google.com",
    expires_in: int = 3600,
    wrong_key: bool = False,
    drop: tuple[str, ...] = (),
    nonce: str | None = None,
) -> str:
    now = int(time.time())
    claims: dict[str, Any] = {
        "iss": iss,
        "aud": aud,
        "sub": sub,
        "email": email,
        "email_verified": email_verified,
        "iat": now - 10,
        "exp": now + expires_in,
    }
    if name is not None:
        claims["name"] = name
    if nonce is not None:
        claims["nonce"] = nonce
    for key in drop:
        claims.pop(key, None)
    signer = _OTHER_KEY if wrong_key else _PRIVATE_KEY
    return jwt.encode(claims, signer, algorithm="RS256", headers={"kid": KID})
