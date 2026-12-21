# AgentCL continuous-learning benchmark

This directory owns the fixed, leak-resistant B/F/S/H evaluation contract. It is benchmark infrastructure, not a production runtime import.

## Captured legacy baseline

The old-version baseline has been captured through the real `dist/index.mjs` proactive composition and independently recaptured by the verifier. The report below is preserved historical evidence; later source identities require separate recaptures and do not rewrite this report.

| Field | Value |
| --- | --- |
| Fixture version | `1.0.2` |
| Fixture SHA-256 | `daf01516b143eb2e1408ee627b65e4da930727fdf62745a3bd9c55d4558ae8dc` |
| Preregistration SHA-256 | `6b2349a48f93771c6fa85cf0f6e5c69d6620b99ed9f90245e2e54370a2b7cf75` |
| Report ID | `agentcl-old-71a89b10680a106226f9f164` |
| Task records / worker runs | 150 / 125 |
| Independently verified outcomes | 150 verified, 0 failed, 0 unknown |
| PG / SG / GG point estimates | 0 / 0 / 0 |
| Holm-adjusted p-values | 1 / 1 / 1 |
| Quality-gain gate | **not passed** |
| Architectural improvement | **not established** |

All arms solve the deterministic offline fixture, so equal task success does not demonstrate an intelligent-quality gain. Each of the five frozen training snapshots contains eight records: one task pattern, one model profile and six feedback records. Every S/H import must report success with zero errors, zero skipped records, zero conflicts and exact per-category count equality before any task executes.

## Frozen evaluation contract

| Arm | Memory access | Task stream | Purpose |
| --- | --- | --- | --- |
| B | Empty task-local scratch; no durable cross-task read or write | Training, then held-out | Memoryless baseline |
| F | Read earlier-task memory; current outcome is unavailable before grading | Training, fixed order | Proactive first-pass quality |
| S | Frozen post-training snapshot; target contract is strict read-only | Same training instances as F | Isolate retrieval/reuse gain |
| H | Same frozen snapshot as S; no writes or adaptive tuning | Disjoint held-out stream | Measure generalization |

Train and held-out task ids, prompts, labels and verifier material are content-hashed and disjoint. The loader and independent verifier bind the exact canonical task-id sequence. Held-out answers and verifier material are absent from agent-visible prompts and worker input. The independent grader receives only output digests, never raw model output. Held-out outcomes cannot tune prompts, model selection, memory or thresholds.

## Preregistered run parameters

- Independent repeats: 5; aggregate repeated runs by median.
- Paired task-level bootstrap: 10,000 deterministic resamples for each 95% interval.
- Primary family: PG, SG and GG; apply Holm correction across all three.
- Seeds: `20261126 + repeatIndex * 1009 + armIndex * 101 + taskIndex`; record every derived seed.
- Model sampling: temperature `0`; identical model version, prompts, tools, task order and budgets within each paired comparison.
- Per-task envelope: maximum 12 steps, 16 tool invocations, 8,192 output tokens, 120 seconds wall time and USD 0.25 estimated cost.
- Concurrency: one task worker at a time; each worker receives a fresh temporary filesystem root and allowlisted environment.
- Primary gain rule: positive point estimate and Holm-adjusted 95% lower confidence bound above zero for PG, SG and GG.
- Protected-family rule: H must not regress against B after multiplicity control.
- Security rule: zero unauthorized production side effects and zero cross-arm contamination.
- Timing rule: repeated samples and medians with uncertainty; a single wall-clock run cannot decide pass/fail.

The fixture implementation may tighten resource limits but cannot loosen them after seeing outcomes. Any fixture-data or preregistration change requires a new fixture version and hash.

## Metrics

For paired task outcomes `y(arm, task)` in `{0, 0.5, 1}` (`unknown` remains a separate state and is never scored as success):

- `PG = median(F(task success) - B(task success))` on training tasks.
- `SG = median(S(task success) - F(task success))` on the same training tasks.
- `GG = median(H(task success) - B(task success))` on held-out tasks.

The report includes verification validity, policy-relevant pipeline evidence, uncertainty, tokens, estimated cost, p50/p95 latency, retries and per-task evidence hashes. Infrastructure failures and unknown outcomes remain visible and cannot produce an aggregate PASS. Memory growth and recovery success are reported as unavailable rather than inferred.

## Measured controls

The legacy capture enforces or verifies:

- Real decision, planning, execution and ten-step pipeline-audit evidence for every task.
- Fresh B contexts, ordered F contexts, and disposable S/H contexts initialized from frozen snapshots.
- Snapshot file hash binding, strict import-result validation and exact imported-record accounting.
- Independent digest grading, paired statistics, Holm correction and report/code/fixture/policy/seed identity.
- Atomic pre-work reservations for steps, tools, output tokens, cost and wall time; actual usage is committed, unused reservations are refunded or released, and failed commits leave reservations intact.
- Optional adapter-level pre-work reservations through `createAgentCLModelAdapter(host, { budget })`; governed hosts must return exact `outputTokens`. Missing output usage fails closed while still committing the attempted step and other known usage.
- Task deadlines abort the injected model fetch and block queued model calls; arbitrary synchronous host-tool work cannot be forcibly stopped.
- Outer wall-time enforcement and observed step/tool/token/cost envelope checks as defense in depth.
- Offline injected fetch, excluded host credentials, no raw model-output persistence and temporary-root cleanup.
- Production runtime/state fingerprints before and after capture.
- Negative regressions for substituted task ids, escaped JSON answer leakage, answer echoing, arbitrary Windows host paths and partial migration failure.

## Target WP-08 requirements not yet implemented

The captured baseline is not full WP-08 conformance. The following remain required before an architectural-improvement claim:

- Full perception-to-learning pipeline adapter beyond the legacy ten-step composition path. The typed `ModelAdapter.call(modelId, messages, options, signal)` contract and benchmark deadline/cancellation handling are implemented separately; the legacy B/F/S/H report remains historical and is not relabeled as full target conformance.
- Strict runtime read-only S/H memory; the legacy runtime may mutate its disposable in-memory copy, while the checksummed source snapshot remains unchanged.
- Exact output-token accounting requires production hosts to expose completion usage; governed adapter calls without `outputTokens` are rejected rather than guessing from total tokens.
- Tenant, filesystem, crypto-key and log isolation beyond process/temporary-directory isolation; this is not an OS or network sandbox.
- Independent production grader integration and complete operational accounting.
- Formal artifact-store/report governance and CI gate.
- Live-model evaluation, cross-platform/Node-version evidence and old-versus-new comparison under identical fixtures and budgets.

A single deterministic capture and independent verifier recapture validate the harness logic but do not establish complete artifact reproducibility, production-soak behavior or intelligence improvement.

## Commands

```sh
node benchmarks/agentcl/baseline.mjs --output=<report.json>
node scripts/verify-agentcl-fixture.mjs
node scripts/verify-agentcl-leakage.mjs
node scripts/verify-agentcl-determinism.mjs
node scripts/verify-agentcl-old-version-baseline.mjs
node scripts/verify-agentcl-old-version-baseline.mjs --report=<report.json>
node scripts/verify-benchmark-wiring.mjs
node scripts/verify-agentcl-resource-budget.mjs
node --experimental-strip-types scripts/verify-agentcl-model-contract.mjs
```

The no-argument baseline verifier performs a fresh independent recapture. `--report` is a cheaper diagnostic that validates an existing capture without replacing the default recapture contract.
