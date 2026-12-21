# Omni-Life strict reproduction authorization request

Status: **NOT AUTHORIZED — DO NOT DOWNLOAD DATA, CALL MODELS, OR EXECUTE INFERENCE**

## Purpose

Reproduce the pinned Omni-Life benchmark strictly, then run a matched comparison against the local proactive system using identical inputs, timing, tools, prompts, decoding, judge settings, and scoring rules.

The immutable package is [reproduction-package.json](reproduction-package.json). It is intentionally incomplete until the approvals and pins below are supplied.

## Required approvals

1. **Rights and acquisition**
   - Verify the full source archive, dataset card, dataset/media/results licenses, and third-party attribution.
   - Approve acquisition and storage of the pinned dataset revision `5f776e25cb1f1eb51b42bc2ddf82eab795544755`.
   - Approve media ZIP download, retention, access, and deletion.

2. **Environment**
   - Provide a supported Python 3.10–3.12 environment.
   - Freeze the exact Python patch version, OS/architecture, dependency lock, and hash.
   - Confirm the official standard-library scorer runs offline after acquisition.

3. **Official reproduction**
   - Run `validate-data` on the pinned dataset and media archive.
   - Run `python3 -m evaluation reproduce --dataset ./omni-life-data --results ./results --check`.
   - Require the exact official success output and hash-bound regenerated tables.

4. **Model baseline**
   - Provide the exact author-baseline model ID/revision, backend, endpoint, and credential environment variable.
   - Freeze prompts, decoding, seed policy, judge, retries, timeouts, and latency measurement.
   - Provide the separately supplied `OMNI_LIFE_HANDOFF` prepared-input cache and its hash.
   - Approve compute and maximum spend.

5. **Matched project comparison**
   - Approve the local adapter and identical evaluation conditions.
   - Require independent scoring review and a preregistered paired comparison plan.
   - Preserve raw captures, adjudications, timestamps, parse failures, latency, and per-record scores.

## Stop conditions

- Any license, attribution, dataset-hash, scorer-hash, or provenance mismatch.
- Any fallback, scripted output, cached output, or missing model request.
- Any pending or missing outcome silently converted to success or silence.
- Any unapproved endpoint, model alias, dependency, prompt, decoder, judge, or data revision.
- Any budget, latency, safety, or custody breach.

## Current decision

No dataset/media acquisition, model request, inference run, or matched comparison is authorized. The package remains `NOT_AUTHORIZED_NOT_READY`.
