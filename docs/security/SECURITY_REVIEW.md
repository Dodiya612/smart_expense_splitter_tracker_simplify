# Coinscious security review (T-63)

**Story:** US-33 (issue #151) · **Requirements:** NFR-03, NFR-08 · **Date:** 2026-11-29 · **Base commit:** `827d5f0` (main) · **Owner:** Riya

## 1. Scope and method

- **Scope:** the FastAPI backend (`backend/app`), its 83 operations as listed by `backend/openapi.json` and the running app's own OpenAPI document (both give 83), the Expo mobile/web client's token storage and dependencies, logs, and secrets handling. Out of scope: Supabase project settings and the Render/Vercel dashboards (no access).
- **Checklist:** OWASP API Security Top 10 (2023), API1–API10, applied to every endpoint group below.
- **Method:** code reading of every router, policy and service; the existing tests (`tests/test_authorization.py`, `tests/AUTHORIZATION_TEST_MATRIX.md`, `tests/test_security_headers.py`, rate-limit tests, `docs/RATE_LIMITING_AND_CSRF.md`, and the AI gate's 15 hostile inputs in `evals/hostile_inputs.json`); a live run of the backend under uvicorn on a throwaway local PostgreSQL database with log capture; `pip-audit`; `npm audit`; `git grep` and a full `git log -p` scan for secrets.
- **Severity rule:**
  - **High:** another user's data can be read or changed, authentication can be bypassed, a secret is exposed, or passwords, tokens or bill contents appear in logs.
  - **Medium:** a missing limit or check that can cause errors or abuse (for example no maximum amount), a wrong status code that reveals that a record exists, or a risky default configuration.
  - **Low:** hygiene (unused placeholder code, a missing header on a non-sensitive path, dev-only dependency warnings).

### Endpoint groups

| Group | Operations | Count | Access check |
|---|---|---|---|
| auth | `POST /auth/signup`, `/register`, `/login`, `/refresh`, `/logout` | 5 | public (logout takes an optional token); rate-limited |
| users | `GET /auth/me`, `GET /auth/sessions`, `DELETE /auth/sessions/{id}`, `POST /auth/change-password` | 4 | bearer; sessions filtered by `user_id`, a stranger's session gives 404 |
| expenses | `/expenses` (create, list, totals, get, update, delete, restore) | 7 | bearer; `Expense.user_id == me`, otherwise 404 |
| groups | `/groups` (create, list, join, get, update, archive, delete, join-code, invitations, members, shared expenses, history) and `/invitations` (list, accept, decline) | 23 | bearer; `GroupPolicy` in `app/core/authorization.py` |
| settlements | `/groups/{id}/balances`, `/balances/simplified`, `/settlements` (create, list) | 4 | bearer; `GroupPolicy.authorize_member_or_404` |
| receipts/OCR | `POST /receipts/scan`, `GET /receipts/{id}/image`, `POST /ocr/ocr-draft`, `POST /ocr/ocr-confirm` | 4 | bearer; image owner only |
| AI | `POST /ai/category-suggestion`, `/category-suggestion/feedback`, `/ask` (plus 2 hidden aliases `/ai/suggestions*`) | 3 | bearer; per-user rate limits and daily quotas |
| analytics | `/analytics/summary`, `/trends`, `/categories`, `/analytics-tools/*` (8) | 11 | bearer; own data; `group_id` filter uses `authorize_member_or_404` |
| health | `GET /health`, `GET /system/maintenance` | 2 | public |
| budgets, recurring, notifications | `/budgets` (6), `/recurring` (8), `/notifications` (4), `/notification-preferences` (2) | 20 | bearer; owner-scoped queries, otherwise 404 |
| **Total** | | **83** | |

## 2. OWASP API Top 10 checklist

Pass = checked, no issue. n/a = the category does not apply to the group. A finding id links to section 3.

| Group | API1 object auth | API2 authentication | API3 property auth | API4 resources | API5 function auth | API6 business flows | API7 SSRF | API8 misconfig | API9 inventory | API10 3rd-party APIs |
|---|---|---|---|---|---|---|---|---|---|---|
| auth | n/a (no object ids) | Pass: argon2, generic login errors, JWT with fixed algorithm and required `exp`/`iss`/`aud`/`sub`, rotating refresh tokens with reuse detection; F-06 (web storage) | Pass; F-12 | Pass: login, signup and refresh limits; F-07 | n/a | Pass: login lockout window | n/a | F-01 (Fixed), F-04, F-10, F-11 | Pass | n/a |
| users | Pass: session revoke scoped to the user (404) | Pass: change-password needs the current password and revokes other sessions | Pass | Pass: password-change limit | n/a | Pass | n/a | F-01 (Fixed) | Pass | n/a |
| expenses | Pass: owner-scoped, 404 (matrix tests) | Pass | Pass: protected fields rejected with 400 | F-03, F-07 | n/a | Pass: idempotency keys, version check | n/a | Pass | Pass | n/a |
| groups | F-02 (403 instead of 404 for strangers on some routes; no data returned) | Pass | Pass; F-12 | Pass: invite, join and join-code limits; F-03 (shared expenses) | Pass: admin-only actions in `GroupPolicy`; the owner is never removed or demoted; at least one admin remains | Pass: join codes hashed, 7-day expiry, revocable, rate-limited | n/a | Pass | Pass | n/a |
| settlements | Pass: 404 for strangers | Pass | Pass | Pass: amount capped at BIGINT | Pass: a member records only their own settlements; admins any | Pass: amount cannot exceed what is owed; the app records, it does not move money | n/a | Pass | Pass | n/a |
| receipts/OCR | Pass: image owner only | Pass | Pass | Pass: 5 MB guard and daily receipt quota; F-07 (multipart parsed first) | n/a | Pass: a scan is a draft until the user confirms | Pass: fixed OCR.space URL | F-01 (Fixed: bill bytes were in SQL logs) | F-08 | F-05; parser output validated |
| AI | Pass: every tool scoped to the signed-in user; 15 hostile inputs leak nothing (AI gate) | Pass | Pass | Pass: 20 requests/min per user, daily quotas, length limits | n/a | Pass: suggestions need confirmation | Pass: fixed Groq URL | F-11 | F-09 | Pass: tool names and slots allow-listed; figures filled in by the backend; line items checked against numbers printed on the bill |
| analytics | Pass: own data; group filter 404 for strangers | Pass | Pass | Pass: date ranges bounded | n/a | n/a | n/a | Pass | Pass | n/a |
| health | n/a | n/a (public by design) | n/a | Pass | n/a | n/a | n/a | Pass: no internals in the response | Pass | n/a |
| budgets, recurring, notifications | Pass: owner-scoped, 404 | Pass | Pass | Pass: page size at most 100, BIGINT caps, at most 100 split entries | Pass: group rules need active membership | Pass: occurrence and notification dedupe keys | n/a | Pass | Pass | n/a |

## 3. Findings

| Id | Severity | Description | Evidence | Status | Owner |
|---|---|---|---|---|---|
| F-01 | **High** | SQL echo logged every statement with its bound values: argon2 password hashes, refresh-token hashes and the first ~300 characters of the stored bill image (measured: 2 argon2 hashes, both refresh-token hashes, JPEG bytes). SQLAlchemy error text, logged by the catch-all handler, also carried the values. | `backend/app/core/database.py:22-31` (was `echo=settings.DEBUG`); `backend/app/main.py:155`; `backend/alembic/env.py:53` | **Fixed in this change**: `hide_parameters=True` on the app and Alembic engines; echo only when `DEBUG` and the new `SQL_ECHO` (default false) are both true. Test: `backend/tests/test_log_redaction.py`. | Riya |
| F-02 | Medium | Strangers get 403 `GROUP_ACCESS_DENIED` instead of 404 on group detail, join-code, members delete, invitations and every `/groups/{id}/expenses*` and `/history` route, which reveals that the group exists. No group data is returned. | `backend/app/services/group_service.py:82` (`check_group_membership`), `backend/app/core/authorization.py:354` | Open | Riya |
| F-03 | Medium | No maximum expense amount: 10^19 paise passes validation and fails on save with a generic 500 (BIGINT overflow). The bill draft for hostile input H08 is 10^19 paise. | `backend/app/schemas/expense.py:10`, `backend/app/schemas/shared_expense.py:14` | Open | Yagnik |
| F-04 | Medium | Risky defaults: `DEBUG=True` and `ENVIRONMENT=development`; development accepts the default JWT secret and turns on API docs. `render.yaml` sets both correctly, but `docs/DEPLOYMENT.md` says DEBUG defaults to false. | `backend/app/core/config.py:32-33`, `docs/DEPLOYMENT.md:62` | Open | Vivek |
| F-05 | Medium | Without a key, OCR falls back to OCR.space's public demo key `helloworld`; OCR is on by default, so bill photos go to a third party under a shared key. | `backend/app/ai/ocr_space.py:45`, `backend/app/core/config.py:140` (`OCR_SPACE_API_KEY` default) | Open | Parthiv |
| F-06 | Medium | The web build keeps the access token and the 30-day refresh token in `localStorage`; an XSS on the website could steal them. | `mobile/src/services/auth/secureStoreAdapter.ts:7-10, 22-25` | Open | Vivek |
| F-07 | Medium | No overall request-size limit: JSON bodies are only limited per field, and a multipart upload is fully parsed before the 5 MB check. | `backend/app/main.py` (no body-size middleware), `backend/app/api/v1/endpoints/receipts.py:59` | Open | Vivek |
| F-08 | Low | Placeholder endpoints: `/ocr/ocr-draft` returns hard-coded data and `/ocr/ocr-confirm` answers "saved" without saving. `/receipts/scan` is the real path. | `backend/app/api/v1/endpoints/ocr.py:15-21, 42-56` | Fixed (B7) | Parthiv |
| F-09 | Low | Hidden duplicate routes `/ai/suggestions` and `/ai/suggestions/feedback`. | `backend/app/api/v1/endpoints/ai.py:88, 104` | Open | Yagnik |
| F-10 | Low | `Access-Control-Allow-Credentials: true` is sent to unknown origins (harmless: `Access-Control-Allow-Origin` is not sent to them). | `backend/app/main.py:77-79` | Open | Vivek |
| F-11 | Low | The login rate-limit key (an email address) is logged on database errors; the budget recommendation logs the rejected AI sentence. Assistant questions are now logged by length only. | `backend/app/core/rate_limit.py:76, 115, 135`; `backend/app/services/budget_recommendation_service.py:177, 335` | Open | Yagnik |
| F-12 | Low | Unknown request fields are ignored, not rejected (no `extra="forbid"`). Not exploitable: only declared fields are applied, and expense updates reject protected fields. | `backend/app/schemas/common.py:13-17` | Open | Riya |
| F-13 | Low | `pip 26.1.2` has PYSEC-2026-3721 (fixed in 26.2); a packaging tool, not used by the running app. `requirements.txt` uses unpinned `>=` versions. | `pip-audit` output; `backend/requirements.txt` | Open | Jay |
| F-14 | Medium / Low | npm audit: 6 high, 14 moderate, 0 critical (section 4). | `mobile/package.json`, `npm audit` | Accepted (justified in section 4) | Vivek |
| F-15 | Low | `docs/DEPLOYMENT.md` says Gitleaks runs in CI, but there is no CI (removed in PR #67) and Gitleaks is not installed locally. | `docs/DEPLOYMENT.md:90` | Open | Jay |

## 4. Dependency audit

### Backend (`pip-audit 2.10.1`)

| Source | Packages | Findings |
|---|---|---|
| Installed venv (`pip-audit`) | 83 | `pip 26.1.2`: PYSEC-2026-3721 (GHSA-qwm4-qh6w-59xr / CVE-2026-13346), fixed in 26.2. Needs a malicious package index; pip is a dev/packaging tool, not used at runtime. **F-13, Low.** |
| `backend/requirements.txt` (what Render installs) | 50 resolved | No known vulnerabilities. |

No backend item is high severity.

### Mobile (`npm audit`, Expo SDK 57)

| Command | Critical | High | Moderate |
|---|---|---|---|
| `npm audit --omit=dev` | 0 | 6 | 9 |
| `npm audit` | 0 | 6 | 14 |

The same six high items appear with `--omit=dev` because `expo` is a production dependency and ships its CLI in `node_modules`. They are reached only through `npm ls` paths shown below; the app's own code (`mobile/src`) imports none of them.

| Package (high) | Reached through | Ships in the app or web bundle? | Fix available | Decision |
|---|---|---|---|---|
| `@expo/cli` | `expo` | No: the Expo command-line tool (dev server, builds) | Yes, non-breaking (`npm audit fix`) | Justified: build tooling only. The non-breaking fix rewrites `package-lock.json`; to be applied in a separate dependency PR. |
| `node-forge` | `@expo/cli`, `@expo/code-signing-certificates` | No: dev-server certificates and code signing | Yes, non-breaking | Justified: build tooling only; same dependency PR. |
| `zod` | `@expo/cli`, `eslint-plugin-react-hooks` | No: CLI and lint only | Yes, non-breaking | Justified: build and lint tooling only; same dependency PR. |
| `expo-router` | direct dependency | **Yes (runtime)** | Only `expo-router@58` (breaking SDK upgrade) | Justified: the issue is in `query-string` / `decode-uri-component` below. |
| `query-string` | `expo-router` | **Yes (runtime)** | Only via `expo-router@58` | Justified: see below. |
| `decode-uri-component` | `query-string` | **Yes (runtime)** | Only via `expo-router@58` | Justified: GHSA-vcc3-ghjq-m6fr / GHSA-qr28-fpjm-wq7f are denial of service through malformed percent-encoded URLs. The worst case is a crafted link freezing the app on the user's own device; no data is read or changed and no secret is exposed, so under this review's rule it is Medium, not High. Fixed by the SDK 58 upgrade. |

No npm item meets this review's High definition; the runtime items are accepted until the SDK 58 upgrade (owner Vivek).

## 5. Security headers and HTTPS/HSTS

Set for every response in `backend/app/core/security_headers.py:36-44` and checked by `backend/tests/test_security_headers.py`. Verified locally with `ENVIRONMENT=production`:

| Header | Value |
|---|---|
| `Strict-Transport-Security` | `max-age=31536000` (production only) |
| `X-Content-Type-Options` | `nosniff` |
| `X-Frame-Options` | `DENY` |
| `Content-Security-Policy` | `default-src 'none'; frame-ancestors 'none'` (API paths) |
| `Referrer-Policy` | `strict-origin-when-cross-origin` |
| `Permissions-Policy` | `camera=(), microphone=(), geolocation=(), payment=()` |

- **CORS:** an allowed origin (`https://coinscious.vercel.app`) gets `Access-Control-Allow-Origin`; an unknown origin does not, and its preflight is refused with 400 (F-10 for the credentials header).
- **API docs:** `/docs`, `/redoc` and `/openapi.json` return 404 in production.
- **Deployed backend (HTTPS, HSTS and headers on the live URL):** **pending deployment**. No live URL was confirmed for this review.

## 6. Log review

The backend ran under uvicorn on a throwaway local database. Each run did sign-up, a wrong-password login, login, token refresh, a category suggestion, adding an expense, a bill scan (OCR replaced by a text stub) and an assistant question. The captured logs were searched for the password, `$argon2`, the access and refresh tokens, their SHA-256 hashes, `Bearer` headers, the bill text, image bytes and API keys.

| Run | Result |
|---|---|
| Before F-01, `DEBUG=false` (production setting) | Clean. |
| Before F-01, `DEBUG=true` (the code default) | **Leaked:** 2 argon2 password hashes, both refresh-token hashes, the start of the bill image bytes, email addresses and expense descriptions (SQL echo parameters). |
| After F-01, `DEBUG=true` and `SQL_ECHO=true` (worst case) | Clean: 22 SQL statements echoed, every parameter list shown as "SQL parameters hidden due to hide_parameters=True"; 0 passwords, hashes, tokens, `Bearer` headers, bill text, image bytes or API keys. |

Every logger call in `backend/app` was also read:
- No logger writes a password, password hash, token, API key or bill bytes.
- OCR logs only the number of characters it extracted.
- Provider error bodies are cut to 200 characters, and neither Groq nor OCR.space echoes the key in them.
- Assistant questions are logged by length only.

The remaining personal data in logs is F-11.

The regression test `backend/tests/test_log_redaction.py` runs a login, a token refresh and a receipt upload with SQL echo forced on and every logger captured at DEBUG level. It asserts that none of these appear in the logs: the password, its hash, the tokens and their hashes, the bill text, the bill image bytes or a `Bearer` header. It also checks that a database error does not carry its parameters. With `hide_parameters` off, the test fails ("password hash appeared in the logs").

## 7. Secrets handling

- Real secrets live only in the host environment settings: Render for the backend (`render.yaml` marks `DATABASE_URL`, `SUPABASE_*`, `OCR_SPACE_API_KEY` and `GROQ_API_KEY` as `sync: false`, and `JWT_SECRET` uses `generateValue: true`) and Vercel for the website. Locally they are in `backend/.env`.
- `.env` files are ignored (`.gitignore`: `.env`, `.env.*`, `*.env`, with `!.env.example`; `backend/.gitignore`: `.env`). `git check-ignore` confirms `backend/.env` is ignored, and `git log` shows no `.env` file was ever committed; only the Gitleaks canary `tests/gitleaks-canary.env`, which holds AWS's documented example key, was.
- `git grep` for Groq (`gsk_`), `sk-` keys, JWTs (`eyJ…eyJ`), private-key blocks and key assignments found only placeholders (`.env.example`, `backend/.env.example`: "your…placeholder" values) and test fixtures (`backend/tests/test_config.py`, `test_rate_limiter.py`, `test_backup_scripts.py`). A full `git log -p` scan of every branch found the same placeholders and fixtures and no real secret.
- `.gitleaks.toml` and `.gitleaks-canary.toml` exist; Gitleaks should be run locally before PRs (F-15).

## 8. Conclusion

F-01, the only high-severity item, is fixed in this change and covered by `backend/tests/test_log_redaction.py`. The Medium and Low items are open with the owners listed above. F-14's runtime npm items are accepted until the Expo SDK 58 upgrade. The deployed HTTPS/HSTS check is pending a live URL.

Open high-severity items: 0
