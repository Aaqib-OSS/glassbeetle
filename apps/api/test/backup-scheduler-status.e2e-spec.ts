import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  BackupSchedulerService,
  FREQUENCY_DURATIONS_MS,
} from '../src/modules/application/backups/backup-scheduler.service.js';
import { toIso } from '../src/common/persistence/timestamps.js';
import { createTestApp, type TestApp } from './harness/index.js';

const chmodRevokesWrite =
  process.platform !== 'win32' && process.getuid?.() !== 0;

describe('GET /api/v1/application/backup-policy/status (e2e)', () => {
  describe('when no scheduled backup has run', () => {
    let testApp: TestApp;

    beforeAll(async () => {
      testApp = await createTestApp();
    });

    afterAll(async () => {
      await testApp.close();
    });

    it('returns the idle scheduler shape with a null error code and nextDueAt', async () => {
      const response = await testApp
        .request()
        .get('/api/v1/application/backup-policy/status')
        .expect(200);

      expect(response.body).toEqual({
        isRunning: false,
        isStarted: false,
        lastRunAttemptAt: null,
        lastSuccessfulRunAt: null,
        lastRunStatus: null,
        lastRunError: null,
        code: null,
        consecutiveFailures: 0,
        nextDueAt: null,
      });
    });
  });

  describe('after a successful scheduled run', () => {
    let testApp: TestApp;
    let scheduler: BackupSchedulerService;

    beforeAll(async () => {
      testApp = await createTestApp();
      scheduler = testApp.app.get(BackupSchedulerService);
    });

    afterAll(async () => {
      await testApp.close();
    });

    it('reports success and an absolute nextDueAt from created_at plus frequency', async () => {
      testApp.db.run(
        `UPDATE backup_policy
         SET enabled = 1, frequency = 'daily', retention_count = 7, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
         WHERE id = 1`,
      );

      const result = await scheduler.checkAndRunScheduledBackup();
      expect(result.status).toBe('executed');

      const row = testApp.db.get<{ created_at: string }>(
        'SELECT created_at FROM backups WHERE id = ?',
        [result.backupId],
      );
      expect(row).toBeDefined();
      const expectedNextDueAt = toIso(
        new Date(Date.parse(row!.created_at) + FREQUENCY_DURATIONS_MS.daily),
      );

      const response = await testApp
        .request()
        .get('/api/v1/application/backup-policy/status')
        .expect(200);

      expect(response.body).toMatchObject({
        isRunning: false,
        lastRunStatus: 'success',
        lastRunError: null,
        code: null,
        consecutiveFailures: 0,
        nextDueAt: expectedNextDueAt,
      });
      expect(response.body.lastRunAttemptAt).toEqual(expect.any(String));
      expect(response.body.lastSuccessfulRunAt).toEqual(expect.any(String));
    });
  });

  describe('after a failing scheduled run', () => {
    let testApp: TestApp;
    let scheduler: BackupSchedulerService;
    let targetDir: string;

    beforeAll(async () => {
      testApp = await createTestApp();
      scheduler = testApp.app.get(BackupSchedulerService);
      targetDir = fs.mkdtempSync(
        path.join(os.tmpdir(), 'glassbeetle-unwritable-backups-'),
      );
    });

    afterAll(async () => {
      try {
        fs.chmodSync(targetDir, 0o700);
        fs.rmSync(targetDir, { recursive: true, force: true });
      } catch {}
      await testApp.close();
    });

    // The run fails because chmod made the target unwritable. chmod cannot
    // take write access away on NTFS (there it takes an ACL, icacls /deny,
    // which this suite does not set), and root ignores the mode bits.
    it.runIf(chmodRevokesWrite)(
      'reports consecutiveFailures and a path-stripped lastRunError',
      async () => {
        testApp.db.run(
          `UPDATE backup_policy
         SET enabled = 1, frequency = 'daily', retention_count = 7, target_directory = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
         WHERE id = 1`,
          [targetDir],
        );
        fs.chmodSync(targetDir, 0o500);

        const result = await scheduler.checkAndRunScheduledBackup();
        expect(result.status).toBe('failed');

        const response = await testApp
          .request()
          .get('/api/v1/application/backup-policy/status')
          .expect(200);

        expect(response.body).toMatchObject({
          isRunning: false,
          lastRunStatus: 'failure',
          lastRunError: 'Backup target directory is not writable',
          code: 'TARGET_DIRECTORY_NOT_WRITABLE',
          consecutiveFailures: 1,
        });
        expect(response.body.lastRunAttemptAt).toEqual(expect.any(String));
        expect(response.body.lastSuccessfulRunAt).toBeNull();
        expect(JSON.stringify(response.body)).not.toContain(targetDir);
        expect(JSON.stringify(response.body)).not.toContain(testApp.dataDir);
      },
    );
  });
});
