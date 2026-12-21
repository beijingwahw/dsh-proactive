from __future__ import annotations

import hashlib
import importlib.util
import io
import json
from pathlib import Path
import sys
import tarfile
import tempfile
import time
import types

sys.dont_write_bytecode = True
RUNNER = Path(__file__).with_name("run_official_live_strict.py")
spec = importlib.util.spec_from_file_location("strict_runner_under_test", RUNNER)
assert spec is not None and spec.loader is not None
runner = importlib.util.module_from_spec(spec)
spec.loader.exec_module(runner)


class InvalidModelResponseError(Exception):
    pass


def exercise(mode: str, *, existing_output: bool = False, same_paths: bool = False, hash_mismatch: bool = False, runtime_missing: bool = False, archive_mismatch: bool = False, tree_invalid: bool = False, archive_escape: bool = False, workspace_crlf: bool = False, import_mismatch: bool = False, max_model_requests: int = 1000, max_wall_clock_ms: int = 900000):
    official_runtime = b"# fake official runtime\n"
    with tempfile.TemporaryDirectory(prefix="dsh-strict-runner-test-") as temporary:
        root = Path(temporary)
        runtime = root / "sim" / "pm_bench.py"
        if not runtime_missing:
            runtime.parent.mkdir(parents=True)
            runtime.write_bytes(
                b"# tampered workspace runtime\n"
                if hash_mismatch
                else official_runtime.replace(b"\n", b"\r\n")
                if workspace_crlf
                else official_runtime
            )
        (root / "official_helper.py").write_text("MARKER = 'workspace-contamination'\n", encoding="utf-8")
        scenario = root / "scenario.json"
        scenario.write_text("{}\n", encoding="utf-8")
        log = root / "run.log"
        prompt = log if same_paths else root / "prompt.log"
        metadata = root / "metadata.json"
        if existing_output:
            log.write_text("keep\n", encoding="utf-8")

        fake = types.ModuleType("pm_bench")
        fake.__file__ = str(runtime)
        fake.InvalidModelResponseError = InvalidModelResponseError
        fake.load_scenario = lambda value: {"scenario": value}
        fake.validate_scenario = lambda value: ([], [])
        fake.build_llm_client = lambda: object()

        def request_action():
            if mode == "invalid-response":
                raise InvalidModelResponseError("sensitive raw response")
            return {"action": "accept"}

        fake.request_model_action = request_action

        exported_directories = []

        def run_llm(*args, **kwargs):
            helper = importlib.import_module("official_helper")
            if helper.MARKER != "pinned-archive":
                raise AssertionError("WORKSPACE_MODULE_CONTAMINATION")
            exported_directories.append(Path(fake.__file__).resolve().parents[1])
            Path(kwargs["prompt_log_path"]).write_text("PROMPT\n", encoding="utf-8")
            marker = "FALLBACK_ACTION: accept\n" if mode == "fallback" else "RUN\n"
            Path(args[1]).write_text(marker, encoding="utf-8")
            if mode == "slow":
                time.sleep(0.01)
            if mode != "no-request":
                fake.request_model_action()
            if mode == "two-requests":
                fake.request_model_action()

        fake.run_llm = run_llm
        previous_fake = sys.modules.get("pm_bench")
        previous_argv = sys.argv
        previous_run = runner.subprocess.run
        archive_buffer = io.BytesIO()
        with tarfile.open(fileobj=archive_buffer, mode="w") as bundle:
            for name, content in {
                "sim/pm_bench.py": b"# altered archived runtime\n" if archive_mismatch else official_runtime,
                "official_helper.py": b"MARKER = 'pinned-archive'\n",
                "../escape" if archive_escape else "scenario-data.json": b"{}\n",
            }.items():
                info = tarfile.TarInfo(name)
                info.size = len(content)
                info.mtime = 0
                bundle.addfile(info, io.BytesIO(content))
        archive_bytes = archive_buffer.getvalue()

        def fake_run(command, **kwargs):
            if "archive" in command:
                return types.SimpleNamespace(stdout=archive_bytes)
            if "rev-parse" in command:
                value = "invalid-tree" if tree_invalid and "HEAD^{tree}" in command else runner.EXPECTED_PMBENCH_COMMIT
                if "HEAD^{tree}" in command and not tree_invalid:
                    value = "1" * 40
                return types.SimpleNamespace(stdout=value + "\n")
            raise AssertionError(f"unexpected subprocess: {command}")

        previous_temporary_directory = runner.tempfile.TemporaryDirectory

        def controlled_temporary_directory(*temporary_args, **temporary_kwargs):
            directory = previous_temporary_directory(*temporary_args, **temporary_kwargs)
            fake.__file__ = str(
                root / "wrong-runtime.py"
                if import_mismatch
                else Path(directory.name) / "sim" / "pm_bench.py"
            )
            return directory

        previous_expected_runtime_sha256 = runner.EXPECTED_PMBENCH_RUNTIME_SHA256
        runner.EXPECTED_PMBENCH_RUNTIME_SHA256 = hashlib.sha256(official_runtime).hexdigest()
        sys.modules["pm_bench"] = fake
        runner.subprocess.run = fake_run
        runner.tempfile.TemporaryDirectory = controlled_temporary_directory
        sys.argv = [
            str(RUNNER), "--pmbench-root", str(root), "--scenario", str(scenario),
            "--model", "fake/model", "--backend", "openai", "--log", str(log),
            "--prompt-log", str(prompt), "--metadata", str(metadata),
            "--max-model-requests", str(max_model_requests), "--max-wall-clock-ms", str(max_wall_clock_ms),
        ]
        try:
            result = runner.main()
            record = json.loads(metadata.read_text(encoding="utf-8")) if metadata.exists() else None
            preserved = log.read_text(encoding="utf-8") if existing_output else None
            return result, record, preserved, all(not directory.exists() for directory in exported_directories)
        finally:
            runner.EXPECTED_PMBENCH_RUNTIME_SHA256 = previous_expected_runtime_sha256
            runner.subprocess.run = previous_run
            runner.tempfile.TemporaryDirectory = previous_temporary_directory
            sys.argv = previous_argv
            if previous_fake is None:
                sys.modules.pop("pm_bench", None)
            else:
                sys.modules["pm_bench"] = previous_fake


checks = []


def verify(name, condition):
    if not condition:
        raise AssertionError(name)
    checks.append(name)


code, record, _, cleaned = exercise("valid")
verify("valid fake-runtime run passes with bounded live-use claim", code == 0 and record["status"] == "PASS" and record["liveModelUsed"] is True and record["modelRequestCount"] == 1)
verify("valid fake-runtime run records decoding and runtime provenance", record["maxTimeRequests"] == 5 and record["maxTokens"] == 256 and record["enableHeartbeat"] is False and record["autoHeartbeatMinutes"] is None and bool(record["pythonVersion"]) and bool(record["platform"]))
verify("strict runner records request and wall-clock budgets", record["maxModelRequests"] == 1000 and record["maxWallClockMs"] == 900000)
verify("strict runner records one nonnegative latency per request", len(record["modelRequestLatenciesMs"]) == record["modelRequestCount"] == 1 and record["modelRequestLatenciesMs"][0] >= 0 and record["modelRequestLatencySummary"]["count"] == 1)
verify("strict runner records nonnegative total wall-clock latency", record["wallClockMs"] >= 0)
verify("LF workspace and official runtime hashes match without normalization drift", record["workspaceRuntimeSha256"] == record["officialRuntimeSha256"] and record["workspaceRuntimeLineEndingsChanged"] is False)
verify("pinned runtime environment contract is recorded without secrets", record["officialEnvPathArgument"] == ".env" and record["officialEnvPathSemantics"] == "IGNORED_BY_PINNED_RUNTIME_API_KEY_FROM_ENVIRONMENT")
verify("valid fake-runtime run hashes both artifacts", len(record["artifacts"]["runLogSha256"]) == 64 and len(record["artifacts"]["promptLogSha256"]) == 64)
verify("valid fake-runtime run records zero fallback markers", record["fallbackMarkerCount"] == 0)
verify("pinned archive prevents workspace helper contamination", record["officialCodeSource"] == "TEMPORARY_GIT_ARCHIVE_OF_PINNED_COMMIT" and record["officialTree"] == "1" * 40 and len(record["officialArchiveSha256"]) == 64)
verify("official archive export is removed after the run", cleaned)

code, record, _, cleaned = exercise("valid", workspace_crlf=True)
verify("Windows CRLF workspace checkout is accepted without weakening archived bytes", code == 0 and record["status"] == "PASS" and record["workspaceRuntimeLineEndingsNormalized"] is True and cleaned)
verify("CRLF workspace metadata preserves the raw hash and normalized official hash", record["workspaceRuntimeSha256"] != record["officialRuntimeSha256"] and record["workspaceRuntimeLineEndingsChanged"] is True)

code, record, _, _ = exercise("invalid-response")
verify("invalid model response fails closed", code == 1 and record["status"] == "FAIL" and record["liveModelUsed"] is False and record["modelRequestCount"] == 1)
verify("invalid model response does not leak raw error text", "sensitive raw response" not in json.dumps(record) and "errorClass" in record)

code, record, _, _ = exercise("fallback")
verify("fallback marker fails closed", code == 1 and record["status"] == "FAIL" and record["liveModelUsed"] is False and record["modelRequestCount"] == 1)

code, record, _, _ = exercise("no-request")
verify("zero model requests fails closed", code == 1 and record["status"] == "FAIL" and record["liveModelUsed"] is False and record["modelRequestCount"] == 0)

code, record, _, _ = exercise("two-requests", max_model_requests=1)
verify("model request budget fails closed before exceeding the cap", code == 1 and record["status"] == "FAIL" and record["modelRequestCount"] == 1 and len(record["modelRequestLatenciesMs"]) == 1)

code, record, _, _ = exercise("slow", max_wall_clock_ms=1)
verify("wall-clock budget fails closed after recording elapsed time", code == 1 and record["status"] == "FAIL" and record["errorClass"] == "PMBENCH_WALL_CLOCK_BUDGET_EXCEEDED" and record["wallClockMs"] > 1)

try:
    exercise("valid", existing_output=True)
except RuntimeError as error:
    verify("existing outputs are never overwritten", str(error) == "PMBENCH_OUTPUT_EXISTS_REFUSING_OVERWRITE")
else:
    raise AssertionError("existing outputs are never overwritten")

try:
    exercise("valid", same_paths=True)
except RuntimeError as error:
    verify("aliased output paths are rejected", str(error) == "PMBENCH_OUTPUT_PATHS_MUST_BE_DISTINCT")
else:
    raise AssertionError("aliased output paths are rejected")

try:
    exercise("valid", hash_mismatch=True)
except RuntimeError as error:
    verify("official runtime hash mismatch is rejected", str(error) == "PMBENCH_RUNTIME_HASH_MISMATCH")
else:
    raise AssertionError("official runtime hash mismatch is rejected")

try:
    exercise("valid", runtime_missing=True)
except RuntimeError as error:
    verify("missing official runtime is rejected", str(error) == "PMBENCH_RUNTIME_MISSING")
else:
    raise AssertionError("missing official runtime is rejected")

try:
    exercise("valid", tree_invalid=True)
except RuntimeError as error:
    verify("invalid official tree identity is rejected", str(error) == "PMBENCH_TREE_ID_INVALID")
else:
    raise AssertionError("invalid official tree identity is rejected")

try:
    exercise("valid", archive_mismatch=True)
except RuntimeError as error:
    verify("archived runtime hash mismatch is rejected", str(error) == "PMBENCH_ARCHIVED_RUNTIME_HASH_MISMATCH")
else:
    raise AssertionError("archived runtime hash mismatch is rejected")

try:
    exercise("valid", archive_escape=True)
except tarfile.FilterError:
    verify("archive path escape is rejected before extraction", True)
else:
    raise AssertionError("archive path escape is rejected before extraction")

try:
    exercise("valid", import_mismatch=True)
except RuntimeError as error:
    verify("imported runtime outside the pinned archive is rejected", str(error) == "PMBENCH_RUNTIME_IMPORT_MISMATCH")
else:
    raise AssertionError("imported runtime outside the pinned archive is rejected")

print(json.dumps({"status": "PASS", "checks": len(checks), "evidenceClass": "SCRIPTED_RUNNER_MECHANICS_NOT_LIVE_MODEL_EVIDENCE"}, indent=2))
