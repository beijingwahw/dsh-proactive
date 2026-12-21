import { createHash } from 'node:crypto';
import type { FileTrajectoryEvent, FileTrajectoryExport } from './file-trajectory-bridge.js';
import { exportFileTrajectory } from './file-trajectory-bridge.js';
import type { FileChangeSnapshot } from './file-change-domain.js';

export interface FileTrajectoryJournalRecord {
  version: 'file-trajectory-journal-record.v1';
  sequence: number;
  eventId: string;
  sourceEventId: string;
  revision: number;
  event: Omit<FileTrajectoryEvent, 'sequence' | 'eventId' | 'previousHash' | 'hash'>;
  previousHash: string;
  hash: string;
}

export interface FileTrajectoryJournalSnapshot {
  version: 1;
  tenantId: string;
  baseSequence: number;
  baseHash: string;
  records: FileTrajectoryJournalRecord[];
  /** Idempotency entries in append order, including pruned records. */
  dedupe: Array<{ key: string; digest: string }>;
}

export interface FileTrajectoryJournalCursor {
  gap: boolean;
  events: FileTrajectoryJournalRecord[];
  earliest: number;
  latest: number;
}

const ZERO = '0'.repeat(64);
const SEP = String.fromCharCode(0);
const HASH = /^[0-9a-f]{64}$/;
const isHash = (value: unknown): value is string => typeof value === 'string' && HASH.test(value);
const text = (value: unknown, label: string, max = 2048): string => {
  if (typeof value !== 'string' || value.length === 0 || value.length > max || value.includes('\0')) throw new Error(`trajectory-journal invalid ${label}`);
  return value;
};
const integer = (value: unknown, label: string, minimum = 0): number => {
  if (!Number.isSafeInteger(value) || (value as number) < minimum) throw new Error(`trajectory-journal invalid ${label}`);
  return value as number;
};
function canonical(value: unknown): string {
  if (value === undefined) return 'undefined';
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('trajectory-journal non-finite hash input');
    return Object.is(value, -0) ? '-0' : String(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (typeof value !== 'object') throw new Error('trajectory-journal unsupported hash input');
  const object = value as Record<string, unknown>;
  return `{${Object.keys(object).sort().map(key => `${JSON.stringify(key)}:${canonical(object[key])}`).join(',')}}`;
}
const hash = (value: unknown): string => createHash('sha256').update(canonical(value)).digest('hex');
export { hash as fileTrajectoryDigest };
const clone = <T>(value: T): T => structuredClone(value);

interface RevisionEntry {
  sequence: number;
  revision: number;
  digest: string;
}

interface PreparedEvent {
  sourceEventId: string;
  payload: FileTrajectoryJournalRecord['event'];
  digest: string;
}

/**
 * Append-only result journal for the file-domain research port. The source
 * export remains immutable. A late result is a new explicit revision and can
 * never overwrite the original receipt or its evidence.
 */
export class FileTrajectoryJournal {
  private readonly recordsBySequence = new Map<number, FileTrajectoryJournalRecord>();
  private readonly dedupe = new Map<string, RevisionEntry>();
  private readonly latestBySource = new Map<string, RevisionEntry>();
  private baseSequence = 0;
  private baseHash = ZERO;

  constructor(private readonly options: { tenantId: string; maxRecords?: number }) {
    text(options.tenantId, 'tenantId', 256);
    if (options.maxRecords !== undefined) integer(options.maxRecords, 'maxRecords', 1);
    this.options = { ...options };
  }

  get tenantId(): string { return this.options.tenantId; }
  get earliestSequence(): number { return this.baseSequence + 1; }
  get latestSequence(): number { return this.baseSequence + this.recordsBySequence.size; }
  records(): FileTrajectoryJournalRecord[] { return clone(Array.from(this.recordsBySequence.values())); }

  /** The last pruned hash remains available to verify a consumer at the retention boundary. */
  hashAt(sequence: number): string | undefined {
    integer(sequence, 'sequence');
    return sequence === this.baseSequence ? this.baseHash : this.recordsBySequence.get(sequence)?.hash;
  }

  append(event: FileTrajectoryEvent, options: { revision?: number } = {}): FileTrajectoryJournalRecord {
    return this.appendPrepared(this.prepare(event), integer(options.revision ?? 0, 'revision'));
  }

  private prepare(event: FileTrajectoryEvent): PreparedEvent {
    const sourceEventId = text(event.eventId, 'source eventId', 256);
    if (event.tenantId !== this.options.tenantId) throw new Error('trajectory-journal tenant mismatch');
    if (!isHash(event.evidence?.baselineDigest)) throw new Error('trajectory-journal invalid baseline digest');
    const { sequence: _sequence, eventId: _eventId, previousHash: _previousHash, hash: _hash, ...payload } = event;
    return { sourceEventId, payload, digest: hash(payload) };
  }

  private appendPrepared({ sourceEventId, payload, digest }: PreparedEvent, revision: number): FileTrajectoryJournalRecord {
    const key = `${sourceEventId}${SEP}${revision}`;
    const known = this.dedupe.get(key);
    if (known) {
      if (known.digest !== digest) throw new Error('trajectory-journal duplicate event conflicts');
      const existing = this.recordsBySequence.get(known.sequence);
      if (!existing) throw new Error('trajectory-journal duplicate was pruned and cannot be replayed');
      return clone(existing);
    }
    const eventId = revision === 0 ? sourceEventId : `${sourceEventId}/revision.${revision}`;
    const previousHash = this.hashAt(this.latestSequence)!;
    const sequence = integer(this.latestSequence + 1, 'sequence', 1);
    const body = { version: 'file-trajectory-journal-record.v1' as const, sequence, eventId, sourceEventId, revision, event: clone(payload), previousHash };
    const record: FileTrajectoryJournalRecord = { ...body, hash: hash(body) };
    this.indexRevision(sourceEventId, key, { sequence, revision, digest });
    this.recordsBySequence.set(sequence, record);
    this.pruneToLimit();
    return clone(record);
  }

  private indexRevision(sourceEventId: string, key: string, entry: RevisionEntry): void {
    const next = (this.latestBySource.get(sourceEventId)?.revision ?? -1) + 1;
    if (entry.revision !== next) throw new Error('trajectory-journal revision has no prior revision');
    this.dedupe.set(key, entry);
    this.latestBySource.set(sourceEventId, entry);
  }

  /**
   * Mirror the latest view of one source event without erasing an earlier
   * fact. A changed payload becomes the next immutable revision. This is the
   * path used by live snapshot synchronization when a result arrives late.
   */
  appendLatest(event: FileTrajectoryEvent): FileTrajectoryJournalRecord | null {
    const prepared = this.prepare(event);
    const latest = this.latestBySource.get(prepared.sourceEventId);
    if (latest?.digest === prepared.digest) return null;
    return this.appendPrepared(prepared, integer((latest?.revision ?? -1) + 1, 'revision'));
  }

  appendExport(exported: FileTrajectoryExport): FileTrajectoryJournalRecord[] {
    if (exported.version !== 'file-trajectory-export.v1' || exported.tenantId !== this.options.tenantId) throw new Error('trajectory-journal export identity mismatch');
    let previous = ZERO;
    const pending = new Map<string, PreparedEvent>();
    for (let index = 0; index < exported.events.length; index += 1) {
      const event = exported.events[index]!;
      if (event.sequence !== index + 1 || event.previousHash !== previous || hash((({ hash: _hash, ...body }) => body)(event)) !== event.hash) throw new Error('trajectory-journal export chain mismatch');
      previous = event.hash;
      const prepared = this.prepare(event);
      const known = this.dedupe.get(`${prepared.sourceEventId}${SEP}0`);
      const digest = known?.digest ?? pending.get(prepared.sourceEventId)?.digest;
      if (digest === undefined) pending.set(prepared.sourceEventId, prepared);
      else if (digest !== prepared.digest) {
        if (known && known.sequence <= this.baseSequence) throw new Error('trajectory-journal pruned event conflicts');
        throw new Error('trajectory-journal duplicate event conflicts');
      }
    }
    if (exported.head !== previous) throw new Error('trajectory-journal export head mismatch');
    return Array.from(pending.values(), event => this.appendPrepared(event, 0));
  }

  after(cursor: number, limit = 256): FileTrajectoryJournalCursor {
    integer(cursor, 'cursor'); integer(limit, 'limit', 1);
    const latest = this.latestSequence;
    const start = Math.max(cursor, this.baseSequence);
    const end = Math.min(latest, start + limit);
    const page: FileTrajectoryJournalRecord[] = [];
    for (let sequence = start + 1; sequence <= end; sequence += 1) {
      page.push(this.recordsBySequence.get(sequence)!);
    }
    return { gap: cursor < this.baseSequence || cursor > latest, events: clone(page), earliest: this.earliestSequence, latest };
  }

  /** Retain records at or after sequence and expose the resulting cursor gap. */
  pruneBefore(sequence: number): void {
    integer(sequence, 'prune sequence');
    const through = Math.min(sequence - 1, this.latestSequence);
    if (through <= this.baseSequence) return;
    this.baseHash = this.recordsBySequence.get(through)!.hash;
    for (let current = this.baseSequence + 1; current <= through; current += 1) {
      this.recordsBySequence.delete(current);
    }
    this.baseSequence = through;
  }

  snapshot(): FileTrajectoryJournalSnapshot {
    return { version: 1, tenantId: this.options.tenantId, baseSequence: this.baseSequence, baseHash: this.baseHash, records: this.records(), dedupe: Array.from(this.dedupe, ([key, entry]) => ({ key, digest: entry.digest })) };
  }

  static restore(snapshot: FileTrajectoryJournalSnapshot, options?: { maxRecords?: number }): FileTrajectoryJournal {
    if (!snapshot || snapshot.version !== 1) throw new Error('trajectory-journal invalid snapshot version');
    const journal = new FileTrajectoryJournal({ tenantId: text(snapshot.tenantId, 'tenantId', 256), ...(options?.maxRecords === undefined ? {} : { maxRecords: options.maxRecords }) });
    journal.baseSequence = integer(snapshot.baseSequence, 'baseSequence');
    if (!isHash(snapshot.baseHash) || (journal.baseSequence === 0) !== (snapshot.baseHash === ZERO)) throw new Error('trajectory-journal invalid base hash');
    journal.baseHash = snapshot.baseHash;
    if (!Array.isArray(snapshot.records) || !Array.isArray(snapshot.dedupe)) throw new Error('trajectory-journal records missing');
    if (journal.options.maxRecords !== undefined && snapshot.records.length > journal.options.maxRecords) throw new Error('trajectory-journal exceeds configured capacity');
    if (snapshot.dedupe.length !== journal.baseSequence + snapshot.records.length) throw new Error('trajectory-journal chain mismatch in dedupe history length');

    // V1 writes one entry per append in insertion order, even after pruning.
    // Rebuild both lookup indexes and reject missing or out-of-order revisions.
    for (const item of snapshot.dedupe) {
      const key = item?.key;
      if (typeof key !== 'string' || key.length > 256 + SEP.length + String(Number.MAX_SAFE_INTEGER).length) throw new Error('trajectory-journal invalid dedupe key');
      const separator = key.indexOf(SEP);
      if (separator < 1) throw new Error('trajectory-journal invalid dedupe key');
      const sourceEventId = text(key.slice(0, separator), 'sourceEventId', 256);
      const encoded = key.slice(separator + 1);
      const revision = integer(Number(encoded), 'revision');
      if (String(revision) !== encoded || !isHash(item.digest) || journal.dedupe.has(key)) throw new Error('trajectory-journal invalid dedupe index');
      journal.indexRevision(sourceEventId, key, { sequence: journal.dedupe.size + 1, revision, digest: item.digest });
    }
    let previous = journal.baseHash;
    for (const record of snapshot.records) {
      journal.validateRecord(record, previous, journal.latestSequence + 1);
      const key = `${record.sourceEventId}${SEP}${record.revision}`;
      const entry = journal.dedupe.get(key);
      if (!entry || entry.sequence !== record.sequence || entry.digest !== hash(record.event)) throw new Error('trajectory-journal dedupe mismatch');
      journal.recordsBySequence.set(record.sequence, clone(record));
      previous = record.hash;
    }
    return journal;
  }

  private pruneToLimit(): void {
    const limit = this.options.maxRecords;
    if (limit !== undefined && this.recordsBySequence.size > limit) this.pruneBefore(this.latestSequence - limit + 1);
  }

  private validateRecord(record: FileTrajectoryJournalRecord, previous: string, expectedSequence: number): void {
    if (!record || record.version !== 'file-trajectory-journal-record.v1') throw new Error('trajectory-journal record chain mismatch');
    const sourceEventId = text(record.sourceEventId, 'sourceEventId', 256);
    const revision = integer(record.revision, 'revision');
    const expectedEventId = revision === 0 ? sourceEventId : `${sourceEventId}/revision.${revision}`;
    const { hash: actual, ...body } = record;
    if (record.sequence !== expectedSequence || record.previousHash !== previous
      || !isHash(actual) || !isHash(record.event?.evidence?.baselineDigest)
      || record.eventId !== expectedEventId
      || record.event.tenantId !== this.options.tenantId
      || hash(body) !== actual) throw new Error('trajectory-journal record chain mismatch');
  }
}

/** Incrementally mirror an immutable domain checkpoint into the journal. */
export function syncFileTrajectorySnapshot(journal: FileTrajectoryJournal, snapshot: FileChangeSnapshot): FileTrajectoryJournalRecord[] {
  if (!(journal instanceof FileTrajectoryJournal)) throw new Error('trajectory-journal requires a journal instance');
  return exportFileTrajectory(snapshot).events.flatMap(event => {
    const record = journal.appendLatest(event);
    return record ? [record] : [];
  });
}
