"""Independent semantic verifier for phase3 batch181.

This verifier keeps experiment integrity checks separate from the result's own
self-report. It checks frozen inputs, implementation hashes, runtime replay,
and the rendered report. It intentionally fails closed when a result claims a
promotion or when the reserve experiment is silently rewritten.
"""
from __future__ import annotations

from hashlib import sha256
from pathlib import Path
import json
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
BASE = ROOT / "benchmarks" / "proactive" / "evidence-upgrade"
HERE = BASE / "phase3-batch181"
IMPLEMENTATION = HERE / "implementation.json"
FREEZE = HERE / "freeze.json"
RESULT = HERE / "result.json"
DOC = ROOT / "docs" / "inspection-reserve-batch181.md"


def digest(path: Path) -> str:
    raw = path.read_bytes()
    # Experiment artifacts are byte-frozen. Source files outside the benchmark
    # tree use the repository's historical LF-normalized manifest convention.
    if BASE in path.parents:
        payload = raw
    else:
        payload = raw.replace(b"\r\n", b"\n")
    return sha256(payload).hexdigest()


def load(path: Path):
    return json.loads(path.read_bytes())


def check_manifest() -> None:
    frozen = load(FREEZE)
    assert isinstance(frozen, dict) and frozen, "empty B181 freeze manifest"
    for name, expected in frozen.items():
        path = ROOT / name
        assert path.is_file(), f"missing frozen artifact: {name}"
        actual = digest(path)
        assert actual == expected, f"frozen hash mismatch: {name}"

    implementation = load(IMPLEMENTATION)
    assert isinstance(implementation, dict) and implementation, "empty implementation manifest"
    for name, expected in implementation.items():
        path = ROOT / name
        assert path.is_file(), f"missing implementation artifact: {name}"
        actual = digest(path)
        assert actual == expected, f"implementation hash mismatch: {name}"

    assert digest(FREEZE) == implementation[str(FREEZE.relative_to(ROOT)).replace("\\", "/")], \
        "implementation does not bind freeze.json"


def run(*args: str, expected_output: str | None = None) -> str:
    p = subprocess.run(args, cwd=ROOT, check=True, text=True,
                       stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    output = p.stdout.strip()
    if expected_output is not None:
        assert output == expected_output, f"unexpected output from {' '.join(args)}: {output!r}"
    return output


def check_result_and_report() -> None:
    result = load(RESULT)
    assert result.get("deployment") is False, "B181 result must not enable deployment"
    assert result.get("primaryPassed") is False, "B181 primary gate unexpectedly passed"
    assert result.get("learningPassed") is False, "B181 learning gate unexpectedly passed"
    assert result.get("ope", {}).get("identified") is False, "B181 OPE must remain unidentified"
    totals = result.get("totals", {})
    for mode in ("reserve", "capped", "support", "never", "frozen", "shuffle", "reset", "static"):
        row = totals.get(mode)
        assert row is not None, f"missing result total: {mode}"
        for field in ("logical", "integrated", "net", "hits", "reads", "rescued"):
            assert isinstance(row.get(field), (int, float)), f"missing numeric {mode}.{field}"
    contrasts = result.get("contrasts", {})
    assert contrasts["never"]["delta"]["logical"] > 0
    assert contrasts["support"]["delta"]["logical"] < 0
    assert contrasts["masked"]["differentActions"] == 0, "masked timing-only contrast was changed"

    text = DOC.read_text(encoding="utf-8")
    assert "<!-- calculated -->" in text and "<!-- end -->" in text
    reserve = totals["reserve"]
    expected_cell = f"| reserve | {reserve['hits']:.0f} | {reserve['reads']:.0f} | {reserve['rescued']:.0f} | {reserve['logical']:.1f} | {reserve['integrated']:.1f} | {reserve['net']:.4f} |"
    assert expected_cell in text, "rendered report does not quote result.json"


def verify() -> None:
    check_manifest()
    run("node", "node_modules/typescript/bin/tsc", "--noEmit", "--pretty", "false")
    run("node", "--import", "tsx", str(HERE / "counter.mjs"),
        expected_output="Synthetic zero rescue, last chance, capped, duplicate and recovery passed.")
    run("node", "--import", "tsx", str(HERE / "replay.mjs"),
        expected_output="{ planCount: 4608, restored: 288, checks: 60 }")
    # score181 without --record is a semantic replay check against the stored result
    run(sys.executable, "-B", str(HERE / "score181.py"))
    # report.py is deterministic and rewrites only its calculated table
    run(sys.executable, "-B", str(HERE / "report.py"), "--render",
        expected_output="B181 table rendered")
    check_result_and_report()
    print("B181 independent semantic verification passed. No promotion.")


if __name__ == "__main__":
    if not __debug__ or sys.argv[1:]:
        raise SystemExit("enable assertions, no arguments")
    verify()