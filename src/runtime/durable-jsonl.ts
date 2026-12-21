import fs from 'node:fs';
import path from 'node:path';

/** Preserve the last frame, even when a previous write stopped before its LF. */
export function appendJournalRecord(file: string, record: unknown): void {
  const json = JSON.stringify(record);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const fd = fs.openSync(file, 'a+', 0o600);
  try {
    const { size } = fs.fstatSync(fd);
    const tail = Buffer.alloc(1);
    if (size > 0 && fs.readSync(fd, tail, 0, 1, size - 1) !== 1) {
      throw new Error('journal tail changed during append');
    }
    const separator = size > 0 && tail[0] !== 0x0a ? '\n' : '';
    fs.writeFileSync(fd, separator + json + '\n');
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}
