"""Fallback answers and suggestions (each suggestion is asked through the API in tests/test_assistant_eval_pg.py)."""

from datetime import date

from app.ai import fallbacks, tools
from app.ai.question_parser import parse_question



def test_the_suggestions_cover_all_eight_tools():
    chosen = {parse_question(q, date(2026, 11, 24)).tool for q in fallbacks.SUGGESTIONS}
    assert chosen == set(tools.TOOLS)


def test_fallback_answers_contain_no_figures():
    for build in (fallbacks.ai_disabled, fallbacks.quota_used_up, fallbacks.unsupported,
                  fallbacks.unsupported_scope, fallbacks.not_understood):
        response = build()
        assert response.source == "fallback" and response.suggestions == list(fallbacks.SUGGESTIONS)
        assert not any(ch.isdigit() for ch in response.answer)
