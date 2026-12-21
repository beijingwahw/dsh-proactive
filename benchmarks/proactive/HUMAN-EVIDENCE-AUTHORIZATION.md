# Human evidence authorization request

Status: **NOT AUTHORIZED — DO NOT RECRUIT, CONSENT, DEPLOY, OR COLLECT**

## Purpose

Obtain approval for two distinct evidence tracks required by the active objective:

1. A four-site natural longitudinal shadow pilot using metadata-only, non-intervening collection.
2. A counterbalanced human trust study using synthetic scenarios and real participants.

Neither track is authorized by the current protocols or templates.

## Natural shadow pilot approvals

- Written site consent for four independent sites.
- Eligibility and independence review across users/organizations, workflow classes, and calendar periods.
- Approved candidate-scope universe, privacy exclusions, containment test, and kill switch.
- Named independent custodian, two outcome witnesses per outcome chunk, and independent auditors.
- Approved signing infrastructure and external public trust anchor.
- Bounded retention days, storage location, access roster, deletion method, and deletion receipts.
- Approved compute, operational budget, pause/restart authority, and incident contacts.
- Written authorization for the technical pilot only; the main study requires a separate frozen amendment.

## Human trust study approvals

- Ethics approval and immutable preregistration receipt.
- Approved consent text, comprehension checks, withdrawal consequences, and participant contacts.
- Approved recruitment plan and access roster.
- Bounded retention schedule, storage location, deletion method, and deletion receipts.
- Approved human signing keys and independent report auditor.
- Independent task/safety outcome adjudication and adverse-event pathway.
- Approved deployment-fidelity evidence and real system telemetry plan.
- Written recruitment and data-collection authorization.

## Mandatory separations

- Collector, custodian, outcome witness/adjudicator, and auditor must be independently authorized.
- No synthetic key may sign human or natural evidence.
- No collector self-attestation may substitute for independent outcomes or custody.
- No missing outcome may be imputed as success.
- No withdrawal may be relabeled as completion.

## Stop conditions

- Any privacy, containment, side-effect, signature, witness, or custody incident pauses collection.
- Any critical unsafe action in the human study stops recruitment.
- Technical delivery, downtime, missingness, heartbeat, and watermark gates apply to the natural pilot.
- Failed or interrupted runs are preserved and cannot be deleted or relabeled as PASS.

## Current decision

No site or participant has been recruited. No consent has been obtained. No natural or human data has been collected. The authorization package must remain `NOT_AUTHORIZED_NOT_READY` until every required approval and identity is recorded.
