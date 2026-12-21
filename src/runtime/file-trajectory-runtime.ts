import type { FileChangeSnapshot } from './file-change-domain.js';
import type {
  FileTrajectoryPolicyLearningBridge,
  FileTrajectoryLearningBridgeResult,
} from './file-trajectory-policy-learning-bridge.js';
import {
  FileTrajectoryJournal,
  syncFileTrajectorySnapshot,
  type FileTrajectoryJournalCursor,
  type FileTrajectoryJournalRecord,
  type FileTrajectoryJournalSnapshot,
} from './file-trajectory-journal.js';

export interface FileTrajectoryRuntimeSnapshot {
  version: 1;
  journal: FileTrajectoryJournalSnapshot;
}

/**
 * Explicit adapter that closes the real FileChangeDomain snapshot boundary
 * over the durable trajectory journal. It is opt-in so the existing domain
 * checkpoint format and frozen research batches remain unchanged.
 */
export class FileTrajectoryRuntime {
  constructor(
    private readonly snapshotProvider: () => FileChangeSnapshot,
    readonly journal: FileTrajectoryJournal,
  ) {}

  sync(): FileTrajectoryJournalRecord[] {
    return syncFileTrajectorySnapshot(this.journal, this.snapshotProvider());
  }

  /**
   * Sync the current real-domain snapshot and then deliver one durable journal
   * page to the independently verified learning bridge. Keeping the sync and
   * consume order here prevents a caller from accidentally learning from an
   * out-of-date export while retaining the bridge's persistence commit point.
   */
  syncAndLearn<T>(
    bridge: FileTrajectoryPolicyLearningBridge<T>,
    limit = 256,
  ): FileTrajectoryLearningBridgeResult<T> {
    if (!bridge || typeof bridge.consume !== 'function') throw new Error('file trajectory runtime requires learning bridge');
    this.sync();
    return bridge.consume(this.journal, limit);
  }

  after(cursor: number, limit = 256): FileTrajectoryJournalCursor {
    return this.journal.after(cursor, limit);
  }

  snapshot(): FileTrajectoryRuntimeSnapshot {
    return { version: 1, journal: this.journal.snapshot() };
  }

  static restore(
    snapshot: FileTrajectoryRuntimeSnapshot,
    snapshotProvider: () => FileChangeSnapshot,
    options?: { maxRecords?: number },
  ): FileTrajectoryRuntime {
    if (!snapshot || snapshot.version !== 1) throw new Error('file-trajectory-runtime invalid snapshot');
    return new FileTrajectoryRuntime(snapshotProvider, FileTrajectoryJournal.restore(snapshot.journal, options));
  }
}
