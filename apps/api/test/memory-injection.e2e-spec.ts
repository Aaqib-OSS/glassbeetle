import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AdapterFactoryService } from '../src/model-adapters/adapter-factory/adapter-factory.service.js';
import { TestDoubleAdapter } from '../src/model-adapters/test/test-double-adapter.js';
import { createTestApp, type TestApp } from './harness/index.js';

describe('Memory injection into chat context and completions (e2e)', () => {
  let testApp: TestApp;
  let adapterFactory: AdapterFactoryService;

  beforeAll(async () => {
    testApp = await createTestApp();
    adapterFactory = testApp.app.get(AdapterFactoryService);
  });

  afterAll(async () => {
    await testApp.close();
  });

  beforeEach(() => {
    testApp.reset();
    adapterFactory.clear();
  });

  it('returns memorySeam: null when neither private nor shared memories exist', async () => {
    const agent = testApp.fixtures.createAgent({
      name: 'Blank Agent',
      personality: null,
      instructions: 'Stay brief.',
    });
    const chat = testApp.fixtures.createChat({ agent_id: agent.id });

    const res = await testApp
      .request()
      .get(`/api/v1/chats/${chat.id}/completions/context`)
      .expect(200);

    expect(res.body.systemDetails.memorySeam).toBeNull();
    expect(res.body.systemPrompt).toBe('Stay brief.');
  });

  it('surfaces agent-private and shared memories in GET /chats/:chatId/completions/context', async () => {
    const agent = testApp.fixtures.createAgent({
      name: 'German Coder',
      instructions: 'Answer briefly.',
    });
    const bystander = testApp.fixtures.createAgent({
      name: 'Other Agent',
    });
    const chat = testApp.fixtures.createChat({ agent_id: agent.id });

    await testApp
      .request()
      .post(`/api/v1/agents/${agent.id}/memories`)
      .send({ content: 'Always format code with 2 spaces.', tags: ['style'] })
      .expect(201);

    await testApp
      .request()
      .post(`/api/v1/agents/${bystander.id}/memories`)
      .send({ content: 'PRIVATE_TO_OTHER_AGENT' })
      .expect(201);

    await testApp
      .request()
      .post('/api/v1/memories')
      .send({
        content: 'Default project indentation is 4 spaces.',
        tags: ['workspace'],
      })
      .expect(201);

    const res = await testApp
      .request()
      .get(`/api/v1/chats/${chat.id}/completions/context`)
      .expect(200);

    const memorySeam: string = res.body.systemDetails.memorySeam;
    expect(memorySeam).toContain('<memories>');
    expect(memorySeam).toContain('</memories>');
    expect(memorySeam).toContain('<agent_memories>');
    expect(memorySeam).toContain('<shared_memories>');
    expect(memorySeam).toContain('Always format code with 2 spaces.');
    expect(memorySeam).toContain('Default project indentation is 4 spaces.');
    expect(memorySeam).toContain('tags="style"');
    expect(memorySeam).toContain('tags="workspace"');
    expect(memorySeam).not.toContain('PRIVATE_TO_OTHER_AGENT');
    expect(memorySeam.indexOf('<agent_memories>')).toBeLessThan(
      memorySeam.indexOf('<shared_memories>'),
    );
    expect(res.body.systemPrompt).toContain(memorySeam);
  });

  it('isolates private memories per team member on team chats', async () => {
    const ada = testApp.fixtures.createAgent({ name: 'Ada' });
    const grace = testApp.fixtures.createAgent({ name: 'Grace' });
    const team = testApp.fixtures.createTeam({ name: 'Compilers' });
    testApp.fixtures.createTeamMember(team.id, ada.id, { position: 0 });
    testApp.fixtures.createTeamMember(team.id, grace.id, { position: 1 });
    const chat = testApp.fixtures.createChat({ team_id: team.id });

    await testApp
      .request()
      .post(`/api/v1/agents/${ada.id}/memories`)
      .send({ content: 'ADA_ONLY_CONTEXT' })
      .expect(201);

    await testApp
      .request()
      .post(`/api/v1/agents/${grace.id}/memories`)
      .send({ content: 'GRACE_ONLY_CONTEXT' })
      .expect(201);

    await testApp
      .request()
      .post('/api/v1/memories')
      .send({ content: 'SHARED_TEAM_CONTEXT' })
      .expect(201);

    const adaRes = await testApp
      .request()
      .get(`/api/v1/chats/${chat.id}/completions/context`)
      .query({ agentId: ada.id })
      .expect(200);

    expect(adaRes.body.systemDetails.memorySeam).toContain('ADA_ONLY_CONTEXT');
    expect(adaRes.body.systemDetails.memorySeam).toContain(
      'SHARED_TEAM_CONTEXT',
    );
    expect(adaRes.body.systemDetails.memorySeam).not.toContain(
      'GRACE_ONLY_CONTEXT',
    );

    const graceRes = await testApp
      .request()
      .get(`/api/v1/chats/${chat.id}/completions/context`)
      .query({ agentId: grace.id })
      .expect(200);

    expect(graceRes.body.systemDetails.memorySeam).toContain(
      'GRACE_ONLY_CONTEXT',
    );
    expect(graceRes.body.systemDetails.memorySeam).toContain(
      'SHARED_TEAM_CONTEXT',
    );
    expect(graceRes.body.systemDetails.memorySeam).not.toContain(
      'ADA_ONLY_CONTEXT',
    );
  });

  it('delivers injected memories to the model adapter during POST /chats/:chatId/completions', async () => {
    const provider = testApp.fixtures.createProvider({
      name: 'Test OpenAI',
      kind: 'openai',
      enabled: 1,
    });
    await testApp
      .request()
      .put(`/api/v1/providers/${provider.id}/credential`)
      .send({ apiKey: 'sk-test-memory-1234567890' })
      .expect(200);

    const model = testApp.fixtures.createModel({
      provider_id: provider.id,
      model_identifier: 'gpt-test',
      display_name: 'GPT Test',
      context_window: 128_000,
      enabled: 1,
    });
    const agent = testApp.fixtures.createAgent({
      name: 'Memory Aware Agent',
      model_id: model.id,
    });
    const chat = testApp.fixtures.createChat({ agent_id: agent.id });
    testApp.fixtures.createMessage({
      chat_id: chat.id,
      role: 'user',
      content: 'Hello!',
      sequence: 1,
    });

    await testApp
      .request()
      .post(`/api/v1/agents/${agent.id}/memories`)
      .send({ content: 'Always greet the user as Captain.' })
      .expect(201);

    const adapter = new TestDoubleAdapter(
      { providerKind: 'openai' },
      {
        cannedResponse: {
          content: 'Ahoy, Captain!',
          finishReason: 'stop',
          usage: { inputTokens: 40, outputTokens: 10, totalTokens: 50 },
        },
      },
    );
    adapterFactory.register('openai', () => adapter);

    const res = await testApp
      .request()
      .post(`/api/v1/chats/${chat.id}/completions`)
      .send({})
      .expect(200);

    expect(res.body.content).toBe('Ahoy, Captain!');
    expect(adapter.completedRequests).toHaveLength(1);
    expect(adapter.completedRequests[0]?.systemPrompt).toContain('<memories>');
    expect(adapter.completedRequests[0]?.systemPrompt).toContain(
      'Always greet the user as Captain.',
    );
  });
});
