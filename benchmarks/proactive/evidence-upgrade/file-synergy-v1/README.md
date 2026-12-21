# Delayed complementary evidence study

This archive is the fixed 320-row replay after the availability-aware pricing fix.

- Generator: `protocol.mjs`
- Rows: 320, five conditions × eight repetitions × eight streams
- Task hash: `71525a62435417cb87dbf86eaccad997385e87435833ae54b3edb845e049e582`
- Runtime verifier: `scripts/verify-file-synergy.mjs`
- Independent scorer: `scripts/review-file-synergy.mjs`
- Traces: `traces.json.gz`
- Summary: `summary.json`

The full policy is evaluated against one-group learning, disabled reads, frozen learning, reset, shuffled feedback, static behavior, the prior partition policy, and masked-content cost diagnostics. Reversal and null conditions are retained as negative transfer controls. This archive does not authorize automatic policy promotion.
