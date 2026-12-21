# Batch37 — bounded diagnostic acquisition

Opt-in `file-finite-policy.v4` keeps the original rejected forecast family and permits positive model-conditional local inspections only within a frozen diagnostic sub-budget and the original overall budgets. The attempt allowance is derived from the shared operation ledger, independently of learning rollback. This does not certify calibration, model membership or policy advantage, and does not promote a new policy.

Start with `validation-summary.json`. `before.json` records the original v3 counterexample. `fixtures-v2/` contains the actual file states; `independent-score.json` recomputes original forecasts, decisions, query/action propensities, raw-file goals, candidate-model updates, diagnostic accounting and fixed costs without importing production models or monitors.

The intentionally difficult inverse-mechanism case uses a prior of 1e-10 on the correct candidate. Over 18 pairs, v4 full learning gets 6 verified goals and 15 queries; v4 frozen gets 2 goals and 15 queries; v3 gets 5 goals and 9 queries. Each v4 condition uses 6 diagnostic queries. Fixed-tariff differences are +42 versus frozen and +8.1 versus v3. Native full-process advantage is unknown, not those numbers.

Run with new output paths:

```powershell
node --import tsx scripts/verify-file-finite-diagnostic.mjs --report <new-report.json> --archive <new-fixtures-directory>
node scripts/score-file-finite-diagnostic.mjs <fixtures-directory> <new-score.json>
node scripts/replay-file-finite-diagnostic.mjs <fixtures-directory> <new-recovery-report.json>
```

The main reports contain 9 cases; the separately added horizon and no-attempt reports add 2, for 11 per runtime. Earlier failed reports are retained and explained in the validation summary. Source backups are in `.verifier-tmp/evidence-upgrade-batch46/`. Preserve v4 state and evidence when rolling back; do not relabel a v4 checkpoint as v3.
