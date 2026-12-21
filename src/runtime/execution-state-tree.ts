import { createHash } from 'node:crypto';

/** Evidence kinds are deliberately narrower than a generic "success" flag. */
export type ExecutionEvidenceKind =
  | 'observation'
  | 'tool-completed'
  | 'effect-confirmed'
  | 'goal-verified'
  | 'manual-confirmation'
  | 'infrastructure-failure'
  | 'capability-failure'
  | 'outcome-unknown'
  | 'cancelled';

export type ExecutionBranchStatus = 'active' | 'verified' | 'failed' | 'unknown' | 'cancelled';
export type ExecutionNodeKind = 'root' | 'transition' | 'revision' | 'reconciliation';

export interface ExecutionCost {
  tokens?: number;
  money?: number;
  wallClockMs?: number;
  waitingMs?: number;
  reasoningMs?: number;
}

export interface ExecutionGoalEvidence {
  metric: string;
  value: number;
  unit: string;
  source: string;
  independentConfirmation: boolean;
  evidenceDigest: string;
}

export interface ExecutionStateNode {
  id: string;
  branchId: string;
  parentId: string | null;
  sequence: number;
  kind: ExecutionNodeKind;
  at: number;
  tenantId?: string;
  taskId: string;
  operationId?: string;
  attemptId?: string;
  decisionId?: string;
  contextDigest: string;
  evidenceKind: ExecutionEvidenceKind;
  status: ExecutionBranchStatus;
  summary?: string;
  cost?: ExecutionCost;
  goal?: ExecutionGoalEvidence;
  previousHash: string;
  hash: string;
}

export interface ExecutionStateBranch {
  id: string;
  taskId: string;
  rootId: string;
  parentBranchId?: string;
  createdFromNodeId: string;
  status: ExecutionBranchStatus;
  currentNodeId: string;
  createdAt: number;
}

export interface ExecutionStateTreeSnapshot {
  version: 1;
  sequence: number;
  chainHead: string;
  branches: ExecutionStateBranch[];
  nodes: ExecutionStateNode[];
}

export interface CreateExecutionStateTreeInput {
  taskId: string;
  tenantId?: string;
  contextDigest: string;
  at: number;
  summary?: string;
}

export interface AppendExecutionStateInput {
  parentId?: string;
  operationId?: string;
  attemptId?: string;
  decisionId?: string;
  contextDigest: string;
  evidenceKind: ExecutionEvidenceKind;
  at: number;
  summary?: string;
  cost?: ExecutionCost;
  goal?: ExecutionGoalEvidence;
}

export interface ReviseExecutionStateInput extends AppendExecutionStateInput {
  reason: string;
}

const DIGEST = /^[0-9a-f]{64}$/;
const HASH = '0'.repeat(64);
const EVIDENCE: readonly ExecutionEvidenceKind[] = [
  'observation', 'tool-completed', 'effect-confirmed', 'goal-verified',
  'manual-confirmation', 'infrastructure-failure', 'capability-failure',
  'outcome-unknown', 'cancelled',
];
const TERMINAL: readonly ExecutionBranchStatus[] = ['verified', 'failed', 'cancelled'];
const failureEvidence = new Set<ExecutionEvidenceKind>(['infrastructure-failure', 'capability-failure', 'cancelled']);
const evidenceRank = new Map<ExecutionEvidenceKind, number>([
  ['observation', 0],
  ['outcome-unknown', 1],
  ['tool-completed', 2],
  ['manual-confirmation', 2],
  ['effect-confirmed', 3],
  ['goal-verified', 4],
  ['infrastructure-failure', -1],
  ['capability-failure', -1],
  ['cancelled', -1],
]);

function text(value: unknown, label: string, max = 2048): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > max || value.includes('\0')) {
    throw new Error(`execution-state invalid ${label}`);
  }
  return value;
}

function digest(value: unknown, label: string): string {
  const result = text(value, label, 128);
  if (!DIGEST.test(result)) throw new Error(`execution-state ${label} must be sha256`);
  return result;
}

function time(value: unknown): number {
  if (!Number.isSafeInteger(value) || (value as number) < 0) throw new Error('execution-state invalid timestamp');
  return value as number;
}

function cost(value: ExecutionCost | undefined): ExecutionCost | undefined {
  if (value === undefined) return undefined;
  const copy = { ...value };
  for (const key of ['tokens', 'money', 'wallClockMs', 'waitingMs', 'reasoningMs'] as const) {
    const number = copy[key];
    if (number !== undefined && (typeof number !== 'number' || !Number.isFinite(number) || number < 0)) {
      throw new Error(`execution-state invalid cost ${key}`);
    }
  }
  return copy;
}

function goal(value: ExecutionGoalEvidence | undefined): ExecutionGoalEvidence | undefined {
  if (value === undefined) return undefined;
  const result = {
    metric: text(value.metric, 'goal metric', 256),
    value: value.value,
    unit: text(value.unit, 'goal unit', 128),
    source: text(value.source, 'goal source', 512),
    independentConfirmation: value.independentConfirmation,
    evidenceDigest: digest(value.evidenceDigest, 'goal evidenceDigest'),
  };
  if (typeof result.value !== 'number' || !Number.isFinite(result.value)) throw new Error('execution-state invalid goal value');
  if (typeof result.independentConfirmation !== 'boolean') throw new Error('execution-state invalid confirmation flag');
  return result;
}

function clone<T>(value: T): T { return structuredClone(value); }

function canonical(value: unknown): string {
  if (value === undefined) return 'undefined';
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('execution-state non-finite hash input');
    return Object.is(value, -0) ? '-0' : String(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (typeof value !== 'object') throw new Error('execution-state unsupported hash input');
  const object = value as Record<string, unknown>;
  return `{${Object.keys(object).sort().map((key) => `${JSON.stringify(key)}:${canonical(object[key])}`).join(',')}}`;
}

function hash(value: unknown): string { return createHash('sha256').update(canonical(value)).digest('hex'); }

function nodeStatus(kind: ExecutionEvidenceKind): ExecutionBranchStatus {
  if (kind === 'goal-verified') return 'verified';
  if (failureEvidence.has(kind)) return kind === 'cancelled' ? 'cancelled' : 'failed';
  if (kind === 'outcome-unknown') return 'unknown';
  return 'active';
}

/**
 * A replayable execution-state tree. A branch is a hypothesis about the task
 * state, while every operation and attempt stays attached to the exact node
 * where it occurred. Unknown results are preserved as unknown and can only be
 * resolved by a later reconciliation node. Revision creates a sibling branch
 * without rewriting the original chain.
 */
export class ExecutionStateTree {
  private sequence = 0;
  private chainHead = HASH;
  private readonly nodesById = new Map<string, ExecutionStateNode>();
  private readonly branchesById = new Map<string, ExecutionStateBranch>();
  private readonly attemptEvidence = new Map<string, { nodeId: string; kind: ExecutionEvidenceKind; digest: string }>();

  constructor(input: CreateExecutionStateTreeInput) {
    const taskId = text(input.taskId, 'taskId');
    const tenantId = input.tenantId === undefined ? undefined : text(input.tenantId, 'tenantId', 256);
    const contextDigest = digest(input.contextDigest, 'contextDigest');
    const at = time(input.at);
    const branchId = `branch.${hash([taskId, tenantId ?? null, contextDigest, at]).slice(0, 32)}`;
    const rootId = `node.${hash([branchId, 'root']).slice(0, 32)}`;
    const summary = input.summary === undefined ? undefined : text(input.summary, 'summary', 4096);
    const root = this.makeNode({ id: rootId, branchId, parentId: null, kind: 'root', taskId, tenantId, at, contextDigest,
      evidenceKind: 'observation', status: 'active', ...(summary === undefined ? {} : { summary }) });
    this.nodesById.set(root.id, root);
    this.branchesById.set(branchId, { id: branchId, taskId, rootId: root.id, createdFromNodeId: root.id,
      status: 'active', currentNodeId: root.id, createdAt: at });
  }

  root(): ExecutionStateNode {
    const root = [...this.nodesById.values()].find((node) => node.kind === 'root');
    if (!root) throw new Error('execution-state root is missing');
    return clone(root);
  }
  branches(): ExecutionStateBranch[] { return clone([...this.branchesById.values()]); }
  nodes(): ExecutionStateNode[] { return clone([...this.nodesById.values()]); }
  branch(branchId: string): ExecutionStateBranch | undefined {
    const branch = this.branchesById.get(text(branchId, 'branchId', 256));
    return branch && clone(branch);
  }
  node(nodeId: string): ExecutionStateNode | undefined {
    const node = this.nodesById.get(text(nodeId, 'nodeId', 256));
    return node && clone(node);
  }

  append(input: AppendExecutionStateInput): ExecutionStateNode {
    if (input.parentId === undefined) throw new Error('execution-state parentId is required');
    const parent = this.requireNode(input.parentId);
    const branch = this.requireBranch(parent.branchId);
    if (TERMINAL.includes(branch.status)) throw new Error('execution-state branch is terminal');
    if (branch.currentNodeId !== parent.id) throw new Error('execution-state parent is not branch head');
    if (parent.status === 'unknown') throw new Error('execution-state unknown branch requires reconciliation or revision');
    const node = this.appendNode(branch, parent, input, 'transition');
    branch.currentNodeId = node.id;
    branch.status = node.status;
    this.bindAttempt(node);
    return clone(node);
  }

  /** Resolve a pending remote result without changing the original unknown node. */
  reconcile(nodeId: string, input: Omit<AppendExecutionStateInput, 'parentId'>): ExecutionStateNode {
    const parent = this.requireNode(nodeId);
    if (parent.status !== 'unknown' || !parent.operationId || !parent.attemptId) throw new Error('execution-state node is not reconcilable');
    if (input.operationId !== parent.operationId || input.attemptId !== parent.attemptId) throw new Error('execution-state reconciliation identity mismatch');
    if (input.decisionId !== undefined && input.decisionId !== parent.decisionId) throw new Error('execution-state reconciliation decision mismatch');
    if (!['effect-confirmed', 'goal-verified', 'tool-completed', 'outcome-unknown', 'infrastructure-failure', 'capability-failure'].includes(input.evidenceKind)) {
      throw new Error('execution-state invalid reconciliation evidence');
    }
    const branch = this.requireBranch(parent.branchId);
    if (branch.currentNodeId !== parent.id) throw new Error('execution-state reconciliation node is not branch head');
    const node = this.appendNode(branch, parent, { ...input, decisionId: input.decisionId ?? parent.decisionId }, 'reconciliation');
    branch.currentNodeId = node.id;
    branch.status = node.status;
    this.bindAttempt(node);
    return clone(node);
  }

  /** Create a separate hypothesis while retaining the source branch unchanged. */
  revise(nodeId: string, input: ReviseExecutionStateInput): ExecutionStateNode {
    const parent = this.requireNode(nodeId);
    if (input.parentId !== undefined && input.parentId !== parent.id) throw new Error('execution-state revision parent mismatch');
    const source = this.requireBranch(parent.branchId);
    const reason = text(input.reason, 'revision reason', 2048);
    const branchId = `branch.${hash([source.id, parent.id, reason, this.sequence + 1]).slice(0, 32)}`;
    const branch: ExecutionStateBranch = { id: branchId, taskId: parent.taskId, rootId: parent.id,
      parentBranchId: source.id, createdFromNodeId: parent.id, status: 'active', currentNodeId: parent.id, createdAt: time(input.at) };
    const node = this.appendNode(branch, parent, { ...input, summary: `${reason}${input.summary ? `: ${input.summary}` : ''}` }, 'revision');
    this.branchesById.set(branch.id, branch);
    branch.currentNodeId = node.id;
    branch.status = node.status;
    this.bindAttempt(node);
    return clone(node);
  }

  /** Only a verified goal with an independent confirmation is learnable. */
  promotionEvidence(branchId: string): { branch: ExecutionStateBranch; node: ExecutionStateNode } | undefined {
    const branch = this.branchesById.get(text(branchId, 'branchId', 256));
    if (!branch || branch.status !== 'verified') return undefined;
    const node = this.nodesById.get(branch.currentNodeId);
    if (!node || node.evidenceKind !== 'goal-verified' || !node.goal?.independentConfirmation) return undefined;
    return { branch: clone(branch), node: clone(node) };
  }

  snapshot(): ExecutionStateTreeSnapshot {
    return { version: 1, sequence: this.sequence, chainHead: this.chainHead,
      branches: clone([...this.branchesById.values()]), nodes: clone([...this.nodesById.values()]) };
  }

  static restore(snapshot: ExecutionStateTreeSnapshot): ExecutionStateTree {
    if (!snapshot || snapshot.version !== 1 || !Array.isArray(snapshot.nodes) || !Array.isArray(snapshot.branches)) throw new Error('execution-state invalid snapshot');
    if (!Number.isSafeInteger(snapshot.sequence) || snapshot.sequence < 1 || !DIGEST.test(snapshot.chainHead)) throw new Error('execution-state invalid snapshot cursor');
    const roots = snapshot.nodes.filter((node) => node.kind === 'root');
    const root = roots[0];
    if (!root) throw new Error('execution-state snapshot has no root');
    if (roots.length !== 1 || root.sequence !== 1) throw new Error('execution-state snapshot root cardinality mismatch');
    const tree = new ExecutionStateTree({ taskId: root.taskId, tenantId: root.tenantId, contextDigest: root.contextDigest, at: root.at, summary: root.summary });
    tree.nodesById.clear(); tree.branchesById.clear(); tree.attemptEvidence.clear();
    for (const node of snapshot.nodes) {
      tree.validateNode(node);
      if (tree.nodesById.has(node.id)) throw new Error('execution-state duplicate node');
      tree.nodesById.set(node.id, clone(node));
    }
    for (const branch of snapshot.branches) {
      tree.validateBranch(branch);
      if (tree.branchesById.has(branch.id)) throw new Error('execution-state duplicate branch');
      if (!tree.nodesById.has(branch.currentNodeId) || !tree.nodesById.has(branch.rootId) || !tree.nodesById.has(branch.createdFromNodeId)) throw new Error('execution-state branch references missing node');
      tree.branchesById.set(branch.id, clone(branch));
    }
    if (tree.branchesById.size === 0) throw new Error('execution-state snapshot has no branch');
    const ordered = [...tree.nodesById.values()].sort((a, b) => a.sequence - b.sequence);
    let previous = HASH;
    for (let index = 0; index < ordered.length; index += 1) {
      const node = ordered[index]!;
      if (node.sequence !== index + 1 || node.previousHash !== previous || tree.hashNode(node) !== node.hash) throw new Error('execution-state chain mismatch');
      if (node.parentId !== null && !tree.nodesById.has(node.parentId)) throw new Error('execution-state parent is missing');
      const branch = tree.branchesById.get(node.branchId);
      if (!branch) throw new Error('execution-state node branch is missing');
      if (node.parentId !== null) {
        const parent = tree.nodesById.get(node.parentId)!;
        if (parent.taskId !== node.taskId) throw new Error('execution-state parent task mismatch');
        if (parent.tenantId !== node.tenantId) throw new Error('execution-state parent tenant mismatch');
        if (node.kind === 'revision') {
          if (branch.parentBranchId === undefined || parent.branchId !== branch.parentBranchId || branch.createdFromNodeId !== parent.id) throw new Error('execution-state revision origin mismatch');
        } else {
          if (parent.branchId !== node.branchId) throw new Error('execution-state parent branch mismatch');
          if (parent.status === 'unknown' && node.kind !== 'reconciliation') throw new Error('execution-state unknown transition mismatch');
          if (TERMINAL.includes(parent.status)) throw new Error('execution-state terminal transition mismatch');
        }
      }
      previous = node.hash;
      tree.bindAttempt(node);
    }
    for (const branch of tree.branchesById.values()) {
      const current = tree.nodesById.get(branch.currentNodeId)!;
      if (current.branchId !== branch.id || current.status !== branch.status) throw new Error('execution-state branch status mismatch');
      const rootNode = tree.nodesById.get(branch.rootId)!;
      const createdFrom = tree.nodesById.get(branch.createdFromNodeId)!;
      if (rootNode.taskId !== branch.taskId || createdFrom.taskId !== branch.taskId || current.taskId !== branch.taskId) throw new Error('execution-state branch task mismatch');
      if (branch.createdFromNodeId !== branch.rootId) throw new Error('execution-state branch origin mismatch');
      if (branch.parentBranchId === undefined) {
        if (rootNode.branchId !== branch.id || rootNode.kind !== 'root') throw new Error('execution-state root branch mismatch');
      } else {
        if (branch.parentBranchId === branch.id || !tree.branchesById.has(branch.parentBranchId)) throw new Error('execution-state parent branch missing');
        if (rootNode.branchId !== branch.parentBranchId) throw new Error('execution-state parent branch origin mismatch');
        if (tree.branchesById.get(branch.parentBranchId)!.taskId !== branch.taskId) throw new Error('execution-state parent branch task mismatch');
      }
      if (branch.createdAt < rootNode.at) throw new Error('execution-state branch time mismatch');
      const branchNodes = ordered.filter((node) => node.branchId === branch.id);
      const latest = branchNodes.at(-1);
      if (!latest || latest.id !== branch.currentNodeId || latest.at !== undefined && latest.at < branch.createdAt) throw new Error('execution-state branch head mismatch');
      if (branchNodes[0]!.at !== branch.createdAt) throw new Error('execution-state branch creation mismatch');
    }
    if (ordered[0]!.sequence !== 1 || snapshot.sequence !== ordered.length || previous !== snapshot.chainHead) throw new Error('execution-state cursor mismatch');
    tree.sequence = snapshot.sequence; tree.chainHead = snapshot.chainHead;
    return tree;
  }

  private requireNode(id: string): ExecutionStateNode { const node = this.nodesById.get(text(id, 'nodeId', 256)); if (!node) throw new Error('execution-state unknown node'); return node; }
  private requireBranch(id: string): ExecutionStateBranch { const branch = this.branchesById.get(id); if (!branch) throw new Error('execution-state unknown branch'); return branch; }

  private appendNode(branch: ExecutionStateBranch, parent: ExecutionStateNode, input: AppendExecutionStateInput, kind: ExecutionNodeKind): ExecutionStateNode {
    const contextDigest = digest(input.contextDigest, 'contextDigest');
    const at = time(input.at);
    if (at < parent.at) throw new Error('execution-state time moves backwards');
    const evidenceKind = input.evidenceKind;
    if (!EVIDENCE.includes(evidenceKind)) throw new Error('execution-state unknown evidence kind');
    const normalizedGoal = goal(input.goal);
    if (evidenceKind === 'goal-verified' && (!normalizedGoal || !normalizedGoal.independentConfirmation)) throw new Error('execution-state goal verification needs independent confirmation');
    if (evidenceKind !== 'goal-verified' && normalizedGoal !== undefined) throw new Error('execution-state goal evidence requires goal-verified kind');
    const operationId = input.operationId === undefined ? undefined : text(input.operationId, 'operationId', 512);
    const attemptId = input.attemptId === undefined ? undefined : text(input.attemptId, 'attemptId', 512);
    if ((operationId === undefined) !== (attemptId === undefined)) throw new Error('execution-state operation and attempt must be paired');
    const node: ExecutionStateNode = {
      id: `node.${hash([branch.id, parent.id, this.sequence + 1, kind, operationId ?? null, attemptId ?? null]).slice(0, 32)}`,
      branchId: branch.id, parentId: parent.id, sequence: this.sequence + 1, kind, at, taskId: parent.taskId,
      ...(parent.tenantId === undefined ? {} : { tenantId: parent.tenantId }),
      ...(operationId === undefined ? {} : { operationId, attemptId }), decisionId: input.decisionId === undefined ? undefined : text(input.decisionId, 'decisionId', 512),
      contextDigest, evidenceKind, status: nodeStatus(evidenceKind), ...(input.summary ? { summary: text(input.summary, 'summary', 4096) } : {}),
      ...(input.cost ? { cost: cost(input.cost) } : {}), ...(normalizedGoal ? { goal: normalizedGoal } : {}), previousHash: this.chainHead, hash: '',
    };
    node.hash = this.hashNode(node);
    this.validateAttempt(node);
    this.nodesById.set(node.id, node); this.sequence = node.sequence; this.chainHead = node.hash;
    return node;
  }

  private makeNode(input: Omit<ExecutionStateNode, 'sequence' | 'previousHash' | 'hash'>): ExecutionStateNode {
    const node = { ...input, sequence: 1, previousHash: HASH, hash: '' } as ExecutionStateNode;
    node.hash = this.hashNode(node); this.sequence = 1; this.chainHead = node.hash; return node;
  }

  private hashNode(node: ExecutionStateNode): string {
    const { hash: _hash, ...body } = node;
    return hash(body);
  }

  private attemptDigest(node: ExecutionStateNode): string {
    return hash([node.evidenceKind, node.contextDigest, node.decisionId ?? null, node.goal ?? null, node.summary ?? null]);
  }

  private validateAttempt(node: ExecutionStateNode): void {
    if (!node.operationId || !node.attemptId) return;
    const key = `${node.operationId}\0${node.attemptId}`;
    const evidenceDigest = this.attemptDigest(node);
    const prior = this.attemptEvidence.get(key);
    if (!prior || prior.nodeId === node.id) return;
    const priorRank = evidenceRank.get(prior.kind)!;
    const nextRank = evidenceRank.get(node.evidenceKind)!;
    const priorFailure = failureEvidence.has(prior.kind);
    const nextFailure = failureEvidence.has(node.evidenceKind);
    if (priorFailure || nextFailure) {
      if (prior.kind !== node.evidenceKind || prior.digest !== evidenceDigest) throw new Error('execution-state contradictory attempt evidence');
      return;
    }
    if (nextRank < priorRank || (nextRank === priorRank && prior.digest !== evidenceDigest)) throw new Error('execution-state contradictory attempt evidence');
  }

  private bindAttempt(node: ExecutionStateNode): void {
    if (!node.operationId || !node.attemptId) return;
    this.validateAttempt(node);
    const key = `${node.operationId}\0${node.attemptId}`;
    const evidenceDigest = this.attemptDigest(node);
    const prior = this.attemptEvidence.get(key);
    if (!prior) this.attemptEvidence.set(key, { nodeId: node.id, kind: node.evidenceKind, digest: evidenceDigest });
  }

  private validateNode(node: ExecutionStateNode): void {
    text(node.id, 'node id'); text(node.branchId, 'branch id'); time(node.at); text(node.taskId, 'task id'); digest(node.contextDigest, 'contextDigest'); digest(node.previousHash, 'previousHash'); digest(node.hash, 'hash');
    if (!Number.isSafeInteger(node.sequence) || node.sequence < 1 || !EVIDENCE.includes(node.evidenceKind) || !['root', 'transition', 'revision', 'reconciliation'].includes(node.kind)) throw new Error('execution-state invalid node');
    if ((node.kind === 'root' && node.parentId !== null) || (node.kind !== 'root' && node.parentId === null)) throw new Error('execution-state invalid parent');
    if (node.parentId !== null) text(node.parentId, 'parent id', 256);
    if (node.tenantId !== undefined) text(node.tenantId, 'tenantId', 256);
    if (node.operationId !== undefined || node.attemptId !== undefined) { text(node.operationId, 'operationId', 512); text(node.attemptId, 'attemptId', 512); }
    if (node.decisionId !== undefined) text(node.decisionId, 'decisionId', 512);
    if (node.status !== nodeStatus(node.evidenceKind)) throw new Error('execution-state status/evidence mismatch');
    if (node.summary !== undefined) text(node.summary, 'summary', 4096);
    cost(node.cost); goal(node.goal);
    if (node.evidenceKind !== 'goal-verified' && node.goal !== undefined) throw new Error('execution-state goal evidence kind mismatch');
    if (node.evidenceKind === 'goal-verified' && (!node.goal || !node.goal.independentConfirmation)) throw new Error('execution-state unverifiable goal');
    if (node.kind === 'root' && (node.evidenceKind !== 'observation' || node.status !== 'active' || node.operationId !== undefined || node.attemptId !== undefined || node.decisionId !== undefined || node.goal !== undefined)) throw new Error('execution-state invalid root');
  }

  private validateBranch(branch: ExecutionStateBranch): void {
    text(branch.id, 'branch id', 256); text(branch.taskId, 'task id'); text(branch.rootId, 'root id', 256); text(branch.createdFromNodeId, 'createdFromNodeId', 256); text(branch.currentNodeId, 'currentNodeId', 256); time(branch.createdAt);
    if (!['active', 'verified', 'failed', 'unknown', 'cancelled'].includes(branch.status)) throw new Error('execution-state invalid branch');
    if (branch.parentBranchId !== undefined) text(branch.parentBranchId, 'parentBranchId', 256);
  }
}

