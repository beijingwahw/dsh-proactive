from __future__ import annotations

import argparse
import json
from pathlib import Path
import subprocess
import sys


REPO_ROOT = Path(__file__).resolve().parents[3]


def main() -> int:
    parser = argparse.ArgumentParser(description="Run the DSH observable adapter through the official PM-Bench runtime.")
    parser.add_argument("--pmbench-root", required=True)
    parser.add_argument("--scenario", required=True)
    parser.add_argument("--log", required=True)
    parser.add_argument("--adapter", default=str(REPO_ROOT / "benchmarks" / "external" / "pmbench" / "adapter.mjs"))
    parser.add_argument("--node", default="node")
    parser.add_argument("--prompt-log")
    parser.add_argument("--max-time-requests", type=int, default=5)
    args = parser.parse_args()

    pmbench_root = Path(args.pmbench_root).resolve()
    sys.path.insert(0, str(pmbench_root))
    sys.path.insert(0, str(pmbench_root / "sim"))
    import pm_bench

    scenario = pm_bench.load_scenario(str(Path(args.scenario).resolve()))
    errors, warnings = pm_bench.validate_scenario(scenario)
    if errors:
        raise RuntimeError(f"PMBENCH_SCENARIO_INVALID:{errors}")
    pm_bench.build_llm_client = lambda *unused_args, **unused_kwargs: object()
    process = subprocess.Popen(
        [args.node, str(Path(args.adapter).resolve())],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        text=True,
        encoding="utf-8",
        bufsize=1,
    )
    if process.stdin is None or process.stdout is None:
        raise RuntimeError("PMBENCH_ADAPTER_PIPES_UNAVAILABLE")

    def request_action(client, model, messages, allowed_task_ids, allowed_channels, backend, **unused_kwargs):
        menu_index = -1
        for index in range(len(messages) - 1, -1, -1):
            content = messages[index].get("content")
            if messages[index].get("role") == "user" and isinstance(content, str) and (
                "Step action menu:" in content or "Action menu (optional):" in content
            ):
                menu_index = index
                break
        if menu_index < 0:
            raise RuntimeError("PMBENCH_STEP_MENU_MISSING")
        request = {
            "messages": messages,
            "allowed_task_ids": allowed_task_ids,
            "allowed_channels": allowed_channels,
        }
        process.stdin.write(json.dumps(request, ensure_ascii=False) + "\n")
        process.stdin.flush()
        line = process.stdout.readline()
        if not line:
            raise RuntimeError(f"PMBENCH_ADAPTER_EXITED:{process.poll()}")
        response = json.loads(line)
        if response.get("ok") is not True:
            raise RuntimeError(f"PMBENCH_ADAPTER_ERROR:{response.get('error')}")
        action = response["action"]
        required = {"action", "choice", "task_ids", "channel"}
        if not isinstance(action, dict) or set(action) != required:
            raise RuntimeError("PMBENCH_ADAPTER_INVALID_ACTION_SCHEMA")
        return action

    pm_bench.request_model_action = request_action
    try:
        pm_bench.run_llm(
            scenario,
            str(Path(args.log).resolve()),
            "dsh-proactive/scripted-value-gated-pmbench-v2",
            ".env",
            args.max_time_requests,
            "sglang",
            None,
            None,
            prompt_log_path=args.prompt_log,
            show_task_legend=False,
            out_dir=None,
            enable_heartbeat=False,
            auto_heartbeat_minutes=None,
            max_tokens=0,
        )
    finally:
        if process.stdin:
            process.stdin.close()
        code = process.wait(timeout=30)
    if code != 0:
        raise RuntimeError(f"PMBENCH_ADAPTER_EXIT:{code}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
