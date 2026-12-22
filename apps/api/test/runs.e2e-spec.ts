import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { newId } from '../src/common/persistence/identifiers.js';
import { nowIso } from '../src/common/persistence/timestamps.js';
import { DatabaseService } from '../src/database/database.service.js';
import { AdapterFactoryService } from '../src/model-adapters/adapter-factory/adapter-factory.service.js';
import { RequestAbortedError } from '../src/model-adapters/errors/index.js';
import { TestDoubleAdapter } from '../src/model-adapters/test/test-double-adapter.js';
import type { ModelAdapter } from '../src/model-adapters/model-adapter.interface.js';
import { RunsService } from '../src/modules/runs/runs.service.js';
import { createTestApp, type TestApp } from './harness/index.js';

async function pollUntilTerminal(
  testApp: TestApp,
  runId: string,
  timeoutMs = 3000,
): Promise<Record<string, any>> {
  const terminal = new Set(['succeeded', 'failed', 'cancelled']);
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    const res = await testApp
      .request()
      .get(`/api/v1/runs/${runId}`)
      .expect(200);
    if (terminal.has(res.body.status)) {
      return res.body;
    }
    await new Promise((resolve) => setTimeout(resolve, 15));
  }

  throw new Error(
    `Run ${runId} did not reach a terminal state within ${timeoutMs}ms`,
  );
}

describe('Runs API (/api/v1/runs) (e2e)', () => {
  let testApp: TestApp;
  let adapterFactory: AdapterFactoryService;
  let db: DatabaseService;
  let runsService: RunsService;

  beforeAll(async () => {
    testApp = await createTestApp();
    adapterFactory = testApp.app.get(AdapterFactoryService);
    db = testApp.app.get(DatabaseService);
    runsService = testApp.app.get(RunsService);
  });

  afterAll(async () => {
    await testApp.close();
  });

  beforeEach(() => {
    testApp.reset();
    adapterFactory.clear();
  });

  async function setupRunnableAgent(options?: {
    cannedContent?: string;
    adapter?: ModelAdapter;
  }) {
    const adapter =
      options?.adapter ??
      new TestDoubleAdapter(
        { providerKind: 'openai' },
        {
          cannedResponse: {
            content: options?.cannedContent ?? 'Repository analysis complete.',
            finishReason: 'stop',
            usage: { inputTokens: 15, outputTokens: 10, totalTokens: 25 },
          },
        },
      );

    adapterFactory.register('openai', () => adapter);

    const provider = testApp.fixtures.createProvider({
      kind: 'openai',
      is_local: 0,
      enabled: 1,
    });

    await testApp
      .request()
      .put(`/api/v1/providers/${provider.id}/credential`)
      .send({ apiKey: 'sk-valid-runs-test-key-0123456789' })
      .expect(200);

    const model = testApp.fixtures.createModel({
      provider_id: provider.id,
      model_identifier: 'gpt-4o',
      enabled: 1,
    });

    const agent = testApp.fixtures.createAgent({
      name: 'Analyst',
      model_id: model.id,
    });

    return { provider, model, agent, adapter };
  }

  describe('POST /runs & GET /runs/:runId lifecycle', () => {
    it('answers 202 Accepted with queued status and completes asynchronously via agent target', async () => {
      const { agent } = await setupRunnableAgent();
      const project = testApp.fixtures.createProject({ name: 'Core Repo' });

      const createRes = await testApp
        .request()
        .post('/api/v1/runs')
        .send({
          target: { type: 'agent', id: agent.id },
          projectId: project.id,
          input: { instruction: 'Analyse and improve this repository.' },
        })
        .expect(202);

      expect(createRes.headers.location).toBe(
        `/api/v1/runs/${createRes.body.id}`,
      );
      expect(createRes.body).toMatchObject({
        target: { type: 'agent', id: agent.id },
        projectId: project.id,
        chatId: null,
        status: 'queued',
        input: { instruction: 'Analyse and improve this repository.' },
        startedAt: null,
        endedAt: null,
        errorCode: null,
        errorMessage: null,
      });

      const finished = await pollUntilTerminal(testApp, createRes.body.id);
      expect(finished.status).toBe('succeeded');
      expect(finished.startedAt).toEqual(expect.any(String));
      expect(finished.endedAt).toEqual(expect.any(String));
      expect(finished.chatId).toEqual(expect.any(String));
      expect(finished.errorCode).toBeNull();
      expect(finished.errorMessage).toBeNull();

      // Backing chat should hold the user instruction and assistant reply
      const messagesRes = await testApp
        .request()
        .get(`/api/v1/chats/${finished.chatId}/messages`)
        .expect(200);

      expect(messagesRes.body.items).toHaveLength(2);
      expect(messagesRes.body.items[0]).toMatchObject({
        role: 'user',
        content: 'Analyse and improve this repository.',
      });
      expect(messagesRes.body.items[1]).toMatchObject({
        role: 'assistant',
        content: 'Repository analysis complete.',
      });
    });

    it('executes a team target run asynchronously', async () => {
      const { agent } = await setupRunnableAgent({
        cannedContent: 'Team member reply.',
      });
      const team = testApp.fixtures.createTeam({
        name: 'Review Team',
        strategy: 'sequential',
      });
      testApp.fixtures.createTeamMember(team.id, agent.id, {
        role: 'Reviewer',
        position: 0,
      });

      const createRes = await testApp
        .request()
        .post('/api/v1/runs')
        .send({
          target: { type: 'team', id: team.id },
          input: { instruction: 'Review the latest changes.' },
        })
        .expect(202);

      expect(createRes.body.status).toBe('queued');
      expect(createRes.body.target).toEqual({ type: 'team', id: team.id });

      const finished = await pollUntilTerminal(testApp, createRes.body.id);
      expect(finished.status).toBe('succeeded');
      expect(finished.chatId).toEqual(expect.any(String));
    });

    it('rejects invalid payloads and missing references cleanly', async () => {
      // Malformed target.type
      await testApp
        .request()
        .post('/api/v1/runs')
        .send({
          target: { type: 'swarm', id: newId() },
          input: { instruction: 'Nope' },
        })
        .expect(400);

      // Missing agent reference -> 422
      const missingAgentRes = await testApp
        .request()
        .post('/api/v1/runs')
        .send({
          target: { type: 'agent', id: newId() },
          input: { instruction: 'Missing agent' },
        })
        .expect(422);
      expect(missingAgentRes.body.code).toBe('AGENT_NOT_FOUND');

      // Chat owned by a different agent -> 422
      const agentA = testApp.fixtures.createAgent({ name: 'A' });
      const agentB = testApp.fixtures.createAgent({ name: 'B' });
      const chatOfB = testApp.fixtures.createChat({ agent_id: agentB.id });

      const mismatchRes = await testApp
        .request()
        .post('/api/v1/runs')
        .send({
          target: { type: 'agent', id: agentA.id },
          chatId: chatOfB.id,
          input: { instruction: 'Wrong owner' },
        })
        .expect(422);
      expect(mismatchRes.body.code).toBe('RUN_CHAT_TARGET_MISMATCH');

      // Malformed UUIDv7 path param -> 400 INVALID_IDENTIFIER
      const badIdRes = await testApp
        .request()
        .get('/api/v1/runs/not-a-uuid')
        .expect(400);
      expect(badIdRes.body.code).toBe('INVALID_IDENTIFIER');

      // Unknown valid UUIDv7 -> 404 RUN_NOT_FOUND
      const notFoundRes = await testApp
        .request()
        .get(`/api/v1/runs/${newId()}`)
        .expect(404);
      expect(notFoundRes.body.code).toBe('RUN_NOT_FOUND');
    });
  });

  describe('POST /runs/:runId/cancel and DELETE /runs/:runId', () => {
    it('cancels an in-flight run, stops the adapter, rejects DELETE while active, and allows DELETE once finished', async () => {
      let adapterStartedResolve!: () => void;
      const adapterStarted = new Promise<void>((resolve) => {
        adapterStartedResolve = resolve;
      });
      let signalWasAborted = false;

      const blockingAdapter: ModelAdapter = {
        providerKind: 'openai',
        capabilities: {
          streaming: false,
          systemPrompt: true,
          vision: false,
          toolCalling: false,
          structuredOutput: false,
          tokenUsage: false,
          modelDiscovery: false,
          configurableParameters: {
            temperature: true,
            maxTokens: true,
            topP: false,
            stopSequences: false,
          },
        },
        async complete(_request, options) {
          const signal = options?.signal;
          adapterStartedResolve();
          return new Promise((_, reject) => {
            if (signal?.aborted) {
              signalWasAborted = true;
              reject(new RequestAbortedError('aborted'));
              return;
            }
            signal?.addEventListener(
              'abort',
              () => {
                signalWasAborted = true;
                reject(new RequestAbortedError('aborted'));
              },
              { once: true },
            );
          });
        },
        stream() {
          return {
            [Symbol.asyncIterator]() {
              return {
                next: () => Promise.reject(new Error('not used')),
              };
            },
          };
        },
        async discoverModels() {
          return [];
        },
      };

      const { agent } = await setupRunnableAgent({ adapter: blockingAdapter });

      const createRes = await testApp
        .request()
        .post('/api/v1/runs')
        .send({
          target: { type: 'agent', id: agent.id },
          input: { instruction: 'Long task to cancel' },
        })
        .expect(202);

      const runId = createRes.body.id as string;
      await adapterStarted;

      // Deleting while running -> 409 RUN_STILL_ACTIVE
      const conflictRes = await testApp
        .request()
        .delete(`/api/v1/runs/${runId}`)
        .expect(409);
      expect(conflictRes.body.code).toBe('RUN_STILL_ACTIVE');

      // Cancel while running -> 200
      const cancelRes = await testApp
        .request()
        .post(`/api/v1/runs/${runId}/cancel`)
        .expect(200);
      expect(['cancelling', 'cancelled']).toContain(cancelRes.body.status);

      const terminal = await pollUntilTerminal(testApp, runId);
      expect(terminal.status).toBe('cancelled');
      expect(signalWasAborted).toBe(true);
      expect(terminal.endedAt).toEqual(expect.any(String));

      // Idempotent cancel on finished run -> 200, unchanged
      const repeatCancelRes = await testApp
        .request()
        .post(`/api/v1/runs/${runId}/cancel`)
        .expect(200);
      expect(repeatCancelRes.body).toEqual(terminal);

      // Delete finished run -> 204
      await testApp.request().delete(`/api/v1/runs/${runId}`).expect(204);
      await testApp.request().get(`/api/v1/runs/${runId}`).expect(404);
    });
  });

  describe('GET /runs collection (pagination, filtering, sorting)', () => {
    it('returns standard envelope and supports status, targetType, projectId filters and sorting', async () => {
      const agent = testApp.fixtures.createAgent({ name: 'A1' });
      const team = testApp.fixtures.createTeam({ name: 'T1' });
      const project = testApp.fixtures.createProject({ name: 'P1' });

      const insertSeedRun = (params: {
        id: string;
        targetType: 'agent' | 'team';
        targetId: string;
        projectId: string | null;
        status: 'succeeded' | 'failed' | 'cancelled';
        createdAt: string;
      }) => {
        db.run(
          `INSERT INTO runs (
             id, target_type, target_id, project_id, chat_id,
             status, input, started_at, ended_at, error_code, error_message,
             created_at, updated_at
           )
           VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?, NULL, NULL, ?, ?)`,
          [
            params.id,
            params.targetType,
            params.targetId,
            params.projectId,
            params.status,
            JSON.stringify({ instruction: 'Seeded run' }),
            params.createdAt,
            params.createdAt,
            params.createdAt,
            params.createdAt,
          ],
        );
      };

      const id1 = newId();
      const id2 = newId();
      const id3 = newId();

      insertSeedRun({
        id: id1,
        targetType: 'agent',
        targetId: agent.id,
        projectId: project.id,
        status: 'succeeded',
        createdAt: '2026-01-01T00:00:01.000Z',
      });
      insertSeedRun({
        id: id2,
        targetType: 'team',
        targetId: team.id,
        projectId: project.id,
        status: 'failed',
        createdAt: '2026-01-01T00:00:02.000Z',
      });
      insertSeedRun({
        id: id3,
        targetType: 'agent',
        targetId: agent.id,
        projectId: null,
        status: 'cancelled',
        createdAt: '2026-01-01T00:00:03.000Z',
      });

      // Envelope + pagination + sort asc
      const pageRes = await testApp
        .request()
        .get('/api/v1/runs?limit=2&offset=0&sort=createdAt&order=asc')
        .expect(200);
      expect(pageRes.body).toMatchObject({
        total: 3,
        limit: 2,
        offset: 0,
      });
      expect(pageRes.body.items.map((r: { id: string }) => r.id)).toEqual([
        id1,
        id2,
      ]);

      // Filter by status
      const statusRes = await testApp
        .request()
        .get('/api/v1/runs?status=failed')
        .expect(200);
      expect(statusRes.body.total).toBe(1);
      expect(statusRes.body.items[0].id).toBe(id2);

      // Filter by targetType
      const typeRes = await testApp
        .request()
        .get('/api/v1/runs?targetType=agent&sort=createdAt&order=asc')
        .expect(200);
      expect(typeRes.body.items.map((r: { id: string }) => r.id)).toEqual([
        id1,
        id3,
      ]);

      // Filter by projectId and projectId=null
      const projRes = await testApp
        .request()
        .get(`/api/v1/runs?projectId=${project.id}`)
        .expect(200);
      expect(projRes.body.total).toBe(2);

      const unfiledRes = await testApp
        .request()
        .get('/api/v1/runs?projectId=null')
        .expect(200);
      expect(unfiledRes.body.total).toBe(1);
      expect(unfiledRes.body.items[0].id).toBe(id3);

      // Reject unknown sort column -> 400
      await testApp.request().get('/api/v1/runs?sort=notAColumn').expect(400);
    });
  });

  describe('startup crash recovery', () => {
    it('leaves no row stuck in running after simulated API restart', async () => {
      const agent = testApp.fixtures.createAgent({ name: 'CrashAgent' });
      const stuckRunId = newId();
      const now = nowIso();

      db.run(
        `INSERT INTO runs (
           id, target_type, target_id, project_id, chat_id,
           status, input, started_at, ended_at, error_code, error_message,
           created_at, updated_at
         )
         VALUES (?, 'agent', ?, NULL, NULL, 'running', ?, ?, NULL, NULL, NULL, ?, ?)`,
        [
          stuckRunId,
          agent.id,
          JSON.stringify({ instruction: 'Was mid-flight on SIGKILL' }),
          now,
          now,
          now,
        ],
      );

      // Simulate startup hook on next boot
      runsService.onApplicationBootstrap();

      const res = await testApp
        .request()
        .get(`/api/v1/runs/${stuckRunId}`)
        .expect(200);
      expect(res.body.status).toBe('failed');
      expect(res.body.errorCode).toBe('PROCESS_INTERRUPTED');
      expect(res.body.endedAt).toEqual(expect.any(String));
    });
  });
});
