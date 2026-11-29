"""Tests for the AI evaluation gate (T-60 / US-40).

Done when: evals/run_ai_gate.py exits with a non-zero code when a metric drops below its
floor. The end-to-end runs start the real gate in a child process (offline; the hostile
and AI-off checks need a local PostgreSQL server and are skipped without one, like the
other *_pg tests). Reports go to a temporary folder, never to evals/reports/.
"""

from __future__ import annotations

import importlib.util
import subprocess
import sys
from pathlib import Path
from types import ModuleType

import yaml

from tests.test_transaction_integrity_pg import _admin_engine_or_skip

REPO_ROOT = Path(__file__).resolve().parents[2]
GATE_SCRIPT = REPO_ROOT / "evals" / "run_ai_gate.py"
THRESHOLDS = REPO_ROOT / "evals" / "thresholds.yaml"


def load_gate() -> ModuleType:
    spec = importlib.util.spec_from_file_location("coinscious_ai_gate", GATE_SCRIPT)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules["coinscious_ai_gate"] = module  # dataclasses need the module registered
    spec.loader.exec_module(module)
    return module


def run_gate(thresholds: Path, report: Path) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, str(GATE_SCRIPT), "--thresholds", str(thresholds), "--report", str(report)],
        cwd=REPO_ROOT, capture_output=True, text=True, encoding="utf-8", timeout=900,
    )


async def require_local_postgres() -> None:
    engine = await _admin_engine_or_skip()
    await engine.dispose()


def test_thresholds_file_has_targets_floors_and_an_enabled_assistant():
    config = yaml.safe_load(THRESHOLDS.read_text(encoding="utf-8"))
    assert config["categories"]["metrics"]["macro_f1"]["target"] == 0.85
    assert config["bills"]["metrics"]["total_accuracy"]["target"] == 0.90
    assert config["bills"]["metrics"]["date_accuracy"]["target"] == 0.85
    for area in ("categories", "bills"):
        for name, spec in config[area]["metrics"].items():
            assert isinstance(spec["floor"], float), f"{area}.{name} needs a floor"
            assert spec["floor"] == round(spec["floor"], 2)
    assistant = config["assistant"]
    assert assistant["enabled"] is True
    match, unreturned = assistant["metrics"]["answer_match_rate"], assistant["metrics"]["unreturned_number_rate"]
    assert match["target"] == 0.90 and isinstance(match["floor"], float)
    assert match.get("higher_is_better", True) is True  # a minimum
    assert unreturned["target"] == 0.0 and unreturned["floor"] == 0.0
    assert unreturned["higher_is_better"] is False  # a maximum: above 0.0 fails


async def test_gate_passes_with_the_real_thresholds_and_writes_the_report(tmp_path):
    await require_local_postgres()
    report = tmp_path / "report.md"
    proc = run_gate(THRESHOLDS, report)

    assert proc.returncode == 0, proc.stdout + proc.stderr
    assert "assistant: SKIPPED" not in proc.stdout
    assert "assistant.answer_match_rate: 1.0000 (floor 1.00, target 0.90) PASS" in proc.stdout
    assert "assistant.unreturned_number_rate: 0.0000 (floor 0.00, target 0.00) PASS" in proc.stdout
    assert "hostile inputs: 15/15 passed" in proc.stdout
    assert "GATE PASSED" in proc.stdout
    text = report.read_text(encoding="utf-8")
    assert "## Not yet evaluated" in text
    assert "Nothing: every area was evaluated." in text
    assert "| assistant | answer_match_rate | 1.0000 |" in text
    assert "| assistant | unreturned_number_rate | 0.0000 |" in text
    assert "| categories | macro_f1 |" in text
    assert "| bills | total_accuracy |" in text
    assert text.count("| H") >= 15
    assert "## AI switched off" in text
    assert "## Limitations" in text
    assert "Gate result:** PASS (exit 0)" in text


async def test_gate_exits_1_when_a_floor_is_above_the_measured_value(tmp_path):
    config = yaml.safe_load(THRESHOLDS.read_text(encoding="utf-8"))
    config["categories"]["metrics"]["macro_f1"]["floor"] = 0.99  # measured value is far below
    raised = tmp_path / "thresholds.yaml"
    raised.write_text(yaml.safe_dump(config), encoding="utf-8")
    report = tmp_path / "report.md"

    proc = run_gate(raised, report)

    assert proc.returncode == 1, proc.stdout + proc.stderr
    assert "GATE FAILED" in proc.stdout
    assert "categories.macro_f1" in proc.stdout and "below its floor 0.99" in proc.stdout
    # Only the raised floor fails; the assistant metrics still pass.
    assert "assistant" not in proc.stdout.split("GATE FAILED:")[1]
    assert "Gate result:** FAIL (exit 1)" in report.read_text(encoding="utf-8")


def test_floor_rules_for_higher_and_lower_is_better():
    gate = load_gate()
    up = gate.MetricResult("bills", "total_accuracy", 0.95, floor=0.95, target=0.90)
    assert up.passed and up.target_met
    assert not gate.MetricResult("bills", "total_accuracy", 0.9499, floor=0.95, target=0.90).passed
    down = gate.MetricResult("assistant", "unreturned_number_rate", 0.0, floor=0.0, target=0.0, higher_is_better=False)
    assert down.passed and down.target_met
    assert not gate.MetricResult("assistant", "unreturned_number_rate", 0.02, floor=0.0, target=0.0,
                                 higher_is_better=False).passed
    assert not gate.MetricResult("assistant", "answer_match_rate", None, floor=0.9, target=0.9).passed
    assert not gate.MetricResult("assistant", "answer_match_rate", 0.95, floor=None, target=0.9).passed


def test_disabled_assistant_is_skipped_and_not_a_failure(capsys):
    gate = load_gate()
    run = gate.GateRun()
    gate.run_assistant(run, {"enabled": False, "metrics": {}})
    assert "assistant: SKIPPED (waiting for the assistant fix)" in capsys.readouterr().out
    assert run.failures == []
    assert run.metrics == []
    assert len(run.not_evaluated) == 1


def test_enabled_assistant_runs_the_stub_eval_and_applies_floors(monkeypatch, tmp_path):
    gate = load_gate()
    script = tmp_path / "run_eval.py"
    script.write_text(
        "import json, sys\n"
        "assert sys.argv[1:] == ['--stub']\n"
        "print('60 questions evaluated')\n"
        "print(json.dumps({'total': 60, 'answer_match_rate': 0.93, 'unreturned_number_rate': 0.0}))\n",
        encoding="utf-8",
    )
    monkeypatch.setattr(gate, "ASSISTANT_EVAL_SCRIPT", script)
    section = {
        "enabled": True,
        "expected_size": 60,
        "metrics": {
            "answer_match_rate": {"target": 0.90, "floor": 0.92},
            "unreturned_number_rate": {"target": 0.0, "floor": 0.0, "higher_is_better": False},
        },
    }
    run = gate.GateRun()
    gate.run_assistant(run, section)
    assert run.failures == []
    assert [(m.name, m.value, m.passed) for m in run.metrics] == [
        ("answer_match_rate", 0.93, True),
        ("unreturned_number_rate", 0.0, True),
    ]

    section["metrics"]["answer_match_rate"]["floor"] = 0.95
    run = gate.GateRun()
    gate.run_assistant(run, section)
    assert any("assistant.answer_match_rate" in f for f in run.failures)

    # Switched on before floors are set: that is a failure, not a silent pass.
    section["metrics"]["answer_match_rate"]["floor"] = None
    run = gate.GateRun()
    gate.run_assistant(run, section)
    assert any("no floor set" in f for f in run.failures)


def test_enabled_assistant_without_its_script_fails(monkeypatch, tmp_path):
    gate = load_gate()
    monkeypatch.setattr(gate, "ASSISTANT_EVAL_SCRIPT", tmp_path / "missing.py")
    run = gate.GateRun()
    gate.run_assistant(run, {"enabled": True, "expected_size": 60, "metrics": {}})
    assert run.failures == ["assistant: enabled, but evals/assistant/run_eval.py does not exist"]


def test_unreturned_number_rate_above_its_maximum_fails_the_gate(monkeypatch, tmp_path):
    """US-40: an answer with a number the backend did not return must fail the gate (0.05 > 0.0)."""
    gate = load_gate()
    script = tmp_path / "run_eval.py"
    script.write_text(
        "import json, sys\n"
        "print('Invented numbers in answers: 3 (target 0)')\n"
        "print(json.dumps({'total': 60, 'answer_match_rate': 1.0, 'unreturned_number_rate': 0.05}))\n"
        "sys.exit(1)  # run_eval.py exits 1 on any invented number\n",
        encoding="utf-8",
    )
    monkeypatch.setattr(gate, "ASSISTANT_EVAL_SCRIPT", script)
    section = yaml.safe_load(THRESHOLDS.read_text(encoding="utf-8"))["assistant"]
    run = gate.GateRun()

    gate.run_assistant(run, section)

    assert run.failures == ["assistant.unreturned_number_rate: 0.0500 is above its maximum 0.00"]
    by_name = {m.name: m for m in run.metrics}
    assert by_name["answer_match_rate"].passed
    assert not by_name["unreturned_number_rate"].passed
