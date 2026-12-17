import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/** Every probe file starts with this, so a leftover one can be recognised. */
export const WRITE_PROBE_PREFIX = '.glassbeetle-write-probe-';

/**
 * Errors that say the directory accepts writes but has no room. The
 * directory is writable; a disk-space check reports the rest.
 */
const NO_SPACE_CODES = new Set(['ENOSPC', 'EDQUOT']);

/**
 * Reports whether the process can create a file in `dir`, by creating one.
 *
 * `access(W_OK)` is not a verdict on every platform: on Windows it reflects
 * only the read-only attribute and never the ACL, and network shares may
 * enforce permissions on the server. A real write is the only answer that
 * holds everywhere (#456).
 *
 * The probe is a uniquely named file opened with `wx`, given one byte and
 * unlinked in `finally`. A probe interrupted by the process dying leaves its
 * file behind, so every probe first removes earlier probe files in `dir`.
 *
 * `EACCES`, `EPERM`, `EROFS` and anything unexpected mean not writable.
 * `ENOSPC` and `EDQUOT` mean writable but full, which is a different
 * problem and is reported by the disk-space check where there is one.
 */
export function isDirectoryWritable(dir: string): boolean {
  removeStaleProbes(dir);

  const probe = path.join(
    dir,
    `${WRITE_PROBE_PREFIX}${process.pid}-${randomBytes(6).toString('hex')}`,
  );
  let fd: number | undefined;
  try {
    fd = fs.openSync(probe, 'wx', 0o600);
    fs.writeSync(fd, Buffer.from([0]));
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    return code !== undefined && NO_SPACE_CODES.has(code);
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {}
    }
    try {
      fs.unlinkSync(probe);
    } catch {}
  }
}

function removeStaleProbes(dir: string): void {
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return;
  }
  for (const name of names) {
    if (name.startsWith(WRITE_PROBE_PREFIX)) {
      try {
        fs.unlinkSync(path.join(dir, name));
      } catch {}
    }
  }
}
