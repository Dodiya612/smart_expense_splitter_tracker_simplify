# Assistant evaluation set (T-57 / US-24)

`questions.json` holds the frozen 60 questions for `POST /api/v1/ai/ask` (one per line): the expected tool, slots, answer kind (`tool` or `fallback`), period and figures (`[label, paise]`) for reference date 2026-11-24 and the dataset in `backend/tests/test_assistant_eval_pg.py`. Done-when: at least 90% correct and zero invented numbers.

Coverage: `spend_total` 8, each other tool 7, no tool 3.

- **Tests (real PostgreSQL, no model):** `test_assistant_eval_pg.py` checks every question with a stubbed model (tool, slots, period, exact figures), the offline parser (at least 54/60) and an adversarial model whose wrong numbers must never reach the user.
- **Live run with the Groq model:** exits non-zero below 90% or on any invented number.

```bash
cd backend
GROQ_API_KEY=your-key PYTHONPATH=.. .venv/bin/python ../evals/assistant/run_eval.py
```

Options: `--timeout` (default 10 s), `--delay` between questions (default 2.5 s), `--stub` for an offline check without a key.
