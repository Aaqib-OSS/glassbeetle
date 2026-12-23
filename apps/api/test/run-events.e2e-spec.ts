import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { newId } from '../src/common/persistence/identifiers.js';
import { AdapterFactoryService } from '../src/model-adapters/adapter-factory/adapter-factory.service.js';
import type { ModelAdapter } from '../src/model-adapters/model-adapter.interface.js';
import { TestDoubleAdapter } from '../src/model-adapters/test/test-double-adapter.js';
import { createTestApp, type TestApp } from './harness/index.js';

interface ParsedRunSseFrame {
  readonly id: string;
  readonly event: string;
  readonly data: {
    readonly id: string;
    readonly runId: string;
    readonly sequence: number;
    readonly occurredAt: string;
    readonly type: string;
    readonly payload: Record<string, unknown>;
  };
}

function parseRunSseFrames(raw: string): ParsedRunSseFrame[] {
  const frames: ParsedRunSseFrame[] = [];
  for (const block of raw.split(/\r?\n\r?\n/)) {
    if (!block.trim()) continue;
    let id = '';
    let event = '';
    const dataLines: string[] = [];

    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith('id:')) {
        id = line.slice(3).trim();
      } else if (line.startsWith('event:')) {
        event = line.slice(6).trim();
      } else if (line.startsWith('data:')) {
        dataLines.push(line.slice(5).trimStart());
      }
    }

    if (!dataLines.length) continue;
    frames.push({
      id,
      event,
      data: JSON.parse(dataLines.join('\n')),
    });
  }
  return frames;
}

async function readSseStream(
  url: string,
  options?: {
    headers?: Record<string, string>;
    stopWhen?: (frames: ParsedRunSseFrame[]) => boolean;
    timeoutMs?: number;
  },
): Promise<ParsedRunSseFrame[]> {
  const controller = new AbortController();
  const timeout = setTimeout(
    () => controller.abort(),
    options?.timeoutMs ?? 5000,
  );
  let buffer = '';
  const frames: ParsedRunSseFrame[] = [];

  try {
    const response = await fetch(url, {
      headers: {
        Accept: 'text/event-stream',
        Connection: 'close',
        ...options?.headers,
      },
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new Error(`Unexpected SSE HTTP status ${response.status}`);
    }
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const parts = buffer.split(/\r?\n\r?\n/);
      buffer = parts.pop() ?? '';
      for (const part of parts) {
        frames.push(...parseRunSseFrames(`${part}\n\n`));
      }

      if (options?.stopWhen?.(frames)) {
        controller.abort();
        break;
      }
    }

    if (buffer.trim()) {
      frames.push(...parseRunSseFrames(`${buffer}\n\n`));
    }
  } catch (err) {
    if (!(err instanceof Error && err.name === 'AbortError')) {
      throw err;
    }
  } finally {
    clearTimeout(timeout);
  }

  return frames;
}

describe('Run Events API (/api/v1/runs/:runId/events & /api/v1/events) (e2e)', () => {
  let testApp: TestApp;
  let adapterFactory: AdapterFactoryService;
  let baseUrl: string;

  beforeAll(async () => {
    testApp = await createTestApp();
    adapterFactory = testApp.app.get(AdapterFactoryService);
    await testApp.app.listen(0, '127.0.0.1');
    baseUrl = await testApp.app.getUrl();
  });

  afterAll(async () => {
    const server = testApp.app.getHttpServer() as {
      closeAllConnections?: () => void;
    };
    server.closeAllConnections?.();
    await testApp.close();
  });

  beforeEach(() => {
    testApp.reset();
    adapterFactory.clear();
  });

  async function setupAgent(adapter?: ModelAdapter) {
    const resolvedAdapter =
      adapter ??
      new TestDoubleAdapter(
        { providerKind: 'openai' },
        {
          cannedResponse: {
            content: 'Finished reply.',
            finishReason: 'stop',
            usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
          },
        },
      );

    adapterFactory.register('openai', () => resolvedAdapter);

    const provider = testApp.fixtures.createProvider({
      kind: 'openai',
      is_local: 0,
      enabled: 1,
    });
    await testApp
      .request()
      .put(`/api/v1/providers/${provider.id}/credential`)
      .send({ apiKey: 'sk-valid-events-test-key-0123456789' })
      .expect(200);

    const model = testApp.fixtures.createModel({
      provider_id: provider.id,
      model_identifier: 'gpt-4o',
      enabled: 1,
    });
    const agent = testApp.fixtures.createAgent({
      name: 'EventAgent',
      model_id: model.id,
    });
    const chat = testApp.fixtures.createChat({ agent_id: agent.id });
    testApp.fixtures.createMessage({
      chat_id: chat.id,
      sequence: 1,
      role: 'user',
      content: 'Run something observable.',
    });

    return { provider, model, agent, chat };
  }

  it('replays a finished run in full order, resumes via Last-Event-ID / ?after, and cascades on DELETE', async () => {
    const { chat } = await setupAgent();

    const completionRes = await testApp
      .request()
      .post(`/api/v1/chats/${chat.id}/completions`)
      .send({})
      .expect(200);

    const runId = completionRes.body.runId as string;

    // 1. Full replay after completion
    const fullFrames = await readSseStream(
      `${baseUrl}/api/v1/runs/${runId}/events`,
    );
    expect(fullFrames.map((f) => [f.id, f.event, f.data.sequence])).toEqual([
      ['1', 'run.started', 1],
      ['2', 'agent.started', 2],
      ['3', 'message.created', 3],
      ['4', 'agent.completed', 4],
      ['5', 'run.completed', 5],
    ]);

    // 2. Resume with ?after=2
    const afterFrames = await readSseStream(
      `${baseUrl}/api/v1/runs/${runId}/events?after=2`,
    );
    expect(afterFrames.map((f) => f.data.sequence)).toEqual([3, 4, 5]);

    // 3. Resume with Last-Event-ID: 3
    const resumedFrames = await readSseStream(
      `${baseUrl}/api/v1/runs/${runId}/events`,
      { headers: { 'Last-Event-ID': '3' } },
    );
    expect(resumedFrames.map((f) => f.data.sequence)).toEqual([4, 5]);

    // 4. Deleting the run cascades and removes its events
    await testApp.request().delete(`/api/v1/runs/${runId}`).expect(204);
    const remaining = testApp.db.get<{ cnt: number }>(
      'SELECT COUNT(*) AS cnt FROM run_events WHERE run_id = ?',
      [runId],
    );
    expect(remaining?.cnt).toBe(0);
  });

  it('delivers history then live events to two concurrent watchers and filtered /events without gaps or duplicates', async () => {
    let enteredAdapter!: () => void;
    const adapterEntered = new Promise<void>((resolve) => {
      enteredAdapter = resolve;
    });
    let releaseAdapter!: () => void;
    const adapterGate = new Promise<void>((resolve) => {
      releaseAdapter = resolve;
    });

    const gatedAdapter: ModelAdapter = {
      capabilities: {
        supportsStreaming: false,
        supportsSystemPrompt: true,
        supportsDiscovery: false,
        supportsVision: false,
        supportsToolCalling: false,
        supportsStructuredOutput: false,
        supportsReasoning: false,
      },
      async complete() {
        enteredAdapter();
        await adapterGate;
        return {
          content: 'Gated work done.',
          finishReason: 'stop',
          usage: { inputTokens: 8, outputTokens: 4, totalTokens: 12 },
        };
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
    };

    const { agent, chat } = await setupAgent(gatedAdapter);

    // Start async run via POST /runs
    const createRes = await testApp
      .request()
      .post('/api/v1/runs')
      .send({
        target: { type: 'agent', id: agent.id },
        chatId: chat.id,
        input: { instruction: 'Watch live' },
      })
      .expect(202);

    const runId = createRes.body.id as string;

    // Wait until run.started + agent.started are already persisted mid-run
    await adapterEntered;

    // Connect two concurrent run watchers AND a filtered workspace /events watcher mid-run
    const watcher1Promise = readSseStream(
      `${baseUrl}/api/v1/runs/${runId}/events`,
    );
    const watcher2Promise = readSseStream(
      `${baseUrl}/api/v1/runs/${runId}/events`,
    );
    const workspacePromise = readSseStream(
      `${baseUrl}/api/v1/events?runId=${runId}&type=message.created`,
      { stopWhen: (frames) => frames.length >= 1 },
    );

    // Give live HTTP connections a moment to establish subscriptions before completing
    await new Promise((r) => setTimeout(r, 50));
    releaseAdapter();

    const [frames1, frames2, workspaceFrames] = await Promise.all([
      watcher1Promise,
      watcher2Promise,
      workspacePromise,
    ]);

    const expected = [
      ['1', 'run.started'],
      ['2', 'agent.started'],
      ['3', 'message.created'],
      ['4', 'agent.completed'],
      ['5', 'run.completed'],
    ];

    expect(frames1.map((f) => [f.id, f.event])).toEqual(expected);
    expect(frames2.map((f) => [f.id, f.event])).toEqual(expected);
    expect(workspaceFrames).toHaveLength(1);
    expect(workspaceFrames[0].event).toBe('message.created');
    expect(workspaceFrames[0].data.runId).toBe(runId);
  });

  it('rejects unknown runId with 404 and malformed cursors/filters with 400', async () => {
    await testApp.request().get(`/api/v1/runs/${newId()}/events`).expect(404);

    await testApp.request().get('/api/v1/runs/not-a-uuid/events').expect(400);

    await testApp.request().get('/api/v1/events?type=not.a.type').expect(400);
  });
});
