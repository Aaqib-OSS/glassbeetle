import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from './harness/index.js';

/**
 * No error body from the backup routes may carry an absolute filesystem path
 * (docs/api-conventions.md). A backup target is a folder the user picked by
 * hand, so its name says who they are and what they work on (#447).
 */
const ABSOLUTE_PATH =
  /(?:\/Users\/|\/home\/|\/tmp\/|\/private\/|\/var\/|[A-Za-z]:\\)/;

describe('Backup error bodies carry no filesystem path (e2e)', () => {
  let testApp: TestApp;
  let tempBaseDir: string;

  beforeAll(async () => {
    testApp = await createTestApp();
    tempBaseDir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'backup-error-paths-e2e-'),
    );
  });

  afterAll(async () => {
    await testApp.close();
    try {
      fs.rmSync(tempBaseDir, { recursive: true, force: true });
    } catch {}
  });

  beforeEach(() => {
    testApp.reset();
  });

  const putPolicy = (targetDirectory: string) =>
    testApp.request().put('/api/v1/application/backup-policy').send({
      enabled: false,
      frequency: 'daily',
      retentionCount: 7,
      targetDirectory,
    });

  /** Configures a valid target, then breaks it the way `breakIt` says. */
  const configureThenBreak = async (
    name: string,
    breakIt: (dir: string) => void,
  ) => {
    const dir = path.join(tempBaseDir, name);
    fs.mkdirSync(dir, { recursive: true });
    await putPolicy(dir).expect(200);
    breakIt(dir);
    return dir;
  };

  const expectNoPath = (body: { message?: unknown }, dir: string) => {
    const text = JSON.stringify(body);
    expect(text).not.toContain(dir);
    expect(String(body.message)).not.toMatch(ABSOLUTE_PATH);
  };

  it('PUT backup-policy: a missing target', async () => {
    const dir = path.join(tempBaseDir, 'Nathans Backup Vault');
    const res = await putPolicy(dir).expect(400);
    expect(res.body.code).toBe('TARGET_DIRECTORY_MISSING');
    expectNoPath(res.body, dir);
  });

  it('PUT backup-policy: a target that is a file', async () => {
    const file = path.join(tempBaseDir, 'not-a-dir.txt');
    fs.writeFileSync(file, 'x');
    const res = await putPolicy(file).expect(400);
    expect(res.body.code).toBe('TARGET_PATH_NOT_A_DIRECTORY');
    expectNoPath(res.body, file);
  });

  it('PUT backup-policy: a relative target is not echoed', async () => {
    const res = await putPolicy('relative/private-notes/backups').expect(400);
    expect(JSON.stringify(res.body)).not.toContain('private-notes');
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'PUT backup-policy: an unwritable target',
    async () => {
      const dir = path.join(tempBaseDir, 'read-only');
      fs.mkdirSync(dir, { recursive: true });
      fs.chmodSync(dir, 0o555);
      try {
        const res = await putPolicy(dir).expect(400);
        expect(res.body.code).toBe('TARGET_DIRECTORY_NOT_WRITABLE');
        expectNoPath(res.body, dir);
      } finally {
        fs.chmodSync(dir, 0o755);
      }
    },
  );

  it('POST backups: a configured target that was removed', async () => {
    const dir = await configureThenBreak('removed-later', (d) =>
      fs.rmSync(d, { recursive: true, force: true }),
    );
    const res = await testApp
      .request()
      .post('/api/v1/application/backups')
      .send({})
      .expect(400);
    expect(res.body.code).toBe('TARGET_DIRECTORY_MISSING');
    expectNoPath(res.body, dir);
  });

  it('POST backups: a configured target replaced by a file', async () => {
    const dir = await configureThenBreak('replaced-by-file', (d) => {
      fs.rmSync(d, { recursive: true, force: true });
      fs.writeFileSync(d, 'x');
    });
    const res = await testApp
      .request()
      .post('/api/v1/application/backups')
      .send({})
      .expect(400);
    expect(res.body.code).toBe('TARGET_PATH_NOT_A_DIRECTORY');
    expectNoPath(res.body, dir);
    fs.rmSync(dir, { force: true });
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'POST backups: a configured target made read-only',
    async () => {
      const dir = await configureThenBreak('made-read-only', (d) =>
        fs.chmodSync(d, 0o555),
      );
      try {
        const res = await testApp
          .request()
          .post('/api/v1/application/backups')
          .send({})
          .expect(400);
        expect(res.body.code).toBe('TARGET_DIRECTORY_NOT_WRITABLE');
        expectNoPath(res.body, dir);
      } finally {
        fs.chmodSync(dir, 0o755);
      }
    },
  );
});
