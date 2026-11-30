"""Groq LLM Client for expense category classification fallback.

Provides a resilient, timeout-bounded client to query Groq's chat completion
API when local model confidence is below the established 60% threshold.
Ensures zero data retention, strict validation against the 12 canonical categories,
and safe fallback without raising unhandled exceptions.
"""

from __future__ import annotations

import json
import logging
from typing import Any

import httpx

from app.core.config import settings

logger = logging.getLogger(__name__)

# Reasoning models think before they answer, and that thinking counts against max_tokens.
# For these, ask for short reasoning and add headroom so the answer itself is not cut off.
REASONING_MODEL_PREFIXES: tuple[str, ...] = ("openai/gpt-oss",)
REASONING_TOKEN_HEADROOM = 512


def is_reasoning_model(model: str | None) -> bool:
    return bool(model) and str(model).strip().lower().startswith(REASONING_MODEL_PREFIXES)


def with_model_options(payload: dict[str, Any]) -> dict[str, Any]:
    """Add the request options the configured model needs (returns the same dict)."""
    if is_reasoning_model(payload.get("model")):
        payload["reasoning_effort"] = "low"
        if isinstance(payload.get("max_tokens"), int):
            payload["max_tokens"] += REASONING_TOKEN_HEADROOM
    return payload


def groq_error_summary(response: Any) -> str:
    """HTTP status plus Groq's error code and message.

    Only the code and message are logged: Groq's error body can also carry the text the
    model generated (built from the user's bill or question), which must not reach logs.
    """
    status = getattr(response, "status_code", "?")
    try:
        error = response.json().get("error") or {}
    except Exception:  # noqa: BLE001 - body is not JSON
        return f"HTTP {status}"
    if not isinstance(error, dict):
        return f"HTTP {status}"
    code = str(error.get("code") or error.get("type") or "")[:60]
    message = str(error.get("message") or "")[:160]
    return f"HTTP {status} {code}: {message}".strip()


def extract_json_object(text: str | None) -> Any:
    """Parse a JSON object from a model reply, tolerating ``` fences or text around it."""
    if not text or not isinstance(text, str):
        return None
    cleaned = text.strip()
    if cleaned.startswith("```"):
        cleaned = cleaned.strip("`")
        if cleaned[:4].lower() == "json":
            cleaned = cleaned[4:]
        cleaned = cleaned.strip()
    try:
        return json.loads(cleaned)
    except (ValueError, TypeError):
        pass
    start, end = cleaned.find("{"), cleaned.rfind("}")
    if start == -1 or end <= start:
        return None
    try:
        return json.loads(cleaned[start : end + 1])
    except (ValueError, TypeError):
        return None


async def post_chat_completion(
    url: str,
    payload: dict[str, Any],
    headers: dict[str, str],
    timeout: float,
    http_client: httpx.AsyncClient | None = None,
) -> httpx.Response:
    """POST a chat completion; retry once without JSON mode if Groq rejects it with 400.

    Groq answers 400 (json_validate_failed) when a model's reply does not pass its JSON
    check. The retry asks for plain text; callers parse it with extract_json_object.
    """
    with_model_options(payload)

    async def _post(body: dict[str, Any]) -> httpx.Response:
        if http_client is not None:
            return await http_client.post(url, json=body, headers=headers, timeout=timeout)
        async with httpx.AsyncClient(timeout=timeout) as client:
            return await client.post(url, json=body, headers=headers)

    response = await _post(payload)
    if response.status_code == 400 and "response_format" in payload:
        logger.warning("Groq rejected the JSON-mode request (%s); retrying without JSON mode", groq_error_summary(response))
        retry_payload = {k: v for k, v in payload.items() if k != "response_format"}
        response = await _post(retry_payload)
    return response


CANONICAL_CATEGORIES: list[str] = [
    "Bills & Utilities",
    "Education",
    "Entertainment",
    "Food & Dining",
    "Gifts & Donations",
    "Groceries",
    "Health",
    "Other",
    "Personal Care",
    "Rent & Housing",
    "Shopping",
    "Travel & Transport",
]

# Case-insensitive map including common synonyms for robust matching
CATEGORY_LOOKUP: dict[str, str] = {c.lower(): c for c in CANONICAL_CATEGORIES}
CATEGORY_LOOKUP.update(
    {
        "food & drink": "Food & Dining",
        "food and drink": "Food & Dining",
        "food and dining": "Food & Dining",
        "dining": "Food & Dining",
        "transport": "Travel & Transport",
        "transportation": "Travel & Transport",
        "travel": "Travel & Transport",
        "travel & transport": "Travel & Transport",
        "travel and transport": "Travel & Transport",
        "utilities": "Bills & Utilities",
        "bills": "Bills & Utilities",
        "bills and utilities": "Bills & Utilities",
        "health & fitness": "Health",
        "health and fitness": "Health",
        "gifts": "Gifts & Donations",
        "donations": "Gifts & Donations",
        "gifts and donations": "Gifts & Donations",
        "rent": "Rent & Housing",
        "housing": "Rent & Housing",
        "rent and housing": "Rent & Housing",
    }
)


class GroqClient:
    """Async Groq API client with bounded timeout and category validation."""

    def __init__(
        self,
        api_key: str | None = None,
        model: str | None = None,
        timeout: float = 5.0,
        base_url: str = "https://api.groq.com/openai/v1",
        http_client: httpx.AsyncClient | None = None,
    ) -> None:
        self.api_key = api_key if api_key is not None else settings.GROQ_API_KEY
        self.model = model if model is not None else settings.GROQ_MODEL
        self.timeout = timeout
        self.base_url = base_url.rstrip("/")
        self._custom_client = http_client

    def is_configured(self) -> bool:
        """Check whether a non-empty Groq API key is present."""
        return bool(self.api_key and self.api_key.strip())

    async def classify_category(
        self,
        description: str,
        merchant: str | None = None,
    ) -> str | None:
        """Query Groq to classify an ambiguous expense into a canonical category.

        Args:
            description: Raw description of the expense.
            merchant: Optional merchant name.

        Returns:
            Canonical category name if successfully classified, else None.
        """
        if not self.is_configured():
            logger.debug("Groq API key not configured. Skipping LLM fallback.")
            return None

        prompt_system = (
            "You are an expense categorization assistant. Categorize the transaction into "
            "EXACTLY ONE of the following 12 canonical categories:\n"
            + "\n".join(f"- {c}" for c in CANONICAL_CATEGORIES)
            + "\nRespond ONLY with a valid JSON object in the exact format: "
            '{"category": "<category_name>"}'
        )

        user_content = f"Description: {description.strip()}"
        if merchant and merchant.strip():
            user_content += f"\nMerchant: {merchant.strip()}"

        payload: dict[str, Any] = {
            "model": self.model,
            "messages": [
                {"role": "system", "content": prompt_system},
                {"role": "user", "content": user_content},
            ],
            "temperature": 0.0,
            "max_tokens": 60,
            "response_format": {"type": "json_object"},
        }

        headers = {
            "Authorization": f"Bearer {self.api_key}",
            "Content-Type": "application/json",
        }

        try:
            response = await post_chat_completion(
                f"{self.base_url}/chat/completions",
                payload,
                headers,
                self.timeout,
                self._custom_client,
            )

            if response.status_code != 200:
                logger.warning("Groq category call failed (%s)", groq_error_summary(response))
                return None

            data = response.json()
            choices = data.get("choices")
            if not choices:
                return None

            message_content = choices[0].get("message", {}).get("content", "")
            parsed = extract_json_object(message_content)
            if not isinstance(parsed, dict):
                raise TypeError("reply is not a JSON object")
            raw_category = str(parsed.get("category") or "").strip().lower()

            canonical = CATEGORY_LOOKUP.get(raw_category)
            if canonical:
                return canonical

            logger.warning(
                "Groq LLM returned non-canonical category: '%s'", raw_category
            )
            return None

        except httpx.TimeoutException:
            logger.warning("Groq API request timed out after %s seconds", self.timeout)
            return None
        except httpx.RequestError as exc:
            logger.warning("Groq API network error: %s", exc)
            return None
        except (json.JSONDecodeError, KeyError, TypeError, ValueError) as exc:
            logger.warning("Failed to parse Groq response: %s", exc)
            return None

    # ------------------------------------------------------------------
    # Expense assistant (US-24 / T-57)
    # ------------------------------------------------------------------

    async def _chat(self, messages: list[dict[str, str]], max_tokens: int, json_mode: bool) -> str | None:
        """One bounded chat completion; None on any failure (the caller falls back)."""
        payload: dict[str, Any] = {
            "model": self.model,
            "messages": messages,
            "temperature": 0.0,
            "max_tokens": max_tokens,
        }
        if json_mode:
            payload["response_format"] = {"type": "json_object"}
        headers = {
            "Authorization": f"Bearer {self.api_key}",
            "Content-Type": "application/json",
        }
        try:
            response = await post_chat_completion(
                f"{self.base_url}/chat/completions", payload, headers, self.timeout, self._custom_client
            )
            if response.status_code != 200:
                logger.warning("Groq assistant call failed (%s)", groq_error_summary(response))
                return None
            choices = response.json().get("choices")
            if not choices:
                return None
            content = choices[0].get("message", {}).get("content")
            return content if isinstance(content, str) and content.strip() else None
        except httpx.TimeoutException:
            logger.warning("Groq assistant call timed out after %s seconds", self.timeout)
            return None
        except httpx.RequestError as exc:
            logger.warning("Groq assistant call network error: %s", type(exc).__name__)
            return None
        except (json.JSONDecodeError, KeyError, TypeError, ValueError, AttributeError) as exc:
            logger.warning("Failed to parse Groq assistant response: %s", type(exc).__name__)
            return None

    async def select_tool_call(
        self,
        question: str,
        tool_definitions: list[dict[str, Any]],
    ) -> dict[str, Any] | None:
        """Ask the model to pick ONE query tool and fill its slots.

        The model sees only the question and the tool definitions (names, purposes,
        slot schemas): no data, no SQL, no database access. Returns the parsed JSON
        object ``{"tool": ..., "slots": {...}}`` without validating it (the caller
        validates), or None if the call or the JSON fails.
        """
        if not self.is_configured():
            return None
        system = (
            "You choose a query tool for a personal expense tracker in India.\n"
            "Pick EXACTLY ONE tool from the list and fill its slots from the question. Use only "
            "slots defined in the tool's schema and leave out slots the question does not give.\n"
            "A period is an object with ONE of: date_range; month (with an optional year); year; "
            "last_days; or start_date and end_date (YYYY-MM-DD) only when the question writes both "
            "dates. Never work out a date yourself; leave the period out if none is named.\n"
            "Never write SQL or code. If no tool fits, or the question is about someone else's "
            'data, moving money or anything else, answer {"tool": null, "slots": {}}.\n'
            'Reply with JSON only, in the form {"tool": "<name or null>", "slots": {...}}.\n\n'
            "TOOLS:\n" + json.dumps(tool_definitions)
        )
        content = await self._chat(
            [{"role": "system", "content": system}, {"role": "user", "content": question.strip()}],
            max_tokens=200,
            json_mode=True,
        )
        if content is None:
            return None
        parsed = extract_json_object(content)
        if parsed is None:
            logger.warning("Groq tool selection was not valid JSON")
            return None
        return parsed if isinstance(parsed, dict) else None

    async def write_answer(
        self,
        question: str,
        tool_name: str,
        facts: dict[str, str],
    ) -> str | None:
        """Ask the model to word the answer using placeholders only.

        ``facts`` maps placeholder names to values the backend formatted (totals,
        counts, the period and labels taken from the question); a list built from
        stored data is only named, never sent. The model must write the placeholders,
        never the numbers; the backend fills them in and checks the result
        (app/ai/grounding.py).
        """
        if not self.is_configured():
            return None
        system = (
            "You word answers for a personal expense tracker. Write one or two short, friendly "
            "sentences that answer the question using the facts given.\n"
            "RULES: refer to every fact by its placeholder in curly braces, e.g. {total} or "
            "{period}. Some facts are lists the app fills in; use their placeholder where the list "
            "should go. Never write any digit, amount, date, percentage or number word yourself, "
            "and never add facts that are not listed. Reply with the sentence only."
        )
        listed = "\n".join(f"{{{name}}} = {value}" for name, value in facts.items())
        content = await self._chat(
            [
                {"role": "system", "content": system},
                {"role": "user", "content": f"Question: {question.strip()}\nTool: {tool_name}\nFacts:\n{listed}"},
            ],
            max_tokens=150,
            json_mode=False,
        )
        return content.strip() if content else None
