import { ConflictException, NotFoundException } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { newId } from '../../common/persistence/identifiers.js';
import { nowIso } from '../../common/persistence/timestamps.js';
import { DatabaseService } from '../../database/database.service.js';
import {
  AuthenticationError,
  RequestAbortedError,
} from '../../model-adapters/errors/index.js';
import type {
  RunExecutionContext,
  RunExecutor,
} from './run-executor.interface.js';
import { RunsService } from './runs.service.js';
import {
  ALLOWED_RUN_TRANSITIONS,
  RUN_STATUSES,
  type RunStatus,
  assertValidRunTransition,
  isValidRunTransition,
} from './runs.types.js';

function createDeferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function waitForCondition(
  predicate: () => Promise<boolean> | boolean,
  timeoutMs = 2000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`Condition not satisfied within ${timeoutMs}ms`);
}

describe('RunsService', () => {
  let db: DatabaseService;
  let executorMock: {
    execute: ReturnType<typeof vi.fn<RunExecutor['execute']>>;
  };
  let service: RunsService;
  let agentId: string;
  let teamId: string;
  let projectId: string;

  beforeEach(() => {
    db = new DatabaseService();
    db.connect(':memory:');

    executorMock = {
      execute: vi.fn<RunExecutor['execute']>().mockResolvedValue(undefined),
    };
    service = new RunsService(db, executorMock);

    const now = nowIso();
    agentId = newId();
    teamId = newId();
    projectId = newId();

    db.run(
      'INSERT INTO agents (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)',
      [agentId, 'Test Agent', now, now],
    );
    db.run(
      'INSERT INTO teams (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)',
      [teamId, 'Test Team', now, now],
    );
    db.run(
      'INSERT INTO projects (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)',
      [projectId, 'Test Project', now, now],
    );
  });

  afterEach(async () => {
    await service.onModuleDestroy();
    db.close();
  });

  function insertRawRun(overrides?: {
    id?: string;
    status?: RunStatus;
    startedAt?: string | null;
    endedAt?: string | null;
    projectId?: string | null;
    targetType?: 'agent' | 'team';
    targetId?: string;
  }): string {
    const id = overrides?.id ?? newId();
    const now = nowIso();
    db.run(
      `INSERT INTO runs (
         id, target_type, target_id, project_id, chat_id,
         status, input, started_at, ended_at, error_code, error_message,
         created_at, updated_at
       )
       VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?, NULL, NULL, ?, ?)`,
      [
        id,
        overrides?.targetType ?? 'agent',
        overrides?.targetId ?? agentId,
        overrides?.projectId ?? null,
        overrides?.status ?? 'queued',
        JSON.stringify({ instruction: 'Run instruction' }),
        overrides?.startedAt ?? null,
        overrides?.endedAt ?? null,
        now,
        now,
      ],
    );
    return id;
  }

  describe('status machine enforcement', () => {
    it('enforces the exact allowed transition table and rejects every disallowed pair with INVALID_RUN_TRANSITION', () => {
      for (const from of RUN_STATUSES) {
        const allowed = new Set(ALLOWED_RUN_TRANSITIONS[from]);
        for (const to of RUN_STATUSES) {
          expect(isValidRunTransition(from, to)).toBe(allowed.has(to));

          const runId = insertRawRun({ status: from });
          if (allowed.has(to)) {
            const updated = service.transitionStatus(runId, to);
            expect(updated.status).toBe(to);
          } else {
            let caught: unknown;
            try {
              service.transitionStatus(runId, to);
            } catch (err) {
              caught = err;
            }
            expect(caught).toBeInstanceOf(ConflictException);
            expect((caught as ConflictException).getResponse()).toMatchObject({
              code: 'INVALID_RUN_TRANSITION',
            });
          }
        }
      }
    });

    it('assertValidRunTransition throws INVALID_RUN_TRANSITION for illegal jumps', () => {
      expect(() =>
        assertValidRunTransition('run-1', 'queued', 'succeeded'),
      ).toThrowError(ConflictException);
      expect(() =>
        assertValidRunTransition('run-1', 'succeeded', 'running'),
      ).toThrowError(ConflictException);
      expect(() =>
        assertValidRunTransition('run-1', 'cancelling', 'succeeded'),
      ).toThrowError(ConflictException);
    });
  });

  describe('asynchronous lifecycle', () => {
    it('returns queued immediately and executes after the caller receives the response', async () => {
      const gate = createDeferred<void>();
      executorMock.execute.mockImplementation(async () => {
        await gate.promise;
      });

      const created = await service.create({
        target: { type: 'agent', id: agentId },
        projectId,
        input: { instruction: 'Inspect repository' },
      });

      // Work has not started synchronously during create()
      expect(created.status).toBe('queued');
      expect(created.startedAt).toBeNull();
      expect(created.endedAt).toBeNull();
      expect(executorMock.execute).not.toHaveBeenCalled();

      await waitForCondition(async () => {
        const current = await service.findOne(created.id);
        return current.status === 'running';
      });

      const running = await service.findOne(created.id);
      expect(running.status).toBe('running');
      expect(running.startedAt).not.toBeNull();
      expect(running.endedAt).toBeNull();

      gate.resolve();

      await waitForCondition(async () => {
        const current = await service.findOne(created.id);
        return current.status === 'succeeded';
      });

      const finished = await service.findOne(created.id);
      expect(finished.status).toBe('succeeded');
      expect(finished.endedAt).not.toBeNull();
      expect(finished.errorCode).toBeNull();
      expect(finished.errorMessage).toBeNull();
    });

    it('records sanitized errorCode and errorMessage when the executor fails', async () => {
      executorMock.execute.mockRejectedValue(
        new AuthenticationError(
          'Upstream failed with key sk-ant-secret12345678901234567890',
          'openai',
        ),
      );

      const created = await service.create({
        target: { type: 'agent', id: agentId },
        input: { instruction: 'Fail cleanly' },
      });

      await waitForCondition(async () => {
        const current = await service.findOne(created.id);
        return current.status === 'failed';
      });

      const failed = await service.findOne(created.id);
      expect(failed.status).toBe('failed');
      expect(failed.endedAt).not.toBeNull();
      expect(failed.errorCode).toBe('AUTHENTICATION_FAILED');
      expect(failed.errorMessage).not.toContain(
        'sk-ant-secret12345678901234567890',
      );
    });

    it('cancels a queued run immediately before the executor runs', async () => {
      const created = await service.create({
        target: { type: 'agent', id: agentId },
        input: { instruction: 'Cancel before start' },
      });

      const cancelled = await service.cancel(created.id);
      expect(cancelled.status).toBe('cancelled');
      expect(cancelled.endedAt).not.toBeNull();

      // Wait briefly to confirm the cleared timer never invokes the executor
      await new Promise((resolve) => setTimeout(resolve, 30));
      expect(executorMock.execute).not.toHaveBeenCalled();
    });

    it('cancels a running run via cancelling -> cancelled and aborts its signal', async () => {
      let observedSignal: AbortSignal | undefined;
      executorMock.execute.mockImplementation(
        async (ctx: RunExecutionContext) => {
          observedSignal = ctx.signal;
          await new Promise<void>((_, reject) => {
            ctx.signal.addEventListener(
              'abort',
              () => reject(new RequestAbortedError('aborted by cancel')),
              { once: true },
            );
          });
        },
      );

      const created = await service.create({
        target: { type: 'team', id: teamId },
        input: { instruction: 'Long running work' },
      });

      await waitForCondition(async () => {
        const current = await service.findOne(created.id);
        return current.status === 'running';
      });

      const cancelling = await service.cancel(created.id);
      expect(cancelling.status).toBe('cancelling');
      expect(observedSignal?.aborted).toBe(true);

      await waitForCondition(async () => {
        const current = await service.findOne(created.id);
        return current.status === 'cancelled';
      });

      const finalRun = await service.findOne(created.id);
      expect(finalRun.status).toBe('cancelled');
      expect(finalRun.endedAt).not.toBeNull();
      expect(finalRun.errorCode).toBeNull();

      // Cancelling again is an idempotent no-op
      const again = await service.cancel(created.id);
      expect(again).toEqual(finalRun);
    });
  });

  describe('crash recovery and graceful shutdown', () => {
    it('onApplicationBootstrap marks queued, running, and cancelling rows failed with PROCESS_INTERRUPTED', async () => {
      const queuedId = insertRawRun({ status: 'queued' });
      const runningId = insertRawRun({
        status: 'running',
        startedAt: nowIso(),
      });
      const cancellingId = insertRawRun({
        status: 'cancelling',
        startedAt: nowIso(),
      });
      const succeededId = insertRawRun({
        status: 'succeeded',
        startedAt: nowIso(),
        endedAt: nowIso(),
      });

      service.onApplicationBootstrap();

      for (const id of [queuedId, runningId, cancellingId]) {
        const run = await service.findOne(id);
        expect(run.status).toBe('failed');
        expect(run.errorCode).toBe('PROCESS_INTERRUPTED');
        expect(run.errorMessage).toContain('interrupted');
        expect(run.endedAt).not.toBeNull();
      }

      const untouched = await service.findOne(succeededId);
      expect(untouched.status).toBe('succeeded');
      expect(untouched.errorCode).toBeNull();
    });

    it('onModuleDestroy aborts active runs and marks them failed with PROCESS_SHUTDOWN', async () => {
      let observedSignal: AbortSignal | undefined;
      executorMock.execute.mockImplementation(
        async (ctx: RunExecutionContext) => {
          observedSignal = ctx.signal;
          await new Promise<void>((resolve) => {
            ctx.signal.addEventListener('abort', () => resolve(), {
              once: true,
            });
          });
        },
      );

      const created = await service.create({
        target: { type: 'agent', id: agentId },
        input: { instruction: 'Will be interrupted by shutdown' },
      });

      await waitForCondition(async () => {
        const current = await service.findOne(created.id);
        return current.status === 'running';
      });

      await service.onModuleDestroy();

      expect(observedSignal?.aborted).toBe(true);
      const afterShutdown = await service.findOne(created.id);
      expect(afterShutdown.status).toBe('failed');
      expect(afterShutdown.errorCode).toBe('PROCESS_SHUTDOWN');
      expect(afterShutdown.endedAt).not.toBeNull();
    });
  });

  describe('deletion rules', () => {
    it('rejects deleting active runs with 409 RUN_STILL_ACTIVE and deletes finished runs', async () => {
      const activeId = insertRawRun({ status: 'running', startedAt: nowIso() });
      let caught: unknown;
      try {
        await service.remove(activeId);
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(ConflictException);
      expect((caught as ConflictException).getResponse()).toMatchObject({
        code: 'RUN_STILL_ACTIVE',
      });

      const finishedId = insertRawRun({
        status: 'succeeded',
        startedAt: nowIso(),
        endedAt: nowIso(),
      });
      await service.remove(finishedId);
      await expect(service.findOne(finishedId)).rejects.toThrowError(
        NotFoundException,
      );
    });
  });
});
