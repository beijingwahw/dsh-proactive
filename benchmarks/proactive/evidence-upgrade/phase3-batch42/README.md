# Batch42 — finite candidate compilation and bounded release routing

This delivery adds executable version routing, source provenance and recovery.
It does not establish a new learning advantage or a production acceptance gate.
See [the contract](../../../../docs/file-finite-release-contract.md).

- `before.json`: three complete execution tests fail against the old API.
- `after-source-final.json`, `after-built-node22.json`: 16 checks each.
- `fixtures-source/`, `fixtures-built/`: six controller fixtures per runtime,
  ten actual domains and 34 records each; two domains contain unresolved or
  incomplete query outcomes and receive no goal reward.
- `independent-score-source-final.json`, `independent-score-built-final.json`:
  independent byte / likelihood / goal / original-prediction scoring; equal values.
- `score-audit-node22.json`, `score-audit-node24.json`: ten semantic forgery
  rejections and registry validation; 304 verifiers, new entry uses tsx.
- `recovery-node22.json`, `recovery-node24.json`: 137 domain states / 4,398
  records and 12 release journals; full-value equality, unchanged original bytes,
  no fresh entropy. Original 1,263 exports retained, four added.
- `related-summary.json`: 85 related checks pass. Entire registry not run.
- `batch38-score-current.json`: rescored original negative native experiment.
- `validation-summary.json`, `progress.json`: scope, hashes and remaining work.

Rerun from the repository root with fresh output paths:

```powershell
node --import tsx scripts/verify-file-finite-release.mjs --report <new-report> --archive <new-fixtures>
node --import tsx scripts/verify-file-finite-release.mjs --dist --report <new-report> --archive <new-fixtures>
node scripts/score-file-finite-release.mjs <fixtures> <new-score>
```

The fixture clock and action tape are synthetic. The PolicyEvolver integration
uses independently scored actual file goals and a labelled test tariff metric;
it is not a full-process economic acceptance certificate. Registration is fixed
at controller construction; compiling the next generation from a deployed bound
run and durably extending the program registry remain pending.

Earlier `after-initial`, `after-expanded`, `after-recovery` and non-final scores
are retained development observations. The first identity test used expired
task windows and was corrected to reuse identities under valid future windows.
An initial score-audit mutation rounded an already-near-0.1 forecast to 0.1;
it was replaced with a substantive 0.333 forgery. Neither is a hidden runtime
success or a performance trial.

Rollback backup: `.verifier-tmp/evidence-upgrade-batch51/`. Preserve the current
runtime for reconciliation of new bound states; never remove binding fields or
reuse operation identities to make an older runtime accept them.
