import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const API_ROOT = path.resolve(TEST_DIR, '..');
const DIST_MAIN = path.join(API_ROOT, 'dist', 'main.js');
const REPO_ROOT = path.resolve(API_ROOT, '..', '..');
const TSC_BIN = path.join(
  REPO_ROOT,
  'node_modules',
  'typescript',
  'bin',
  'tsc',
);

async function allocateFreePort(): Promise<number> {
  return new Promise<number>((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        server.close(() => reject(new Error('Could not allocate port')));
        return;
      }
      const { port } = address;
      server.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

async function waitForHealth(
  baseUrl: string,
  child: ChildProcess,
  timeoutMs = 15_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(
        `Sidecar API exited prematurely with code ${child.exitCode}`,
      );
    }
    try {
      const res = await fetch(`${baseUrl}/api/v1/health`);
      if (res.ok) {
        return;
      }
    } catch {
      // Server not listening yet
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Timed out waiting for sidecar API at ${baseUrl}`);
}

describe('Sidecar orphan guard graceful shutdown (e2e)', () => {
  let tempDataDir: string;

  beforeAll(() => {
    // Compile the current source so CI (which runs test:e2e without a prior build)
    // and local runs always execute the up-to-date dist/main.js entrypoint.
    execFileSync(process.execPath, [TSC_BIN, '-p', 'tsconfig.build.json'], {
      cwd: API_ROOT,
      stdio: 'pipe',
    });

    tempDataDir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'glassbeetle-sidecar-shutdown-'),
    );
  }, 60_000);

  afterAll(() => {
    fs.rmSync(tempDataDir, { recursive: true, force: true });
  });

  it('checkpoints SQLite WAL, stops the backup scheduler, and sweeps stale temp files when stdin closes', async () => {
    const port = await allocateFreePort();
    const baseUrl = `http://127.0.0.1:${port}`;

    // Plant a stale partial backup archive before startup to confirm the
    // startup sweep removes it while leaving completed archives intact.
    const backupsDir = path.join(tempDataDir, 'backups');
    fs.mkdirSync(backupsDir, { recursive: true });
    const staleTmp = path.join(backupsDir, 'backup-interrupted.tar.gz.tmp');
    const validArchive = path.join(backupsDir, 'backup-completed.tar.gz');
    fs.writeFileSync(staleTmp, 'partial');
    fs.writeFileSync(validArchive, 'complete');

    const child = spawn(process.execPath, [DIST_MAIN], {
      cwd: API_ROOT,
      env: {
        ...process.env,
        GLASSBEETLE_SIDECAR: '1',
        GLASSBEETLE_DATA_DIR: tempDataDir,
        PORT: String(port),
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    let output = '';
    child.stdout?.on('data', (chunk: Buffer) => {
      output += chunk.toString('utf8');
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      output += chunk.toString('utf8');
    });

    try {
      await waitForHealth(baseUrl, child);

      // Stale temp file must have been swept during startup; real archive untouched.
      expect(fs.existsSync(staleTmp)).toBe(false);
      expect(fs.existsSync(validArchive)).toBe(true);

      // Write to SQLite so a WAL file is actively present before shutdown.
      const createRes = await fetch(`${baseUrl}/api/v1/agents`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Sidecar Shutdown Probe' }),
      });
      expect(createRes.status).toBe(201);

      const walPath = path.join(tempDataDir, 'glassbeetle.db-wal');
      const shmPath = path.join(tempDataDir, 'glassbeetle.db-shm');
      expect(fs.existsSync(walPath)).toBe(true);

      const exitPromise = new Promise<{
        code: number | null;
        signal: NodeJS.Signals | null;
      }>((resolve) => {
        child.once('exit', (code, signal) => resolve({ code, signal }));
      });

      // Simulate the desktop shell force-quitting / dying and closing stdin.
      child.stdin?.end();

      const { code, signal } = await exitPromise;
      expect(code).toBe(0);
      expect(signal).toBeNull();

      // Lifecycle hooks ran: WAL was checkpointed away and backup scheduler stopped cleanly.
      expect(fs.existsSync(walPath)).toBe(false);
      expect(fs.existsSync(shmPath)).toBe(false);
      expect(output).toContain('Backup scheduler stopped cleanly.');
    } finally {
      if (child.exitCode === null) {
        child.kill('SIGKILL');
      }
    }
  }, 30_000);
});
