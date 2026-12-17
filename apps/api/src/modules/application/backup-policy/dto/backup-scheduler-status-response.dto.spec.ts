import { describe, expect, it } from 'vitest';
import {
  presentLastRunError,
  stripFilesystemPaths,
} from './backup-scheduler-status-response.dto.js';

describe('presentLastRunError', () => {
  it('returns null code and message when there is no last error', () => {
    expect(presentLastRunError(null)).toEqual({
      code: null,
      lastRunError: null,
    });
    expect(presentLastRunError('')).toEqual({
      code: null,
      lastRunError: null,
    });
  });

  it('maps a missing target directory and drops the path', () => {
    const raw =
      'Configured backup target directory does not exist: "/var/backups/glassbeetle"';
    expect(presentLastRunError(raw)).toEqual({
      code: 'TARGET_DIRECTORY_MISSING',
      lastRunError: 'Configured backup target directory does not exist',
    });
  });

  it('maps a target path that is not a directory and drops the path', () => {
    const raw =
      'Configured backup target path is not a directory: "/tmp/backup-file"';
    expect(presentLastRunError(raw)).toEqual({
      code: 'TARGET_PATH_NOT_A_DIRECTORY',
      lastRunError: 'Configured backup target path is not a directory',
    });
  });

  it('maps a not-writable configured directory and drops the path', () => {
    const raw =
      'Configured backup target directory is not writable: "/secret/backups"';
    expect(presentLastRunError(raw)).toEqual({
      code: 'TARGET_DIRECTORY_NOT_WRITABLE',
      lastRunError: 'Backup target directory is not writable',
    });
  });

  it('maps a not-writable default directory and drops the path', () => {
    const raw =
      'Default backup directory is not writable: "/home/user/.glassbeetle/backups"';
    expect(presentLastRunError(raw)).toEqual({
      code: 'TARGET_DIRECTORY_NOT_WRITABLE',
      lastRunError: 'Backup target directory is not writable',
    });
  });

  it('maps insufficient disk space to a stable code', () => {
    const raw =
      'Insufficient disk space. Available: 0 bytes, estimated required: 10485760 bytes';
    expect(presentLastRunError(raw)).toEqual({
      code: 'INSUFFICIENT_STORAGE',
      lastRunError: 'Insufficient disk space',
    });
  });

  it('falls back to BACKUP_FAILED and strips paths from unknown messages', () => {
    const raw =
      'Failed to write archive to "/var/backups/glassbeetle/archive.tar.gz"';
    const presented = presentLastRunError(raw);
    expect(presented.code).toBe('BACKUP_FAILED');
    expect(presented.lastRunError).toBe('Failed to write archive to "[path]"');
    expect(presented.lastRunError).not.toContain('/var/backups');
  });
});

describe('stripFilesystemPaths', () => {
  it('replaces unquoted unix paths', () => {
    expect(
      stripFilesystemPaths('write failed at /tmp/secret/dir/file.tar'),
    ).toBe('write failed at [path]');
  });

  it('replaces windows paths', () => {
    expect(stripFilesystemPaths('cannot write C:\\Users\\me\\backups')).toBe(
      'cannot write [path]',
    );
  });

  it.each([
    [
      'cannot write to \\\\server\\share\\glassbeetle\\backups',
      'cannot write to [path]',
    ],
    [
      'EACCES: permission denied, open \\\\nas\\backups\\x.tar.gz',
      'EACCES: permission denied, open [path]',
    ],
    [
      "EPERM: operation not permitted, mkdir '\\\\nas\\backups'",
      "EPERM: operation not permitted, mkdir '[path]'",
    ],
    ['share (\\\\nas\\backups) is offline', 'share ([path]) is offline'],
  ])('replaces UNC paths: %s', (raw, expected) => {
    expect(stripFilesystemPaths(raw)).toBe(expected);
  });

  it('leaves a lone escaped backslash in prose alone', () => {
    expect(stripFilesystemPaths('use \\\\ to escape')).toBe(
      'use \\\\ to escape',
    );
  });

  it.each([
    [
      "ENOENT: no such file or directory, open '/Users/nathanschmid/Library/Application Support/glassbeetle/backups/x.sqlite'",
      "ENOENT: no such file or directory, open '[path]'",
    ],
    [
      "EACCES: permission denied, mkdir '/Volumes/Backup Drive/glassbeetle'",
      "EACCES: permission denied, mkdir '[path]'",
    ],
    [
      "ENOSPC: no space left on device, write '/Users/nathanschmid/secret-project/data/glassbeetle.db'",
      "ENOSPC: no space left on device, write '[path]'",
    ],
    [
      "EPERM: operation not permitted, rename 'C:\\Users\\Nathan\\AppData\\glassbeetle\\tmp.db'",
      "EPERM: operation not permitted, rename '[path]'",
    ],
    [
      'copy failed: src=/Users/nathanschmid/vault/a.db dst=/Volumes/x/b.db',
      'copy failed: src=[path] dst=[path]',
    ],
    [
      'backup target [/Users/nathanschmid/vault] unreachable',
      'backup target [[path]] unreachable',
    ],
    [
      'SqliteError: unable to open database file (/Users/nathanschmid/vault/glassbeetle.sqlite)',
      'SqliteError: unable to open database file ([path])',
    ],
    [
      'rename C:\\tmp\\a.db failed (C:\\Users\\Nathan\\b.db)',
      'rename [path] failed ([path])',
    ],
  ])('strips the path from %s', (raw, expected) => {
    const stripped = stripFilesystemPaths(raw);
    expect(stripped).toBe(expected);
    expect(stripped).not.toMatch(/\/Users\/|\/Volumes\/|[A-Za-z]:\\/);
  });

  it('leaves an apostrophe in a word alone', () => {
    expect(stripFilesystemPaths("the target isn't reachable")).toBe(
      "the target isn't reachable",
    );
    expect(
      stripFilesystemPaths("Nathan's drive failed: open '/Volumes/Nathan/x'"),
    ).toBe("Nathan's drive failed: open '[path]'");
  });

  it('keeps a single-quoted word that is not a path', () => {
    expect(stripFilesystemPaths("unknown frequency 'daily-ish'")).toBe(
      "unknown frequency 'daily-ish'",
    );
  });

  it('leaves messages without paths unchanged', () => {
    expect(stripFilesystemPaths('Simulated network/IO error')).toBe(
      'Simulated network/IO error',
    );
  });
});
