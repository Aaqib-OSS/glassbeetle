import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { isDirectoryWritable, WRITE_PROBE_PREFIX } from './write-probe.js';

const runningAsRoot = process.getuid?.() === 0;

describe('isDirectoryWritable', () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'glassbeetle-write-probe-'));
  });

  afterEach(() => {
    vi.restoreAllMocks();
    fs.chmodSync(dir, 0o700);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('is true for a writable directory and leaves nothing behind', () => {
    fs.writeFileSync(path.join(dir, 'keep.txt'), 'x');

    expect(isDirectoryWritable(dir)).toBe(true);
    expect(fs.readdirSync(dir)).toEqual(['keep.txt']);
  });

  // NTFS ignores the mode bits, so chmod cannot make a directory unwritable
  // on Windows; there it takes an ACL (icacls /deny).
  it.skipIf(runningAsRoot || process.platform === 'win32')(
    'is false for a directory the process cannot write to',
    () => {
      fs.chmodSync(dir, 0o500);

      expect(isDirectoryWritable(dir)).toBe(false);
    },
  );

  it('is false for a directory that does not exist', () => {
    expect(isDirectoryWritable(path.join(dir, 'missing'))).toBe(false);
  });

  it('removes probe files left by an interrupted probe, and nothing else', () => {
    fs.writeFileSync(path.join(dir, `${WRITE_PROBE_PREFIX}123-abc`), '');
    fs.writeFileSync(path.join(dir, 'backup.tar.gz.tmp'), '');

    expect(isDirectoryWritable(dir)).toBe(true);
    expect(fs.readdirSync(dir)).toEqual(['backup.tar.gz.tmp']);
  });

  it.each(['EACCES', 'EPERM', 'EROFS'])(
    'is false when the write fails with %s',
    (code) => {
      vi.spyOn(fs, 'openSync').mockImplementation(() => {
        throw Object.assign(new Error(code), { code });
      });

      expect(isDirectoryWritable(dir)).toBe(false);
    },
  );

  it.each(['ENOSPC', 'EDQUOT'])(
    'is true when the directory is writable but full (%s)',
    (code) => {
      vi.spyOn(fs, 'writeSync').mockImplementation(() => {
        throw Object.assign(new Error(code), { code });
      });

      expect(isDirectoryWritable(dir)).toBe(true);
      expect(fs.readdirSync(dir)).toEqual([]);
    },
  );
});
