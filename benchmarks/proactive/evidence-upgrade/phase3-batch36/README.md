# Batch36 — research alternatives and counterexamples

This batch answers whether newer primary research supports a better design than the current global forecast-rejection acquisition gate. It does not deploy a new policy or claim a native-budget performance improvement.

- Review and proposed integration: [research report](../../../../docs/proactive-alternatives-review-2026-12.md).
- Inputs: `study-v2-node24.json`, `study-v2-node22.json`.
- Independent scores: `score-v2-node24.json`, `score-v2-node22.json`.
- Validation: `validation-summary.json` (14 semantic groups per runtime; complete value equality; 6 rejected input corruptions; existing output preserved).
- Producer: `scripts/run-acquisition-alternatives-study.mjs`; scorer: `scripts/score-acquisition-alternatives-study.mjs` (repository-relative).
- Cross-runtime/fault check: `.verifier-tmp/check-acquisition-alternatives-batch36.mjs` (repository-relative).

The six intentionally constructed finite-world examples test irrelevant uncertainty, imperfect information, complementary parameters, multi-observation value, useful information under optimistic forecasts, and illicit model-specific policy selection. A real `FileFinitePolicy.query` call tests the consultation boundary only. It does not execute a file task or establish an empirical policy advantage.

The useful-query example is +1.49 work-credit under its declared world, exact 48-bit epsilon action law, acquisition tariff, and goal failure tariff. Process CPU/wall costs are absent, so total process net advantage remains null. Earlier development artifacts are retained; their simplified +1.4 example and initial unnamed check count are superseded, not additional independent trials.

The fixed start-time e-process mixture improves detection in the tested 256/500-success histories, which exceed the current 64-pair file-domain limit. Within the tested current-size histories it is equal or slower. The research does not justify replacing the existing detector now.

Recommended next step: a separate bounded diagnostic-acquisition path, frozen decision-value receipts, and time-held-out evaluation of the repaired model; retain original execution facts and rejected claims. No production sources, public ABI, state schema, or default behavior were modified. Removing the two research scripts and new documentation rolls back the code addition; retain evidence files.
