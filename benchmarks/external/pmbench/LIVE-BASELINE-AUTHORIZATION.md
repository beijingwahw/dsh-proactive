# PM-Bench strict live-model baseline authorization request

Status: **NOT AUTHORIZED — DO NOT EXECUTE**

## Purpose

Run the pinned official PM-Bench runtime at commit `e1093c470c8981daf522d4ef047a7c3a71e077d7` with a real model, without oracle or scripted fallback, and retain raw prompts, responses, logs, metadata, and wall-clock/request latency evidence.

The immutable package is [live-baseline-run-package.json](live-baseline-run-package.json). It is intentionally incomplete until the approvals and pins below are supplied.

## Required approvals

1. **Endpoint**
   - Provide an operator-approved OpenAI-compatible HTTPS base URL.
   - Confirm outbound network access from the isolated runner.
   - Confirm logging and retention rules for data sent to that endpoint.

2. **Model identity**
   - Provide the exact model ID and immutable revision or provider snapshot.
   - Confirm backend `openai`, temperature `0`, `topP=1`, `max_tokens=256`, and `max_time_requests=5`.
   - Provide a deterministic seed only if the endpoint supports it without changing official semantics.

3. **Credential handling**
   - Supply the credential only through environment variable `PMBENCH_LIVE_API_KEY` in the approved runtime environment.
   - Do not place the value in the package, command line, logs, metadata, shell history, or repository.

4. **Smoke phase**
   - Approve at most **20 model requests**, **5 minutes wall clock**, and **USD 2** maximum spend.
   - Approve one pinned official scenario after its path and SHA-256 are recorded.
   - Stop on any invalid model response, fallback marker, hash mismatch, empty log, request-budget breach, or wall-clock-budget breach.

5. **Full phase**
   - Review smoke artifacts and latency before approving the full pinned scenario inventory.
   - Proposed ceiling: **1,000 model requests**, **15 minutes wall clock**; spend ceiling remains unset and must be explicitly approved.
   - No full-phase request may start without a separate written approval reference.

## Required pins before execution

- Official Git tree ID and source archive SHA-256.
- Official scenario inventory count, ordered paths, and inventory SHA-256.
- Exact model ID/revision, endpoint, and approval reference.
- Runner, runner test, and adapter hashes must still match the package.

## Evidence retention

Each phase must create a new output directory and retain:

- `raw/run.log`
- `raw/prompt.log`
- `raw/metadata.json`
- `raw/stdout.log`
- `raw/stderr.log`
- Per-request latencies and total wall-clock latency in metadata.
- SHA-256 hashes for every raw artifact.

Existing outputs are never overwritten. No result is a baseline score until the official scorer has been run on the retained raw outputs and independently checked.

## Current decision

No endpoint, credential, model revision, scenario inventory, compute allocation, or spend budget has been authorized. The package verifier must continue to report `NOT_READY` until every required field and approval is present.
