# Safe automatic prospective execution design

Status: **IMPLEMENTED — DEFAULT OFF; NOT AUTHORIZED FOR NATURAL DEPLOYMENT**

## Objective

Add an opt-in path from automatically observed prospective candidates to authorized tool execution without weakening the existing manual enactment boundary.

## Non-negotiable invariants

1. Automatic execution is disabled by default.
2. An intention is eligible only when its action explicitly declares `automation: "auto"`; absent or `"manual"` never auto-executes.
3. The tool must appear in an explicit runtime allowlist; an empty allowlist permits nothing.
4. Every automatic issuance uses a newly issued, short-lived, narrow execution context with only `tool:invoke:<tool>` for the matching tenant or system scope.
5. The safety governor must allow `autonomous-execute` immediately before issuance; outcomes are recorded for circuit and budget accounting.
6. Candidate admission, cooldown, inactive-signal suppression, per-batch limits, and per-tenant limits remain authoritative. Automatic execution may issue only emitted candidate IDs, never all matching intentions.
7. Existing manual `enact` and `enact-all` semantics and authorization requirements remain unchanged.
8. Kill switch, disabled tenant, expired/revoked context, missing capability, budget exhaustion, issuer failure, and unknown tool all fail closed.
9. No automatic execution may recursively call `prospective_memory`.
10. Every automatic attempt is auditable with intention ID, tool, tenant scope, candidate signal, decision, receipt, and denial reason.

## Proposed data model

Add `automation?: "manual" | "auto"` to `ActionMetadata`.

- Default: `manual`.
- Validation: enum only; persisted and restored through the existing action parser.
- Revision: replacing an action may change automation only through the normal authorized revision path.
- Backward compatibility: existing intentions without the field remain manual.

## Proposed runtime API

- `ProspectiveMemory.enactSelected(observation, intentionIds, issuer, tenantId?)`
  - Assesses once, filters act proposals to the supplied ID set, applies existing fair ordering and per-observation bound, issues each at most once, and releases all unused reservations.
- `ProspectiveMemoryRuntime.enactAutoSelected(observation, intentionIds, tenantId?)`
  - Uses a dedicated auto-issuer callback; never falls back to the manual issuer.
- `ProspectiveRuntimeOptions.issueAutoTool(proposal)`
  - Implemented only by the trusted plugin composition layer.

## Candidate bridge output

The read-only observation bridge remains read-only. Its result gains uncapped emitted ID/signal arrays parallel to the capped candidate-detail list, allowing the auto-execution layer to issue exactly the admitted candidates.

## Composition-layer flow

1. Observe the Sentinel batch and apply all existing suppression/admission rules.
2. If global auto-enact is disabled, stop after candidate telemetry.
3. Group emitted candidates by signal.
4. For each group, call `enactAutoSelected` with the original signal-derived observation and emitted intention IDs.
5. Before each tool call, the auto-issuer checks:
   - `proposal.action.automation === "auto"`;
   - tool allowlist;
   - governor gate;
   - tenant/system scope consistency.
6. Issue a narrow internal context, invoke the tool, revoke the context, and record the governor outcome.
7. Persist prospective state and emit an automatic-execution audit event.

## Configuration proposal

Under `autonomy.prospectiveMemory`:

- `autoEnact`: boolean, default `false`.
- `autoEnactTools`: string array, default `[]`.
- `autoEnactMaxPerBatch`: positive integer, default `4`; caps intention issuance attempts, including multiple intentions triggered by one signal.
- `autoEnactBudget`: tokens, cost, and wall-clock limits for each internal context.

## Threat model and controls

- **Candidate storm:** existing per-batch/per-tenant admission caps plus a separate auto-enact per-batch cap.
- **Cross-tenant execution:** context scope and tenant ID must match the proposal; disabled tenants are rejected by the context manager.
- **Privilege escalation:** allowlist plus one-capability context; no `prospective:issue` or broad service mutation capability is granted.
- **Recursive issuance:** `prospective_memory` is always rejected by the auto-issuer.
- **Runaway cost:** governor budget, per-context budget, expiry, and auto-enact batch cap.
- **Stale authorization:** context is issued immediately before the call and revoked in `finally`.
- **Silent failure:** issuer failures return structured not-issued results and are emitted in audit telemetry.

## Required tests before enablement

- Default-off behavior is bit-for-bit unchanged.
- Manual intentions never auto-execute.
- Non-allowlisted tools never auto-execute.
- Only emitted candidate IDs execute; budget-suppressed candidates do not.
- Tenant mismatch and disabled tenant fail closed.
- Kill switch and circuit breaker deny issuance.
- Budget expiry and context revocation deny issuance.
- Recursive prospective issuance is rejected.
- Issuer failure releases reservations and preserves retry semantics.
- Automatic and manual paths cannot share authorization capabilities.
- Full plugin test proves the real gateway, governor, context manager, and tool registry path.

## Current decision

The automatic path is implemented but disabled by default. It is available only for explicitly configured, allowlisted, auto-authorized intentions and remains unauthorized for natural deployment or human data collection. Manual trusted enactment remains available unchanged.
