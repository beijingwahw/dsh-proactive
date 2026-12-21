# Batch38 — registered full-cost diagnostic learning trial

**Completed: 48/48 native runs, all process lifetimes observed and all budgets met. No reruns. The trial does not support promoting v4.** Start with `validation-summary.json`, `native-score-node24.json`, and `descriptive-analysis.json`. Node 22 independently reproduces the complete score. Both runtimes exactly recover all 48 states / 1,728 task records. All 241 registered source files remain unchanged.

Across the six equally weighted declared synthetic tapes, v4 full learning has mean net differences of +6.90 versus frozen, +4.32 versus reset, +3.56 versus shuffled, **−25.20 versus static**, −25.04 versus no-query, **−0.60 versus v3**, and −3.98 versus v2. These are observed paired sample means in work-credit, not population effects. Against static, five of six net differences are negative.

| Regime (two tapes each) | v4 minus frozen | v4 minus static | v4 minus v3 |
| --- | ---: | ---: | ---: |
| Stationary inverse mechanism | +26.18 | −21.14 | −3.82 |
| Shift after training | +0.06 | −53.35 | −1.50 |
| Recovery after eleven pairs | −5.53 | −1.12 | +3.51 |

In both shifted tapes, full/frozen/reset/shuffled/v3/v2 have identical realized actions, queries and goal outcomes. Their net differences come entirely from measured process cost, so this does not demonstrate a learning benefit. In the stationary tapes, full learning beats frozen but remains worse than static. The earlier deterministic batch37 improvement is therefore not a general native-budget improvement.

`learning-diagnostics.json` records the original receipt trajectories. In the stationary cases, the model eventually assigns >.996 weight to the inverse candidate, but the diagnostic allowance ends shortly afterward and the policy returns to its fixed fallback. In both shifted cases, no forecast rejection occurs within the registered 18-pair horizon and the inverse candidate's final weight is only about .000053. These observations locate weaknesses in the existing model/gate coupling; they do not prove a replacement algorithm will work.

Next work must separate diagnostic acquisition from authorization to follow a rejected business policy, freeze an explicit candidate-repair/temporal-model rule, and validate it on a newly registered time-held-out suite with static and no-query controls. Merely increasing the diagnostic allowance or picking a favorable tape would not establish improvement. Existing rejected claims and original task evidence remain immutable; no production policy has been promoted.

The experiment is registered in `experiment-v1/registered-plan.json` before any worker dispatch. Use `experiment-v1/driver-completion.json` and the process lifetime reports to establish terminal state; absence of final scoring is not evidence that a worker stopped. Do not restart an existing run on an observation timeout.

The protocol contains 48 runs: 3 declared synthetic regimes × 2 independent random tapes × 8 controls. Each tape supplies the same hidden environment outcomes and original action/feedback draws to its controls. Run order is randomly permuted once. Task, context and run identities are opaque; the host retains regime labels outside policy inputs. Training uses 4 pairs and evaluation uses 14 fresh later pairs in the same context. This tests history-dependent relation learning, not unseen-context or natural-project transfer.

Controls are v4 full, frozen, reset, shuffled, static, no-query, v3 full and v2 full. The two changing regimes intentionally violate the stationary candidate-world assumption. The tiny inverse prior of 1e-10 deliberately stresses concentrated wrong beliefs; it is not an estimated natural frequency. Two random tapes per regime do not support a population confidence interval or a universal superiority claim.

Every condition has the same outer budget: 18 queries, 59.4 fixed work-credit, 45,000 ms CPU, 85,000 ms elapsed, and 102.1 work-credit total cap. The diagnostic 6-query / 2.4-credit limit is a sub-budget. Full OS job lifetime costs replace the fixed reasoning/wait proxies exactly once; action, query, verification and goal-failure tariffs remain. Waiting, module loading, planning, journals and persistence inside the process tree are charged. Supervisor/scorer costs are excluded uniformly. The local finite controller uses zero LLM tokens.

During execution the agent ran small read-only audit checks in the same host environment. Those audit processes are not part of the worker job tree. Random run order reduces systematic ordering bias but does not turn shared-host scheduling into a controlled dedicated-machine experiment. All wall costs and budget failures remain observable; no run is dropped for looking unfavorable.

Evidence:

- `protocol-v1.json`: fixed design and declared limitations.
- `preflight-node22.json`, `preflight-node24.json`: five protocol/cost counterexample groups per runtime.
- `experiment-v1/source-snapshot/`: registered copies of runtime, worker, scorer and helper code.
- `experiment-v1/process-lifetimes/`: original requests, OS measurements and completion records.
- Per-run `before.jsonl`, `actions.jsonl`, `results.jsonl`, `state.json`, `artifacts/`: original predictions, action law, raw evidence and recovery state.
- `partial-score-18.json`: an incomplete audit snapshot, intentionally no aggregate advantage.
- `partial-score-37.json`: another incomplete audit snapshot, also without an aggregate advantage.
- `scorer-tamper-checks.json`: eight independent evidence-corruption/missing-lifetime checks on a completed native run; real files remain unchanged.
- `native-score-node22.json`, `native-score-node24.json`: identical complete independent full-cost scores.
- `recovery-node22.json`, `recovery-node24.json`: 48 snapshots / 1,728 records each, including actual model, calibration, cost profiles, trimmed learning-log state, original event identities, operation facts and audit anchors.
- `descriptive-analysis.json`: the exact decomposition of paired net differences into goals, query fees and measured process cost, with behavior-identical cases marked.
- `learning-diagnostics.json`: original per-decision forecast and model weight traces for v4 full; descriptive analysis, not causal mediation.

Final scoring must use the registered source and all 48 runs. Any incomplete or over-budget condition blocks matched aggregate claims. Deterministic acquisition lacks general trajectory support; retained contexts, probabilities, weights and ESS cannot manufacture identifiable policy advantage. Promotion remains disabled. Results from batch37 deterministic fixtures must not be substituted for this trial.

New research scripts can be withdrawn without changing production policy behavior. Existing-file backups are in `.verifier-tmp/evidence-upgrade-batch47/`. Preserve the registered plan, spent costs, failed cases and native measurements when rolling back. Do not edit a registered source during the trial.
