import { createHash } from 'node:crypto';
import type { OperationLedger } from './operation-ledger.js';
import {
  ProspectiveMemory,
  type Assessment,
  type EnactAllResult,
  type EnactResult,
  type Intention,
  type IntentionFilter,
  type IntentionProposal,
  type IntentionRevision,
  type Observation,
  type ObservationAssessment,
  type ObservationReference,
  type Proposal,
  type ProspectiveMemoryConfig,
  type ProspectiveMemoryStats,
  type IssuanceResult,
} from '../prospective-memory.js';

export interface ProspectiveRuntimeOptions {
  operationLedger?: OperationLedger;
  /** Host write-ahead persistence; throws to prevent starting unrecorded work. */
  persistExecutionState?: () => void;
  issueTool: (name: string, args: Record<string, unknown>, tenantId?: string) => Promise<unknown>;
  /** Trusted automatic issuer; absent means automatic execution is unavailable. */
  issueAutoTool?: (proposal: Proposal) => Promise<unknown>;
  hasTool: (name: string) => boolean;
}

export interface ProspectiveRuntimeConfig extends ProspectiveMemoryConfig {
  /** Automatically record Sentinel signals as read-only prospective observations. */
  autoObserve?: boolean;
  /** Maximum signals assessed automatically in one delivered batch. */
  maxAutoObservationsPerBatch?: number;
  /** Minimum signal-time interval between emitted candidates for one intention. */
  autoObserveCandidateCooldownMs?: number;
  /** Expire due pending intentions after automatic observation batches. */
  autoObserveExpire?: boolean;
  /** Maximum emitted candidates per automatic observation batch. */
  autoObserveMaxCandidatesPerBatch?: number;
  /** Maximum emitted candidates per tenant per automatic observation batch. */
  autoObserveMaxCandidatesPerTenant?: number;
  /** Enable automatic execution for explicitly auto-authorized intentions. Defaults to false. */
  autoEnact?: boolean;
  /** Tools permitted for automatic execution. Defaults to an empty allowlist. */
  autoEnactTools?: string[];
  /** Maximum intention issuance attempts per delivered batch. */
  autoEnactMaxPerBatch?: number;
  /** Budget for each narrow automatic execution context. */
  autoEnactBudget?: { tokens?: number; cost?: number; wallClockMs?: number };
}

export class ProspectiveMemoryRuntime {
  private readonly memory: ProspectiveMemory;

  constructor(config: ProspectiveRuntimeConfig = {}, private readonly options: ProspectiveRuntimeOptions) {
    this.memory = new ProspectiveMemory({ ...config, operationLedger: options.operationLedger ?? config.operationLedger, onExecutionStateChange: () => this.options.persistExecutionState?.() });
  }

  form(proposal: IntentionProposal): Intention {
    return this.memory.form(proposal);
  }

  assess(observation: Observation, tenantId?: string): Assessment[] {
    return this.memory.assess(observation, tenantId);
  }

  observe(observation: Observation, tenantId?: string): ObservationAssessment[] {
    return this.memory.observe(observation, tenantId);
  }

  async enact(observation: Observation, tenantId?: string): Promise<EnactResult> {
    return this.memory.enact(observation, (proposal) => this.issue(proposal), tenantId);
  }

  async enactAll(observation: Observation, tenantId?: string): Promise<EnactAllResult> {
    return this.memory.enactAll(observation, (proposal) => this.issue(proposal), tenantId);
  }

  /** Issue every matching auto-authorized intention through the trusted auto issuer. */
  async enactAutoAll(observation: Observation, tenantId?: string): Promise<EnactAllResult> {
    return this.memory.enactAll(observation, (proposal) => this.issueAuto(proposal), tenantId);
  }

  async enactAutoSelected(observation: Observation, intentionIds: readonly string[], tenantId?: string): Promise<EnactAllResult> {
    return this.memory.enactSelected(observation, intentionIds, (proposal) => this.issueAuto(proposal), tenantId);
  }

  private async issue(proposal: Proposal): Promise<IssuanceResult> {
    const tool = proposal.action.kind;
    if (tool === 'prospective_memory' || !this.options.hasTool(tool)) {
      return { issued: false as const };
    }
    await this.options.issueTool(tool, { ...(proposal.action.parameters ?? {}) }, proposal.tenantId);
    return {
      issued: true as const,
      receiptId: createHash('sha256').update(`dsh.prospective.receipt.v1\0${proposal.token}`).digest('hex'),
    };
  }

  private async issueAuto(proposal: Proposal): Promise<IssuanceResult> {
    const tool = proposal.action.kind;
    if (proposal.action.automation !== 'auto' || tool === 'prospective_memory' || !this.options.hasTool(tool) || !this.options.issueAutoTool) {
      return { issued: false as const };
    }
    await this.options.issueAutoTool(proposal);
    return {
      issued: true as const,
      receiptId: createHash('sha256').update(`dsh.prospective.auto-receipt.v1\0${proposal.token}`).digest('hex'),
    };
  }

  revise(id: string, revision: IntentionRevision, support: Observation | ObservationReference): Intention {
    return this.memory.revise(id, revision, support);
  }

  cancel(id: string, support: Observation | ObservationReference): Intention {
    return this.memory.cancel(id, support);
  }

  satisfy(id: string, support: Observation | ObservationReference): Intention {
    return this.memory.satisfy(id, support);
  }

  expireSweep(support: Observation | ObservationReference, at?: number, tenantId?: string): Intention[] {
    return this.memory.expireSweep(support, at, tenantId);
  }

  list(filter?: IntentionFilter): Intention[] {
    return this.memory.list(filter);
  }

  get(id: string): Intention | undefined {
    return this.memory.get(id);
  }

  getStatus(id: string): Intention['status'] | undefined {
    return this.memory.getStatus(id);
  }

  find(filter?: IntentionFilter): Intention[] {
    return this.memory.find(filter);
  }

  stats(): ProspectiveMemoryStats {
    return this.memory.stats();
  }

  executionRecords() { return this.memory.executionRecords(); }

  serialize(): string {
    return this.memory.serialize();
  }

  export(): string {
    return this.memory.export();
  }

  deserialize(serialized: string): void {
    this.memory.deserialize(serialized);
  }
}
