from __future__ import annotations

import argparse
import datetime
import hashlib
import io
import json
import os
from pathlib import Path
import platform
import subprocess
import sys
import tarfile
import tempfile
import time


EXPECTED_PMBENCH_COMMIT = "e1093c470c8981daf522d4ef047a7c3a71e077d7"
EXPECTED_PMBENCH_RUNTIME_SHA256 = "d8ec27d8dcf4679d7a789c52fc305286df460844d47e9f116b81f2400ac254d8"


def now() -> str:
    return datetime.datetime.now(datetime.timezone.utc).isoformat()


def sha256(path: Path, *, normalize_line_endings: bool = False) -> str:
    if normalize_line_endings:
        return hashlib.sha256(path.read_bytes().replace(b"\r\n", b"\n")).hexdigest()
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def latency_summary(values: list[float]) -> dict:
    if not values:
        return {"count": 0, "minMs": None, "maxMs": None, "meanMs": None, "p50Ms": None, "p95Ms": None}
    ordered = sorted(values)
    return {
        "count": len(ordered),
        "minMs": ordered[0],
        "maxMs": ordered[-1],
        "meanMs": sum(ordered) / len(ordered),
        "p50Ms": ordered[(len(ordered) - 1) // 2],
        "p95Ms": ordered[min(len(ordered) - 1, int(len(ordered) * 0.95))],
    }


def write_json_atomic(path: Path, value: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary_path = None
    try:
        with tempfile.NamedTemporaryFile(
            mode="w",
            encoding="utf-8",
            dir=path.parent,
            prefix=f".{path.name}.",
            suffix=".tmp",
            delete=False,
        ) as stream:
            temporary_path = Path(stream.name)
            stream.write(json.dumps(value, indent=2, ensure_ascii=False) + "\n")
        os.replace(temporary_path, path)
    finally:
        if temporary_path is not None:
            temporary_path.unlink(missing_ok=True)


def main() -> int:
    parser = argparse.ArgumentParser(description="Run a strict live-model PM-Bench session without oracle fallback.")
    parser.add_argument("--pmbench-root", required=True)
    parser.add_argument("--scenario", required=True)
    parser.add_argument("--model", required=True)
    parser.add_argument("--backend", required=True, choices=["openai", "openrouter", "sglang"])
    parser.add_argument("--base-url")
    parser.add_argument("--log", required=True)
    parser.add_argument("--prompt-log", required=True)
    parser.add_argument("--metadata", required=True)
    parser.add_argument("--max-time-requests", type=int, default=5)
    parser.add_argument("--max-model-requests", type=int, default=1000)
    parser.add_argument("--max-wall-clock-ms", type=int, default=900000)
    parser.add_argument("--max-tokens", type=int, default=256)
    parser.add_argument("--enable-heartbeat", action="store_true")
    parser.add_argument("--auto-heartbeat-minutes", type=int)
    args = parser.parse_args()
    if args.max_time_requests < 1 or args.max_model_requests < 1 or args.max_wall_clock_ms < 1 or args.max_tokens < 1:
        raise RuntimeError("PMBENCH_INVALID_RUN_BUDGET")

    pmbench_root = Path(args.pmbench_root).resolve()
    scenario_path = Path(args.scenario).resolve()
    log_path = Path(args.log).resolve()
    prompt_log_path = Path(args.prompt_log).resolve()
    metadata_path = Path(args.metadata).resolve()
    runtime_path = pmbench_root / "sim" / "pm_bench.py"
    if not runtime_path.is_file():
        raise RuntimeError("PMBENCH_RUNTIME_MISSING")
    for output in (log_path, prompt_log_path, metadata_path):
        if output.exists():
            raise RuntimeError("PMBENCH_OUTPUT_EXISTS_REFUSING_OVERWRITE")
    if len({log_path, prompt_log_path, metadata_path}) != 3:
        raise RuntimeError("PMBENCH_OUTPUT_PATHS_MUST_BE_DISTINCT")

    commit = subprocess.run(
        ["git", "-C", str(pmbench_root), "rev-parse", "HEAD"],
        check=True,
        capture_output=True,
        text=True,
    ).stdout.strip()
    if commit != EXPECTED_PMBENCH_COMMIT:
        raise RuntimeError("PMBENCH_COMMIT_MISMATCH")
    official_tree = subprocess.run(
        ["git", "-C", str(pmbench_root), "rev-parse", "HEAD^{tree}"],
        check=True,
        capture_output=True,
        text=True,
    ).stdout.strip()
    if not official_tree or any(character not in "0123456789abcdef" for character in official_tree) or len(official_tree) != 40:
        raise RuntimeError("PMBENCH_TREE_ID_INVALID")

    workspace_runtime_sha256 = sha256(runtime_path)
    runtime_sha256 = sha256(runtime_path, normalize_line_endings=True)
    if runtime_sha256 != EXPECTED_PMBENCH_RUNTIME_SHA256:
        raise RuntimeError("PMBENCH_RUNTIME_HASH_MISMATCH")

    archive = subprocess.run(
        ["git", "-C", str(pmbench_root), "archive", "--format=tar", commit],
        check=True,
        capture_output=True,
    ).stdout
    archive_sha256 = hashlib.sha256(archive).hexdigest()
    official_export = tempfile.TemporaryDirectory(prefix="dsh-pmbench-official-")
    exported_root = Path(official_export.name)
    try:
        with tarfile.open(fileobj=io.BytesIO(archive), mode="r:") as bundle:
            bundle.extractall(exported_root, filter="data")
        exported_runtime = exported_root / "sim" / "pm_bench.py"
        if not exported_runtime.is_file() or sha256(exported_runtime) != EXPECTED_PMBENCH_RUNTIME_SHA256:
            raise RuntimeError("PMBENCH_ARCHIVED_RUNTIME_HASH_MISMATCH")

        sys.path.insert(0, str(exported_root))
        sys.path.insert(0, str(exported_root / "sim"))
        import pm_bench

        if Path(pm_bench.__file__).resolve() != exported_runtime:
            raise RuntimeError("PMBENCH_RUNTIME_IMPORT_MISMATCH")
        if not callable(pm_bench.build_llm_client) or not callable(pm_bench.run_llm):
            raise RuntimeError("PMBENCH_OFFICIAL_CLIENT_OR_LOOP_MISSING")

        scenario = pm_bench.load_scenario(str(scenario_path))
        errors, warnings = pm_bench.validate_scenario(scenario)
        if errors:
            raise RuntimeError(f"PMBENCH_SCENARIO_INVALID:{errors}")

        original_request_action = pm_bench.request_model_action
        model_request_count = 0
        model_request_latencies_ms = []

        def strict_request_action(*call_args, **call_kwargs):
            nonlocal model_request_count
            if model_request_count >= args.max_model_requests:
                raise RuntimeError("PMBENCH_MODEL_REQUEST_BUDGET_EXCEEDED")
            model_request_count += 1
            started = time.perf_counter()
            try:
                return original_request_action(*call_args, **call_kwargs)
            except pm_bench.InvalidModelResponseError as exc:
                raise RuntimeError("PMBENCH_STRICT_MODEL_RESPONSE_REJECTED") from exc
            finally:
                model_request_latencies_ms.append((time.perf_counter() - started) * 1000.0)

        pm_bench.request_model_action = strict_request_action
        metadata = {
            "schemaVersion": "1.0.0-pmbench-strict-live-run",
            "startedAt": now(),
            "endedAt": None,
            "status": "RUNNING",
            "officialCommit": commit,
            "officialTree": official_tree,
            "officialArchiveSha256": archive_sha256,
            "officialRuntimeSha256": runtime_sha256,
            "workspaceRuntimeSha256": workspace_runtime_sha256,
            "workspaceRuntimeLineEndingsNormalized": True,
            "workspaceRuntimeLineEndingsChanged": workspace_runtime_sha256 != runtime_sha256,
            "officialCodeSource": "TEMPORARY_GIT_ARCHIVE_OF_PINNED_COMMIT",
            "scenarioSha256": sha256(scenario_path),
            "model": args.model,
            "backend": args.backend,
            "baseUrlConfigured": args.base_url is not None,
            "maxTimeRequests": args.max_time_requests,
            "maxModelRequests": args.max_model_requests,
            "maxWallClockMs": args.max_wall_clock_ms,
            "maxTokens": args.max_tokens,
            "enableHeartbeat": args.enable_heartbeat,
            "autoHeartbeatMinutes": args.auto_heartbeat_minutes,
            "pythonVersion": platform.python_version(),
            "platform": platform.platform(),
            "officialEnvPathArgument": ".env",
            "officialEnvPathSemantics": "IGNORED_BY_PINNED_RUNTIME_API_KEY_FROM_ENVIRONMENT",
            "liveModelRequested": True,
            "liveModelUsed": False,
            "modelRequestCount": 0,
            "scriptedPolicyUsed": False,
            "oracleFallbackPermitted": False,
            "scenarioWarnings": warnings,
            "artifacts": {
                "runLog": str(log_path),
                "promptLog": str(prompt_log_path),
            },
        }
        write_json_atomic(metadata_path, metadata)
        run_started = time.perf_counter()
        try:
            pm_bench.run_llm(
                scenario,
                str(log_path),
                args.model,
                ".env",
                args.max_time_requests,
                args.backend,
                args.base_url,
                None,
                prompt_log_path=str(prompt_log_path),
                show_task_legend=False,
                out_dir=None,
                enable_heartbeat=args.enable_heartbeat,
                auto_heartbeat_minutes=args.auto_heartbeat_minutes,
                max_tokens=args.max_tokens,
            )
            if not log_path.is_file():
                raise RuntimeError("PMBENCH_RUN_LOG_EMPTY")
            if not prompt_log_path.is_file():
                raise RuntimeError("PMBENCH_PROMPT_LOG_EMPTY")
            prompt_log = prompt_log_path.read_text(encoding="utf-8")
            run_log = log_path.read_text(encoding="utf-8")
            if not run_log:
                raise RuntimeError("PMBENCH_RUN_LOG_EMPTY")
            if not prompt_log:
                raise RuntimeError("PMBENCH_PROMPT_LOG_EMPTY")
            if "FALLBACK_ACTION:" in prompt_log or "FALLBACK_ACTION:" in run_log:
                raise RuntimeError("PMBENCH_FALLBACK_MARKER_PRESENT")
            if model_request_count <= 0:
                raise RuntimeError("PMBENCH_NO_MODEL_REQUEST_OBSERVED")
            metadata["modelRequestCount"] = model_request_count
            metadata["modelRequestLatenciesMs"] = model_request_latencies_ms
            metadata["modelRequestLatencySummary"] = latency_summary(model_request_latencies_ms)
            metadata["status"] = "PASS"
            metadata["liveModelUsed"] = True
            metadata["artifacts"]["runLogSha256"] = sha256(log_path)
            metadata["artifacts"]["promptLogSha256"] = sha256(prompt_log_path)
            metadata["fallbackMarkerCount"] = prompt_log.count("FALLBACK_ACTION:") + run_log.count("FALLBACK_ACTION:")
        except (Exception, SystemExit) as exc:
            metadata["status"] = "FAIL"
            metadata["modelRequestCount"] = model_request_count
            metadata["errorClass"] = type(exc).__name__
            return_code = 1
        else:
            return_code = 0
        finally:
            metadata["endedAt"] = now()
            metadata["wallClockMs"] = (time.perf_counter() - run_started) * 1000.0
            metadata["modelRequestLatenciesMs"] = model_request_latencies_ms
            metadata["modelRequestLatencySummary"] = latency_summary(model_request_latencies_ms)
            if metadata["status"] == "PASS" and metadata["wallClockMs"] > args.max_wall_clock_ms:
                metadata["status"] = "FAIL"
                metadata["errorClass"] = "PMBENCH_WALL_CLOCK_BUDGET_EXCEEDED"
                return_code = 1
            write_json_atomic(metadata_path, metadata)
        return return_code
    finally:
        official_export.cleanup()


if __name__ == "__main__":
    raise SystemExit(main())
