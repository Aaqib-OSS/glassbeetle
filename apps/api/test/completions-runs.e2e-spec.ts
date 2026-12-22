import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AdapterFactoryService } from '../src/model-adapters/adapter-factory/adapter-factory.service.js';
import {
  RateLimitError,
  RequestAbortedError,
} from '../src/model-adapters/errors/index.js';
import type { ModelAdapter } from '../src/model-adapters/model-adapter.interface.js';
import { TestDoubleAdapter } from '../src/model-adapters/test/test-double-adapter.js';
import { parseSseEvents } from '../src/modules/chats/completions/dto/sse-event.js';
import { InferenceService } from '../src/modules/inference/inference.service.js';
import { createTestApp, type TestApp } from './harness/index.js';

describe('Chat completions & compaction execute as persisted runs (#484) (e2e)', () => {
  let testApp: TestApp;
  let adapterFactory: AdapterFactoryService;
  let inferenceService: InferenceService;

  beforeAll(async () => {
    testApp = await createTestApp();
    adapterFactory = testApp.app.get(AdapterFactoryService);
    inferenceService = testApp.app.get(InferenceService);
  });

  afterAll(async () => {
    await testApp.close();
  });

  beforeEach(() => {
    testApp.reset();
    adapterFactory.clear();
  });

  async function setupAgentChat(options?: {
    adapter?: ModelAdapter;
    cannedContent?: string;
  }) {
    const adapter =
      options?.adapter ??
      new TestDoubleAdapter(
        { providerKind: 'openai' },
        {
          cannedResponse: {
            content: options?.cannedContent ?? 'Assistant reply.',
            finishReason: 'stop',
            usage: { inputTokens: 20, outputTokens: 10, totalTokens: 30 },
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
      .send({ apiKey: 'sk-valid-test-key-0123456789' })
      .expect(200);

    const model = testApp.fixtures.createModel({
      provider_id: provider.id,
      model_identifier: 'gpt-4o',
      enabled: 1,
    });

    const project = testApp.fixtures.createProject({ name: 'Run Project' });

    const agent = testApp.fixtures.createAgent({
      name: 'Run Agent',
      model_id: model.id,
    });

    const chat = testApp.fixtures.createChat({
      agent_id: agent.id,
      project_id: project.id,
    });

    testApp.fixtures.createMessage({
      chat_id: chat.id,
      sequence: 1,
      role: 'user',
      content: 'Explain how Glassbeetle runs work.',
    });

    return { provider, model, project, agent, chat, adapter };
  }

  describe('non-streaming chat completions', () => {
    it('creates exactly one succeeded run, returns runId, and links usage_events.run_id', async () => {
      const { agent, chat, project } = await setupAgentChat();

      const res = await testApp
        .request()
        .post(`/api/v1/chats/${chat.id}/completions`)
        .send({})
        .expect(200);

      expect(res.body.runId).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
      );

      const runRes = await testApp
        .request()
        .get(`/api/v1/runs/${res.body.runId}`)
        .expect(200);

      expect(runRes.body).toMatchObject({
        id: res.body.runId,
        target: { type: 'agent', id: agent.id },
        projectId: project.id,
        chatId: chat.id,
        status: 'succeeded',
        input: {
          instruction: 'Explain how Glassbeetle runs work.',
          operation: 'completion',
        },
        errorCode: null,
        errorMessage: null,
      });
      expect(runRes.body.startedAt).toEqual(expect.any(String));
      expect(runRes.body.endedAt).toEqual(expect.any(String));

      const runsList = await testApp.request().get('/api/v1/runs').expect(200);
      expect(runsList.body.total).toBe(1);

      const usageRows = testApp.db.all<{ run_id: string | null }>(
        'SELECT run_id FROM usage_events WHERE chat_id = ?',
        [chat.id],
      );
      expect(usageRows).toHaveLength(1);
      expect(usageRows[0].run_id).toBe(res.body.runId);
    });

    it('records a failed run with normalised errorCode when the provider fails', async () => {
      const failingAdapter = new TestDoubleAdapter(
        { providerKind: 'openai' },
        {
          simulateError: new RateLimitError('Too many requests', 'openai', {
            retryAfterSeconds: 30,
          }),
        },
      );
      const { chat } = await setupAgentChat({ adapter: failingAdapter });

      await testApp
        .request()
        .post(`/api/v1/chats/${chat.id}/completions`)
        .send({})
        .expect(429);

      const runsList = await testApp
        .request()
        .get(`/api/v1/runs?chatId=${chat.id}`)
        .expect(200);
      expect(runsList.body.total).toBe(1);
      expect(runsList.body.items[0]).toMatchObject({
        chatId: chat.id,
        status: 'failed',
        errorCode: 'RATE_LIMIT_EXCEEDED',
      });
      expect(runsList.body.items[0].endedAt).toEqual(expect.any(String));
    });

    it('creates one team run and tags every team member usage_event with run_id', async () => {
      const { model, project } = await setupAgentChat({
        cannedContent: 'Team contribution.',
      });

      const agent1 = testApp.fixtures.createAgent({
        name: 'Alice',
        model_id: model.id,
      });
      const agent2 = testApp.fixtures.createAgent({
        name: 'Bob',
        model_id: model.id,
      });
      const team = testApp.fixtures.createTeam({
        name: 'Core Team',
        strategy: 'sequential',
      });
      testApp.fixtures.createTeamMember(team.id, agent1.id, { position: 0 });
      testApp.fixtures.createTeamMember(team.id, agent2.id, { position: 1 });

      const teamChat = testApp.fixtures.createChat({
        team_id: team.id,
        project_id: project.id,
      });
      testApp.fixtures.createMessage({
        chat_id: teamChat.id,
        sequence: 1,
        role: 'user',
        content: 'Collaborate on this plan.',
      });

      const res = await testApp
        .request()
        .post(`/api/v1/chats/${teamChat.id}/completions`)
        .send({})
        .expect(200);

      expect(res.body.runId).toEqual(expect.any(String));

      const runRes = await testApp
        .request()
        .get(`/api/v1/runs/${res.body.runId}`)
        .expect(200);
      expect(runRes.body).toMatchObject({
        target: { type: 'team', id: team.id },
        chatId: teamChat.id,
        status: 'succeeded',
      });

      const usageRows = testApp.db.all<{ run_id: string | null }>(
        'SELECT run_id FROM usage_events WHERE chat_id = ?',
        [teamChat.id],
      );
      expect(usageRows).toHaveLength(2);
      expect(usageRows.every((r) => r.run_id === res.body.runId)).toBe(true);
    });
  });

  describe('streaming chat completions (SSE)', () => {
    it('emits runId in SSE done event, closes run as succeeded, and links usage_events.run_id', async () => {
      const { agent, chat } = await setupAgentChat();

      const res = await testApp
        .request()
        .post(`/api/v1/chats/${chat.id}/completions`)
        .send({ stream: true })
        .expect(200);

      const events = parseSseEvents(res.text);
      const doneEvent = events.find((e) => e.type === 'done');
      expect(doneEvent?.data).toEqual({ runId: expect.any(String) });

      const runId = doneEvent!.data.runId as string;
      const runRes = await testApp
        .request()
        .get(`/api/v1/runs/${runId}`)
        .expect(200);

      expect(runRes.body).toMatchObject({
        id: runId,
        target: { type: 'agent', id: agent.id },
        chatId: chat.id,
        status: 'succeeded',
        errorCode: null,
      });

      const usageRow = testApp.db.get<{ run_id: string | null }>(
        'SELECT run_id FROM usage_events WHERE chat_id = ?',
        [chat.id],
      );
      expect(usageRow?.run_id).toBe(runId);
    });

    it('marks the run failed with errorCode on mid-stream provider error and emits runId on done', async () => {
      const failingStreamAdapter = new TestDoubleAdapter(
        { providerKind: 'openai' },
        {
          cannedResponse: {
            content: 'Partial content before error',
          },
          streamChunkSize: 8,
          failAfterChunks: 1,
          simulateError: new RateLimitError('Mid-stream limit', 'openai'),
        },
      );
      const { chat } = await setupAgentChat({ adapter: failingStreamAdapter });

      const res = await testApp
        .request()
        .post(`/api/v1/chats/${chat.id}/completions`)
        .send({ stream: true })
        .expect(200);

      const events = parseSseEvents(res.text);
      const errorEvent = events.find((e) => e.type === 'error');
      const doneEvent = events.find((e) => e.type === 'done');
      expect(errorEvent).toBeDefined();
      expect(doneEvent?.data).toEqual({ runId: expect.any(String) });

      const runId = doneEvent!.data.runId as string;
      const runRes = await testApp
        .request()
        .get(`/api/v1/runs/${runId}`)
        .expect(200);

      expect(runRes.body).toMatchObject({
        id: runId,
        status: 'failed',
        errorCode: 'RATE_LIMIT_EXCEEDED',
      });

      const usageRow = testApp.db.get<{
        run_id: string | null;
        metadata: string | null;
      }>('SELECT run_id, metadata FROM usage_events WHERE chat_id = ?', [
        chat.id,
      ]);
      expect(usageRow?.run_id).toBe(runId);
      expect(JSON.parse(usageRow!.metadata!)).toMatchObject({
        outcome: 'error',
      });
    });

    it('marks the run cancelled (not running) and links usage_events.run_id when a stream is aborted', async () => {
      const abortController = new AbortController();

      const abortableAdapter: ModelAdapter = {
        capabilities: {
          supportsStreaming: true,
          supportsSystemPrompt: true,
          supportsDiscovery: false,
          supportsVision: false,
          supportsToolCalling: false,
          supportsStructuredOutput: false,
          supportsReasoning: false,
        },
        async complete() {
          throw new Error('not used');
        },
        async *stream(_request, options) {
          yield { type: 'text-delta', delta: 'Starting ' };
          abortController.abort(new Error('Client disconnected'));
          if (options?.signal?.aborted) {
            throw new RequestAbortedError('Client disconnected', 'openai');
          }
          yield { type: 'text-delta', delta: 'never reached' };
        },
      };

      const { chat } = await setupAgentChat({ adapter: abortableAdapter });

      const events = [];
      for await (const evt of inferenceService.streamChat(
        chat.id,
        { stream: true },
        { signal: abortController.signal },
      )) {
        events.push(evt);
      }

      expect(events.some((e) => e.type === 'done')).toBe(false);

      const runsList = await testApp
        .request()
        .get(`/api/v1/runs?chatId=${chat.id}`)
        .expect(200);
      expect(runsList.body.total).toBe(1);
      expect(runsList.body.items[0]).toMatchObject({
        chatId: chat.id,
        status: 'cancelled',
        errorCode: null,
      });
      expect(runsList.body.items[0].endedAt).toEqual(expect.any(String));

      const usageRow = testApp.db.get<{
        run_id: string | null;
        metadata: string | null;
      }>('SELECT run_id, metadata FROM usage_events WHERE chat_id = ?', [
        chat.id,
      ]);
      expect(usageRow?.run_id).toBe(runsList.body.items[0].id);
      expect(JSON.parse(usageRow!.metadata!)).toMatchObject({
        outcome: 'cancelled',
      });
    });
  });

  describe('chat compaction runs', () => {
    it('records POST /chats/:chatId/compact as a run with operation="compaction" and links usage_events.run_id', async () => {
      const { agent, chat } = await setupAgentChat({
        cannedContent: 'Compacted summary of earlier turns.',
      });

      testApp.fixtures.createMessage({
        chat_id: chat.id,
        sequence: 2,
        role: 'assistant',
        agent_id: agent.id,
        content: 'First answer.',
      });
      testApp.fixtures.createMessage({
        chat_id: chat.id,
        sequence: 3,
        role: 'user',
        content: 'Follow-up question.',
      });
      testApp.fixtures.createMessage({
        chat_id: chat.id,
        sequence: 4,
        role: 'assistant',
        agent_id: agent.id,
        content: 'Follow-up answer.',
      });

      const res = await testApp
        .request()
        .post(`/api/v1/chats/${chat.id}/compact`)
        .send({ preserveRecentCount: 2 })
        .expect(200);

      expect(res.body.runId).toEqual(expect.any(String));

      const runRes = await testApp
        .request()
        .get(`/api/v1/runs/${res.body.runId}`)
        .expect(200);

      expect(runRes.body).toMatchObject({
        id: res.body.runId,
        target: { type: 'agent', id: agent.id },
        chatId: chat.id,
        status: 'succeeded',
        input: {
          instruction: 'Compact conversation history',
          operation: 'compaction',
        },
      });

      const usageRow = testApp.db.get<{
        run_id: string | null;
        event_type: string;
      }>(
        "SELECT run_id, event_type FROM usage_events WHERE chat_id = ? AND event_type = 'chat_compaction'",
        [chat.id],
      );
      expect(usageRow?.run_id).toBe(res.body.runId);
    });
  });

  describe('unified execution path with POST /runs', () => {
    it('POST /runs creates exactly one run (no duplicate from InferenceService) and links usage_events.run_id', async () => {
      const { agent, chat } = await setupAgentChat();

      const createRes = await testApp
        .request()
        .post('/api/v1/runs')
        .send({
          target: { type: 'agent', id: agent.id },
          chatId: chat.id,
          input: { instruction: 'Run through unified path' },
        })
        .expect(202);

      const runId = createRes.body.id as string;
      const deadline = Date.now() + 3000;
      let status = createRes.body.status as string;
      while (status === 'queued' || status === 'running') {
        if (Date.now() > deadline) {
          throw new Error(`Run ${runId} did not finish in time`);
        }
        await new Promise((r) => setTimeout(r, 15));
        const poll = await testApp
          .request()
          .get(`/api/v1/runs/${runId}`)
          .expect(200);
        status = poll.body.status;
      }

      expect(status).toBe('succeeded');

      // Exactly 1 run row — InferenceService adopted the POST /runs id instead of creating a second run
      const runsList = await testApp.request().get('/api/v1/runs').expect(200);
      expect(runsList.body.total).toBe(1);
      expect(runsList.body.items[0].id).toBe(runId);

      // usage_events row written by InferenceService carries the POST /runs id
      const usageRows = testApp.db.all<{ run_id: string | null }>(
        'SELECT run_id FROM usage_events WHERE chat_id = ?',
        [chat.id],
      );
      expect(usageRows).toHaveLength(1);
      expect(usageRows[0].run_id).toBe(runId);
    });
  });
});
