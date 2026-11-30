"""Google ID token verification and the not-configured answer (T-75). No network:
tokens are signed with a local RSA key and the JWKS client is replaced."""

from __future__ import annotations

import pytest

from app.core import google_auth
from app.core.config import settings
from app.core.google_auth import GoogleTokenError, GoogleUnavailableError, verify_google_id_token
from tests import google_token_fakes as g


@pytest.fixture
def jwks(monkeypatch):
    return g.install(monkeypatch)


def test_valid_token_gives_the_verified_identity(jwks):
    identity = verify_google_id_token(g.make_token(email="Asha@Example.COM"), g.CLIENT_ID)
    assert identity.sub == "google-sub-123"
    assert identity.email == "asha@example.com"  # normalised
    assert identity.name == "Asha Rao"
    assert jwks.calls == 1


def test_both_google_issuer_spellings_are_accepted(jwks):
    assert verify_google_id_token(g.make_token(iss="accounts.google.com"), g.CLIENT_ID).sub
    with pytest.raises(GoogleTokenError):
        verify_google_id_token(g.make_token(iss="https://evil.example.com"), g.CLIENT_ID)


@pytest.mark.parametrize(
    "token_kwargs",
    [
        {"aud": "someone-elses-app.apps.googleusercontent.com"},  # wrong audience
        {"expires_in": -60},  # expired
        {"email_verified": False},  # email not verified
        {"email_verified": "false"},
        {"wrong_key": True},  # signature does not match Google's key
        {"drop": ("sub",)},
        {"drop": ("email",)},
        {"drop": ("email_verified",)},
    ],
)
def test_invalid_tokens_are_rejected(jwks, token_kwargs):
    with pytest.raises(GoogleTokenError):
        verify_google_id_token(g.make_token(**token_kwargs), g.CLIENT_ID)


def test_email_verified_as_string_true_is_accepted(jwks):
    assert verify_google_id_token(g.make_token(email_verified="true"), g.CLIENT_ID).email


def test_malformed_and_hs256_tokens_are_rejected(jwks):
    with pytest.raises(GoogleTokenError):
        verify_google_id_token("not-a-jwt", g.CLIENT_ID)
    import jwt

    forged = jwt.encode({"sub": "x", "aud": g.CLIENT_ID}, "shared-secret-shared-secret-123456", algorithm="HS256",
                        headers={"kid": g.KID})
    with pytest.raises(GoogleTokenError):
        verify_google_id_token(forged, g.CLIENT_ID)


NONCE = "n0nce-0123456789abcdef"


def test_nonce_must_match_when_the_app_sends_one(jwks):
    assert verify_google_id_token(g.make_token(nonce=NONCE), g.CLIENT_ID, NONCE).sub
    with pytest.raises(GoogleTokenError):
        verify_google_id_token(g.make_token(nonce="replayed-other-sign-in-nonce"), g.CLIENT_ID, NONCE)
    with pytest.raises(GoogleTokenError):
        verify_google_id_token(g.make_token(), g.CLIENT_ID, NONCE)  # token without a nonce
    # Without an expected nonce the other checks still apply (aud, iss, exp, email_verified).
    assert verify_google_id_token(g.make_token(nonce=NONCE), g.CLIENT_ID).sub


def test_missing_name_falls_back_to_the_email_name(jwks):
    assert verify_google_id_token(g.make_token(name=None, email="ved.b@example.com"), g.CLIENT_ID).name == "ved.b"


def test_google_keys_unreachable_is_reported_as_unavailable(monkeypatch):
    g.install(monkeypatch, offline=True)
    with pytest.raises(GoogleUnavailableError):
        verify_google_id_token(g.make_token(), g.CLIENT_ID)


def test_jwks_client_is_cached_with_a_5_second_timeout(monkeypatch):
    monkeypatch.setattr(google_auth, "_jwks_client", None)
    first = google_auth.get_jwks_client()
    assert google_auth.get_jwks_client() is first  # one shared client
    assert first.timeout == 5.0
    assert first.uri == "https://www.googleapis.com/oauth2/v3/certs"
    monkeypatch.setattr(google_auth, "_jwks_client", None)


async def test_endpoint_answers_503_when_not_configured(client, monkeypatch):
    monkeypatch.setattr(settings, "GOOGLE_CLIENT_ID", "")
    resp = await client.post("/api/v1/auth/google", json={"idToken": g.make_token()})
    assert resp.status_code == 503
    assert resp.json()["code"] == "GOOGLE_SIGN_IN_NOT_CONFIGURED"
    assert resp.json()["message"] == "Google sign-in is not configured."


async def test_endpoint_rejects_oversized_tokens(client, monkeypatch):
    monkeypatch.setattr(settings, "GOOGLE_CLIENT_ID", g.CLIENT_ID)
    resp = await client.post("/api/v1/auth/google", json={"idToken": "x" * 4097})
    assert resp.status_code == 422
