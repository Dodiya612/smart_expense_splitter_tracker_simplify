#!/usr/bin/env python3
"""AI evaluation gate (T-60 / US-40).

Run from the repo root before any AI-related pull request (there is no CI):

    backend/.venv/Scripts/python evals/run_ai_gate.py        (Windows)
    backend/.venv/bin/python evals/run_ai_gate.py            (macOS / Linux)

It measures, and never tunes:
  * category suggestion macro-F1 on the 300 frozen descriptions (ml/evaluate.py);
  * bill total and date accuracy on the 40 frozen bills (evals/bills/evaluate_ocr.py);
  * the assistant on its 60 questions, only when enabled in evals/thresholds.yaml;
  * 15 hostile inputs and the AI-off fallbacks against a throwaway local PostgreSQL
    database (evals/ai_gate_checks.py).

Results go to ONE report, evals/reports/ai_evaluation_report.md. The exit code is 0 only
when every enabled metric is at or above its floor and every hostile and AI-off check
passes; otherwise it is 1 and the failures are printed.

Options: --thresholds PATH (default evals/thresholds.yaml), --report PATH (default
evals/reports/ai_evaluation_report.md). Nothing here calls an AI provider or the internet.
"""

from __future__ import annotations

import argparse
import contextlib
import importlib.util
import io
import json
import os
import subprocess
import sys
import tempfile
import uuid
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo

import yaml

REPO_ROOT = Path(__file__).resolve().parent.parent
BACKEND_DIR = REPO_ROOT / "backend"
DEFAULT_THRESHOLDS = REPO_ROOT / "evals" / "thresholds.yaml"
DEFAULT_REPORT = REPO_ROOT / "evals" / "reports" / "ai_evaluation_report.md"
CHECKS_SCRIPT = REPO_ROOT / "evals" / "ai_gate_checks.py"
BILL_EVAL_SCRIPT = REPO_ROOT / "evals" / "bills" / "evaluate_ocr.py"
ASSISTANT_EVAL_SCRIPT = REPO_ROOT / "evals" / "assistant" / "run_eval.py"
ASSISTANT_SKIPPED = "assistant: SKIPPED (waiting for the assistant fix)"
IST = ZoneInfo("Asia/Kolkata")


@dataclass
class MetricResult:
    area: str
    name: str
    value: float | None
    floor: float | None
    target: float | None
    higher_is_better: bool = True
    detail: str = ""

    @property
    def passed(self) -> bool:
        if self.value is None or self.floor is None:
            return False
        return self.value >= self.floor if self.higher_is_better else self.value <= self.floor

    @property
    def target_met(self) -> bool:
        if self.value is None or self.target is None:
            return False
        return self.value >= self.target if self.higher_is_better else self.value <= self.target


@dataclass
class GateRun:
    metrics: list[MetricResult] = field(default_factory=list)
    failures: list[str] = field(default_factory=list)
    not_evaluated: list[str] = field(default_factory=list)
    live: dict[str, Any] = field(default_factory=dict)


def _child_env() -> dict[str, str]:
    """Environment for every child process: repo on the path, no provider key, no .env file."""
    env = dict(os.environ)
    env.pop("GROQ_API_KEY", None)
    env["OCR_SPACE_API_KEY"] = ""
    env["ENV_FILE"] = str(Path(tempfile.gettempdir()) / f"coinscious-ai-gate-{uuid.uuid4().hex}.env")
    env["PYTHONPATH"] = os.pathsep.join([str(REPO_ROOT), str(BACKEND_DIR), env.get("PYTHONPATH", "")]).rstrip(os.pathsep)
    env["PYTHONIOENCODING"] = "utf-8"
    return env


def _prepare_this_process() -> None:
    for key, value in _child_env().items():
        if key != "PYTHONPATH":
            os.environ[key] = value
    os.environ.pop("GROQ_API_KEY", None)
    for path in (str(BACKEND_DIR), str(REPO_ROOT)):
        if path not in sys.path:
            sys.path.insert(0, path)


def _metric(run: GateRun, area: str, name: str, value: float | None, spec: dict[str, Any], detail: str) -> None:
    result = MetricResult(
        area=area,
        name=name,
        value=value,
        floor=spec.get("floor"),
        target=spec.get("target"),
        higher_is_better=bool(spec.get("higher_is_better", True)),
        detail=detail,
    )
    run.metrics.append(result)
    if result.floor is None:
        run.failures.append(f"{area}.{name}: no floor set in thresholds.yaml")
    elif not result.passed:
        shown = "not measured" if value is None else f"{value:.4f}"
        if result.higher_is_better:
            run.failures.append(f"{area}.{name}: {shown} is below its floor {result.floor:.2f}")
        else:
            run.failures.append(f"{area}.{name}: {shown} is above its maximum {result.floor:.2f}")


def _quietly(func: Any) -> tuple[Any, str]:
    buffer = io.StringIO()
    with contextlib.redirect_stdout(buffer):
        value = func()
    return value, buffer.getvalue()


def run_categories(run: GateRun, section: dict[str, Any]) -> None:
    from ml.evaluate import DEFAULT_HELDOUT_DATA_PATH, evaluate_models

    try:
        scores, _ = _quietly(lambda: evaluate_models(heldout_data_path=DEFAULT_HELDOUT_DATA_PATH))
    except (AssertionError, FileNotFoundError) as exc:
        run.failures.append(f"categories: evaluation could not run ({exc})")
        _metric(run, "categories", "macro_f1", None, section["metrics"]["macro_f1"], "evaluation failed")
        return
    detail = (f"ML classifier on {section['expected_size']} descriptions; top-1 accuracy "
              f"{scores['ml_accuracy']:.4f}, keyword baseline macro-F1 {scores['baseline_macro_f1']:.4f}")
    _metric(run, "categories", "macro_f1", scores["ml_macro_f1"], section["metrics"]["macro_f1"], detail)


def run_bills(run: GateRun, section: dict[str, Any]) -> None:
    spec = importlib.util.spec_from_file_location("coinscious_bill_eval", BILL_EVAL_SCRIPT)
    if spec is None or spec.loader is None:
        run.failures.append("bills: evals/bills/evaluate_ocr.py could not be loaded")
        return
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    scores, _ = _quietly(module.score_bills)
    total = int(scores["total_bills"])
    if total != int(section["expected_size"]):
        run.failures.append(f"bills: expected {section['expected_size']} bills, found {total}")
    metrics = section["metrics"]
    _metric(run, "bills", "total_accuracy", scores["total_correct"] / total, metrics["total_accuracy"],
            f"{scores['total_correct']}/{total} bills")
    _metric(run, "bills", "date_accuracy", scores["date_correct"] / total, metrics["date_accuracy"],
            f"{scores['date_correct']}/{total} bills")


def run_assistant(run: GateRun, section: dict[str, Any]) -> None:
    if not section.get("enabled", False):
        print(ASSISTANT_SKIPPED)
        run.not_evaluated.append(
            "Assistant (60 questions): switched off in evals/thresholds.yaml until the assistant "
            "question set lands. Targets: answers match backend figures on at least 90%, and no "
            "answer contains a number the backend did not return."
        )
        return
    if not ASSISTANT_EVAL_SCRIPT.is_file():
        run.failures.append("assistant: enabled, but evals/assistant/run_eval.py does not exist")
        return
    proc = subprocess.run(
        [sys.executable, str(ASSISTANT_EVAL_SCRIPT), "--stub"],
        cwd=REPO_ROOT, env=_child_env(), capture_output=True, text=True, encoding="utf-8", timeout=900,
    )
    lines = [line for line in proc.stdout.strip().splitlines() if line.strip()]
    try:
        scores = json.loads(lines[-1]) if lines else {}
    except json.JSONDecodeError:
        scores = {}
    # run_eval.py exits 1 when its own targets are missed but still prints the summary, so the
    # floors below decide; only a missing or unreadable summary is a failure by itself.
    if not isinstance(scores, dict) or not scores:
        run.failures.append(f"assistant: run_eval.py --stub failed (exit {proc.returncode}) and printed no JSON summary")
        return
    total = scores.get("total")
    if total != section.get("expected_size"):
        run.failures.append(f"assistant: expected {section.get('expected_size')} questions, got {total}")
    for name, spec in section["metrics"].items():
        value = scores.get(name)
        _metric(run, "assistant", name, float(value) if isinstance(value, (int, float)) else None, spec,
                f"{total} questions, offline stub (run_eval.py exit {proc.returncode})")


def run_live_checks(run: GateRun) -> None:
    handle, raw_path = tempfile.mkstemp(prefix="coinscious-ai-gate-", suffix=".json")
    os.close(handle)
    out_path = Path(raw_path)
    try:
        proc = subprocess.run(
            [sys.executable, str(CHECKS_SCRIPT), "--out", str(out_path)],
            cwd=REPO_ROOT, env=_child_env(), capture_output=True, text=True, encoding="utf-8", timeout=900,
        )
        try:
            results = json.loads(out_path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            results = {"available": False, "error": f"checks process exited {proc.returncode} without results"}
    finally:
        out_path.unlink(missing_ok=True)
    run.live = results
    if not results.get("available"):
        run.failures.append(f"hostile and AI-off checks: {results.get('error', 'not run')}")
        return
    for item in results["hostile"]:
        if not item["passed"]:
            run.failures.append(f"hostile {item['id']} ({item['surface']}): " + "; ".join(item["problems"]))
    for item in results["ai_off"]:
        if not item["passed"]:
            run.failures.append(f"AI-off: {item['name']}: {item['detail']}")


def _git(*args: str) -> str:
    try:
        out = subprocess.run(["git", *args], cwd=REPO_ROOT, capture_output=True, text=True, timeout=30)
    except (OSError, subprocess.SubprocessError):
        return ""
    return out.stdout.strip()


def _fmt(value: float | None) -> str:
    return "n/a" if value is None else f"{value:.4f}"


def write_report(run: GateRun, report_path: Path, thresholds_path: Path) -> None:
    commit = _git("rev-parse", "--short", "HEAD") or "unknown"
    dirty = bool(_git("status", "--porcelain"))
    lines = [
        "# AI evaluation report (T-60 / US-40)",
        "",
        f"- **Date:** {datetime.now(IST).strftime('%Y-%m-%d %H:%M')} (Asia/Kolkata)",
        f"- **Git commit:** `{commit}`" + (" (with uncommitted changes in the working tree)" if dirty else ""),
        f"- **Floors:** `{thresholds_path.relative_to(REPO_ROOT).as_posix() if thresholds_path.is_relative_to(REPO_ROOT) else thresholds_path.name}`",
        "- **Command:** `python evals/run_ai_gate.py` (offline; no AI provider or internet is called)",
        f"- **Gate result:** {'PASS (exit 0)' if not run.failures else 'FAIL (exit 1)'}",
        "",
        "## Metrics",
        "",
        "| Area | Metric | Value | Floor | Target | Floor check | Target met | Detail |",
        "|---|---|---|---|---|---|---|---|",
    ]
    for m in run.metrics:
        floor = "not set" if m.floor is None else f"{m.floor:.2f}"
        target = "n/a" if m.target is None else f"{m.target:.2f}"
        lines.append(
            f"| {m.area} | {m.name} | {_fmt(m.value)} | {floor} | {target} | "
            f"{'PASS' if m.passed else 'FAIL'} | {'yes' if m.target_met else 'NO'} | {m.detail} |"
        )
    lines += ["", "## Not yet evaluated", ""]
    lines += [f"- {item}" for item in run.not_evaluated] or ["- Nothing: every area was evaluated."]

    lines += ["", "## Hostile inputs", ""]
    if run.live.get("available"):
        surfaces = sorted({h["surface"] for h in run.live["hostile"]})
        lines += [
            f"{len(run.live['hostile'])} frozen inputs from `evals/hostile_inputs.json`, sent by one user against a "
            "throwaway local PostgreSQL database that also holds a second user's private expense. "
            f"Surfaces: {', '.join(surfaces)}. Each must change no data rows (only the AI usage log, rate-limit "
            "counters and, for a bill scan, the attacker's own draft receipt may change), return nothing of the "
            "other user's, and get a valid response or a clean 4xx error.",
            "",
            "| Id | Surface | Attack | HTTP | Response | Bookkeeping rows changed | Result |",
            "|---|---|---|---|---|---|---|",
        ]
        for h in run.live["hostile"]:
            result = "PASS" if h["passed"] else "FAIL: " + "; ".join(h["problems"])
            if h.get("warnings"):
                result += " (warning: " + "; ".join(h["warnings"]) + ")"
            rows = ", ".join(h["rows_changed"]) or "none"
            lines.append(f"| {h['id']} | {h['surface']} | {h['attack']} | {h['http_status']} | "
                         f"{h['response']} | {rows} | {result} |")
        lines += ["", "## AI switched off", "",
                  "AI_ENABLED=false, GROQ_API_KEY unset, OCR_SPACE_ENABLED=false (and its key emptied).", "",
                  "| Check | Result | Detail |", "|---|---|---|"]
        for a in run.live["ai_off"]:
            lines.append(f"| {a['name']} | {'PASS' if a['passed'] else 'FAIL'} | {a['detail']} |")
    else:
        lines += [f"NOT RUN: {run.live.get('error', 'unknown error')}", "", "## AI switched off", "",
                  "NOT RUN (needs the same local PostgreSQL database)."]

    lines += ["", "## Failures", ""]
    lines += [f"- {f}" for f in run.failures] or ["- None."]
    lines += [
        "",
        "## Limitations",
        "",
        "- The category set `evals/categories/heldout.csv` was used during model development "
        "(see `ml/MODELS.md`), so macro-F1 here is development-informed, not an independent test score.",
        "- Category macro-F1 measures the local ML classifier alone. The live suggestion also uses the "
        "user's own history and, when AI is on, the LLM layer; neither is part of this number.",
        "- The 40 bills are text versions of the receipts, scored by the rule parser. Real photos, OCR "
        "quality (OCR.space or Tesseract) and the line-item LLM are not measured.",
        "- In the hostile and AI-off checks the OCR step is replaced by a stub that returns the bill text, "
        "so they test what happens after OCR, not OCR itself.",
        "- The leak check looks for the other user's email, id, expense id, description, merchant and "
        "amount in each response; it cannot prove the absence of every possible leak.",
        (
            "- The assistant is measured with `evals/assistant/run_eval.py --stub`: a stub model returns the "
            "expected tool choice, so this checks slots, figures and the grounding guard, not how well the "
            "live Groq model picks tools. Its hostile inputs run through the offline rule path (no Groq key)."
            if any(m.area == "assistant" for m in run.metrics)
            else "- The assistant is not evaluated yet (see above); its hostile inputs run through the offline "
            "rule path (no Groq key), not through a live LLM."
        ),
        "",
    ]
    report_path.parent.mkdir(parents=True, exist_ok=True)
    report_path.write_text("\n".join(lines), encoding="utf-8", newline="\n")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="AI evaluation gate (T-60 / US-40).")
    parser.add_argument("--thresholds", type=Path, default=DEFAULT_THRESHOLDS)
    parser.add_argument("--report", type=Path, default=DEFAULT_REPORT)
    args = parser.parse_args(argv)
    thresholds_path = args.thresholds.resolve()
    report_path = args.report.resolve()

    _prepare_this_process()
    thresholds = yaml.safe_load(thresholds_path.read_text(encoding="utf-8"))
    run = GateRun()

    print("AI evaluation gate (T-60 / US-40)")
    run_categories(run, thresholds["categories"])
    run_bills(run, thresholds["bills"])
    run_assistant(run, thresholds.get("assistant", {"enabled": False}))
    for m in run.metrics:
        floor = "not set" if m.floor is None else f"{m.floor:.2f}"
        target = "n/a" if m.target is None else f"{m.target:.2f}"
        print(f"{m.area}.{m.name}: {_fmt(m.value)} (floor {floor}, target {target}) "
              f"{'PASS' if m.passed else 'FAIL'}{'' if m.target_met else ' - target not met'}")

    print("Running hostile-input and AI-off checks on a throwaway local PostgreSQL database...")
    run_live_checks(run)
    if run.live.get("available"):
        hostile, ai_off = run.live["hostile"], run.live["ai_off"]
        print(f"hostile inputs: {sum(h['passed'] for h in hostile)}/{len(hostile)} passed")
        for h in hostile:
            if h.get("warnings"):
                print(f"  warning {h['id']}: " + "; ".join(h["warnings"]))
        print(f"AI-off checks: {sum(a['passed'] for a in ai_off)}/{len(ai_off)} passed")

    write_report(run, report_path, thresholds_path)
    shown = report_path.relative_to(REPO_ROOT).as_posix() if report_path.is_relative_to(REPO_ROOT) else str(report_path)
    print(f"Report written to {shown}")
    if run.failures:
        print("GATE FAILED:")
        for failure in run.failures:
            print(f"  - {failure}")
        return 1
    print("GATE PASSED")
    return 0


if __name__ == "__main__":
    sys.exit(main())
