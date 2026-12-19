import fs from 'node:fs';
import path from 'node:path';

/**
 * Writes data to a file atomically and durably:
 *   1. Write to unique sibling temp file
 *   2. fsync the file descriptor to flush OS buffers to disk
 *   3. Close descriptor
 *   4. Rename temp file over target (with tiny Windows retry for AV locks)
 */
export function atomicWriteFileSync(targetPath: string, data: string): void {
  const dir = path.dirname(targetPath);
  fs.mkdirSync(dir, { recursive: true });

  const tmpPath = `${targetPath}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  let fd: number | null = null;
  try {
    fd = fs.openSync(tmpPath, 'w');
    fs.writeFileSync(fd, data, 'utf8');
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;

    let lastErr: unknown;
    for (let attempt = 0; attempt < 5; attempt += 1) {
      try {
        fs.renameSync(tmpPath, targetPath);
        return;
      } catch (err) {
        const code = (err as NodeJS.ErrnoException)?.code;
        if (code === 'EPERM' || code === 'EACCES' || code === 'EBUSY') {
          lastErr = err;
          // Brief synchronous spin-wait (2-8ms) for transient Windows AV scanner lock
          const until = Date.now() + 5 * (attempt + 1);
          while (Date.now() < until) {
            // noop
          }
          continue;
        }
        throw err;
      }
    }
    throw lastErr;
  } catch (err) {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore
      }
    }
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // ignore
    }
    throw err;
  }
}

/**
 * Appends a single JSONL journal line with fsyncSync so committed operations
 * survive forced kill or power loss before ack is returned to the phone.
 */
export function appendJournalLineSync(journalPath: string, entry: unknown): void {
  const dir = path.dirname(journalPath);
  fs.mkdirSync(dir, { recursive: true });

  const fd = fs.openSync(journalPath, 'a');
  try {
    fs.writeFileSync(fd, `${JSON.stringify(entry)}\n`, 'utf8');
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}
