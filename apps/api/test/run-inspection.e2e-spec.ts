import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { newId } from '../src/common/persistence/identifiers.js';
import { AdapterFactoryService } from '../src/model-adapters/adapter-factory/adapter-factory.service.js';
import { TestDoubleAdapter } from '../src/model-adapters/test/test-double-adapter.js';
import { createTestApp, type TestApp } from './harness/index.js';

describe('Run Inspection API (/api/v1/runs/:runId/*) (#486) (e2e)', () => {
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

  async function setupProviderAndModels() {
    const provider = testApp.fixtures.createProvider({
      kind: 'openai',
      is_local: 0,
      enabled: 1,
    });
    await testApp
      .request()
      .put(`/api/v1/providers/${provider.id}/credential`)
      .send({ apiKey: 'sk-valid-inspection-key-0123456789' })
      .expect(200);

    const modelA = testApp.fixtures.createModel({
      provider_id: provider.id,
      model_identifier: 'gpt-4o',
      display_name: 'GPT-4o',
      enabled: 1,
    });
    const modelB = testApp.fixtures.createModel({
      provider_id: provider.id,
      model_identifier: 'gpt-4o-mini',
      display_name: 'GPT-4o Mini',
      enabled: 1,
    });

    return { provider, modelA, modelB };
  }

  it('records ordered steps, usage (honest unknown cost), participants, and compact result for a finished team run', async () => {
    const { modelA, modelB } = await setupProviderAndModels();

    const architect = testApp.fixtures.createAgent({
      name: 'Architect',
      model_id: modelA.id,
    });
    const reviewer = testApp.fixtures.createAgent({
      name: 'Reviewer',
      model_id: modelB.id,
    });

    const team = testApp.fixtures.createTeam({
      name: 'Delivery Team',
      strategy: 'sequential',
      max_turns_per_interaction: 5,
    });
    testApp.fixtures.createTeamMember(team.id, architect.id, {
      role: 'architect',
      position: 0,
      is_coordinator: 1,
    });
    testApp.fixtures.createTeamMember(team.id, reviewer.id, {
      role: 'reviewer',
      position: 1,
      is_coordinator: 0,
    });

    const chat = testApp.fixtures.createChat({
      title: 'Team Inspection Chat',
      agent_id: null,
      team_id: team.id,
    });
    testApp.fixtures.createMessage({
      chat_id: chat.id,
      sequence: 1,
      role: 'user',
      content: 'Propose and review the architecture.',
    });

    let callIndex = 0;
    adapterFactory.register('openai', () => {
      callIndex += 1;
      if (callIndex === 1) {
        return new TestDoubleAdapter(
          { providerKind: 'openai' },
          {
            cannedResponse: {
              content: 'Architect proposal: use event sourcing.',
              finishReason: 'stop',
              usage: { inputTokens: 120, outputTokens: 45, totalTokens: 165 },
            },
          },
        );
      }
      return new TestDoubleAdapter(
        { providerKind: 'openai' },
        {
          cannedResponse: {
            content: 'Reviewer verdict: approved with minor notes.',
            finishReason: 'stop',
            usage: { inputTokens: 210, outputTokens: 60, totalTokens: 270 },
          },
        },
      );
    });

    const completionRes = await testApp
      .request()
      .post(`/api/v1/chats/${chat.id}/completions`)
      .send({})
      .expect(200);

    const runId: string = completionRes.body.runId;
    const messageIds: string[] = completionRes.body.messages.map(
      (m: { id: string }) => m.id,
    );
    expect(runId).toBeTruthy();
    expect(messageIds).toHaveLength(2);

    // 1. GET /runs/:runId/steps — one step per member turn in order
    const stepsRes = await testApp
      .request()
      .get(`/api/v1/runs/${runId}/steps`)
      .expect(200);

    expect(stepsRes.body.total).toBe(2);
    expect(stepsRes.body.limit).toBe(50);
    expect(stepsRes.body.offset).toBe(0);
    expect(stepsRes.body.items).toHaveLength(2);

    const [step1, step2] = stepsRes.body.items;
    expect(step1).toMatchObject({
      runId,
      sequence: 1,
      parentStepId: null,
      agentId: architect.id,
      modelId: modelA.id,
      type: 'completion',
      status: 'succeeded',
      inputTokens: 120,
      outputTokens: 45,
      totalTokens: 165,
      costUsd: null,
    });
    expect(typeof step1.startedAt).toBe('string');
    expect(typeof step1.endedAt).toBe('string');
    expect(typeof step1.durationMs).toBe('number');
    expect(step1.summary?.messageId).toBe(messageIds[0]);

    expect(step2).toMatchObject({
      runId,
      sequence: 2,
      parentStepId: null,
      agentId: reviewer.id,
      modelId: modelB.id,
      type: 'completion',
      status: 'succeeded',
      inputTokens: 210,
      outputTokens: 60,
      totalTokens: 270,
      costUsd: null,
    });
    expect(step2.summary?.messageId).toBe(messageIds[1]);

    // 2. GET /runs/:runId/steps/:stepId
    const singleStepRes = await testApp
      .request()
      .get(`/api/v1/runs/${runId}/steps/${step2.id}`)
      .expect(200);
    expect(singleStepRes.body.id).toBe(step2.id);
    expect(singleStepRes.body.agentId).toBe(reviewer.id);

    // 3. GET /runs/:runId/usage — matches usage_events and reports null/unknown for unpriced calls
    const usageRes = await testApp
      .request()
      .get(`/api/v1/runs/${runId}/usage`)
      .expect(200);

    expect(usageRes.body.runId).toBe(runId);
    expect(usageRes.body.totals).toEqual({
      inputTokens: 330,
      outputTokens: 105,
      totalTokens: 435,
      costUsd: null,
      costStatus: 'unknown',
      eventCount: 2,
      pricedEventCount: 0,
      unknownCostEventCount: 2,
      unknownTokensEventCount: 0,
    });
    expect(usageRes.body.byAgent).toHaveLength(2);
    expect(usageRes.body.byModel).toHaveLength(2);
    expect(
      usageRes.body.byAgent.find(
        (a: { agentId: string }) => a.agentId === architect.id,
      ),
    ).toMatchObject({
      agentId: architect.id,
      agentName: 'Architect',
      inputTokens: 120,
      outputTokens: 45,
      totalTokens: 165,
      costUsd: null,
      costStatus: 'unknown',
    });

    // 4. GET /runs/:runId/participants — every agent that produced a step
    const participantsRes = await testApp
      .request()
      .get(`/api/v1/runs/${runId}/participants`)
      .expect(200);

    expect(participantsRes.body).toMatchObject({
      total: 2,
      limit: 50,
      offset: 0,
    });
    expect(participantsRes.body.items[0]).toMatchObject({
      agentId: architect.id,
      agentName: 'Architect',
      role: 'architect',
      stepCount: 1,
      completedStepCount: 1,
      failedStepCount: 0,
      stepTypes: ['completion'],
      inputTokens: 120,
      outputTokens: 45,
      totalTokens: 165,
      firstStepSequence: 1,
    });
    expect(participantsRes.body.items[1]).toMatchObject({
      agentId: reviewer.id,
      agentName: 'Reviewer',
      role: 'reviewer',
      stepCount: 1,
      completedStepCount: 1,
      failedStepCount: 0,
      stepTypes: ['completion'],
      inputTokens: 210,
      outputTokens: 60,
      totalTokens: 270,
      firstStepSequence: 2,
    });

    // 5. GET /runs/:runId/result — compact final answer + message IDs
    const resultRes = await testApp
      .request()
      .get(`/api/v1/runs/${runId}/result`)
      .expect(200);

    expect(resultRes.body).toMatchObject({
      runId,
      status: 'succeeded',
      target: { type: 'team', id: team.id },
      operation: 'completion',
      chatId: chat.id,
      available: true,
      output: 'Reviewer verdict: approved with minor notes.',
      outputMessageId: messageIds[1],
      messageIds,
      artifactIds: [],
      errorCode: null,
      errorMessage: null,
    });
  });

  it('links artifacts to a run, lists them under /runs/:runId/artifacts, and preserves them when the run is deleted', async () => {
    const { modelA } = await setupProviderAndModels();
    const agent = testApp.fixtures.createAgent({
      name: 'Writer',
      model_id: modelA.id,
    });
    const chat = testApp.fixtures.createChat({
      title: 'Artifact Chat',
      agent_id: agent.id,
    });
    testApp.fixtures.createMessage({
      chat_id: chat.id,
      sequence: 1,
      role: 'user',
      content: 'Generate a spec document.',
    });

    adapterFactory.register(
      'openai',
      () =>
        new TestDoubleAdapter(
          { providerKind: 'openai' },
          {
            cannedResponse: {
              content: 'Created the specification document.',
              finishReason: 'stop',
              usage: { inputTokens: 50, outputTokens: 20, totalTokens: 70 },
            },
          },
        ),
    );

    const completionRes = await testApp
      .request()
      .post(`/api/v1/chats/${chat.id}/completions`)
      .send({})
      .expect(200);
    const runId: string = completionRes.body.runId;

    // Create artifact linked to the run via POST /artifacts
    const artifactRes = await testApp
      .request()
      .post('/api/v1/artifacts')
      .send({
        title: 'Generated Spec',
        type: 'document',
        mimeType: 'text/markdown',
        content: '# Spec\n\nDetails here.',
        chatId: chat.id,
        agentId: agent.id,
        runId,
      })
      .expect(201);
    const artifactId: string = artifactRes.body.id;
    expect(artifactRes.body.runId).toBe(runId);

    // Reject unknown runId on POST /artifacts with 422
    await testApp
      .request()
      .post('/api/v1/artifacts')
      .send({
        title: 'Orphan',
        type: 'document',
        content: 'test',
        runId: newId(),
      })
      .expect(422);

    // GET /runs/:runId/artifacts returns the artifact in standard collection envelope without inline content
    const runArtifactsRes = await testApp
      .request()
      .get(`/api/v1/runs/${runId}/artifacts`)
      .expect(200);

    expect(runArtifactsRes.body).toMatchObject({
      total: 1,
      limit: 50,
      offset: 0,
    });
    expect(runArtifactsRes.body.items[0]).toMatchObject({
      id: artifactId,
      runId,
      title: 'Generated Spec',
      type: 'document',
    });
    expect(runArtifactsRes.body.items[0]).not.toHaveProperty('content');

    // GET /runs/:runId/result references the produced artifact ID
    const resultRes = await testApp
      .request()
      .get(`/api/v1/runs/${runId}/result`)
      .expect(200);
    expect(resultRes.body.artifactIds).toEqual([artifactId]);

    // DELETE /runs/:runId succeeds and leaves the artifact intact with runId: null
    await testApp.request().delete(`/api/v1/runs/${runId}`).expect(204);

    const survivingRes = await testApp
      .request()
      .get(`/api/v1/artifacts/${artifactId}`)
      .expect(200);
    expect(survivingRes.body.id).toBe(artifactId);
    expect(survivingRes.body.runId).toBeNull();
    expect(survivingRes.body.content).toBe('# Spec\n\nDetails here.');

    // Inspection routes return 404 once run is deleted
    await testApp.request().get(`/api/v1/runs/${runId}/steps`).expect(404);
  });

  it('returns compaction summary from /result and validates identifiers with 400 / 404', async () => {
    const { modelA } = await setupProviderAndModels();
    const agent = testApp.fixtures.createAgent({
      name: 'Summarizer',
      model_id: modelA.id,
    });
    const chat = testApp.fixtures.createChat({
      title: 'Long Chat',
      agent_id: agent.id,
    });
    for (let seq = 1; seq <= 6; seq++) {
      testApp.fixtures.createMessage({
        chat_id: chat.id,
        sequence: seq,
        role: seq % 2 === 1 ? 'user' : 'assistant',
        agent_id: seq % 2 === 0 ? agent.id : null,
        content: `Message ${seq}`,
      });
    }

    adapterFactory.register(
      'openai',
      () =>
        new TestDoubleAdapter(
          { providerKind: 'openai' },
          {
            cannedResponse: {
              content: 'Concise summary of messages 1 through 4.',
              finishReason: 'stop',
              usage: { inputTokens: 80, outputTokens: 15, totalTokens: 95 },
            },
          },
        ),
    );

    const compactRes = await testApp
      .request()
      .post(`/api/v1/chats/${chat.id}/compact`)
      .send({ preserveRecentCount: 2 })
      .expect(200);

    const runId: string = compactRes.body.runId;
    const resultRes = await testApp
      .request()
      .get(`/api/v1/runs/${runId}/result`)
      .expect(200);

    expect(resultRes.body).toMatchObject({
      runId,
      status: 'succeeded',
      operation: 'compaction',
      available: true,
      output: 'Concise summary of messages 1 through 4.',
      outputMessageId: null,
    });

    // Malformed UUID -> 400; missing run -> 404
    await testApp.request().get('/api/v1/runs/not-a-uuid/steps').expect(400);
    await testApp.request().get(`/api/v1/runs/${newId()}/usage`).expect(404);
    await testApp
      .request()
      .get(`/api/v1/runs/${runId}/steps/${newId()}`)
      .expect(404);
  });
});
