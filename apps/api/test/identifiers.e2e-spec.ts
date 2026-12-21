import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from './harness/index.js';

/**
 * Identifiers are validated at the edge (#242): a value that is not a UUIDv7
 * can never name a resource, so it answers 400 instead of reaching a lookup.
 */
describe('Identifier validation (e2e)', () => {
  let testApp: TestApp;

  /** Well-formed UUIDv7 that names nothing. */
  const MISSING_V7 = '018f3a9e-0000-7000-8000-000000000999';
  /** Well-formed UUIDv4: valid UUID, but never issued by this API. */
  const V4 = '550e8400-e29b-41d4-a716-446655440000';

  beforeAll(async () => {
    testApp = await createTestApp();
  });

  afterAll(async () => {
    await testApp.close();
  });

  beforeEach(() => {
    testApp.reset();
  });

  describe('path parameters', () => {
    const malformedPaths = (
      id: string,
      agentId: string,
      teamId: string,
    ): [string, string][] => [
      ['get', `/api/v1/agents/${id}`],
      ['patch', `/api/v1/agents/${id}`],
      ['delete', `/api/v1/agents/${id}`],
      ['get', `/api/v1/agents/${id}/picture`],
      ['delete', `/api/v1/agents/${id}/picture`],
      ['get', `/api/v1/agents/${id}/memories`],
      ['post', `/api/v1/agents/${id}/memories`],
      ['delete', `/api/v1/agents/${id}/memories?confirm=true`],
      ['get', `/api/v1/agents/${agentId}/memories/${id}`],
      ['patch', `/api/v1/agents/${agentId}/memories/${id}`],
      ['delete', `/api/v1/agents/${agentId}/memories/${id}`],
      ['get', `/api/v1/memories/${id}`],
      ['patch', `/api/v1/memories/${id}`],
      ['delete', `/api/v1/memories/${id}`],
      ['get', `/api/v1/chats/${id}`],
      ['patch', `/api/v1/chats/${id}`],
      ['delete', `/api/v1/chats/${id}`],
      ['get', `/api/v1/chats/${id}/messages`],
      ['post', `/api/v1/chats/${id}/messages`],
      ['post', `/api/v1/chats/${id}/completions`],
      ['get', `/api/v1/chats/${id}/context`],
      ['post', `/api/v1/chats/${id}/compact`],
      ['get', `/api/v1/providers/${id}`],
      ['patch', `/api/v1/providers/${id}`],
      ['delete', `/api/v1/providers/${id}`],
      ['get', `/api/v1/providers/${id}/credential`],
      ['put', `/api/v1/providers/${id}/credential`],
      ['delete', `/api/v1/providers/${id}/credential`],
      ['get', `/api/v1/providers/${id}/models`],
      ['post', `/api/v1/providers/${id}/models`],
      ['post', `/api/v1/providers/${id}/models/discover`],
      ['get', `/api/v1/models/${id}`],
      ['patch', `/api/v1/models/${id}`],
      ['delete', `/api/v1/models/${id}`],
      ['get', `/api/v1/teams/${id}`],
      ['patch', `/api/v1/teams/${id}`],
      ['delete', `/api/v1/teams/${id}`],
      ['get', `/api/v1/teams/${id}/members`],
      ['post', `/api/v1/teams/${id}/members`],
      ['put', `/api/v1/teams/${id}/members/order`],
      ['get', `/api/v1/teams/${teamId}/members/${id}`],
      ['patch', `/api/v1/teams/${teamId}/members/${id}`],
      ['delete', `/api/v1/teams/${teamId}/members/${id}`],
      ['get', `/api/v1/system-prompts/${id}`],
      ['patch', `/api/v1/system-prompts/${id}`],
      ['delete', `/api/v1/system-prompts/${id}`],
      ['get', `/api/v1/projects/${id}`],
      ['patch', `/api/v1/projects/${id}`],
      ['delete', `/api/v1/projects/${id}`],
      ['get', `/api/v1/projects/${id}/image`],
      ['delete', `/api/v1/projects/${id}/image`],
      ['get', `/api/v1/artifacts/${id}`],
      ['patch', `/api/v1/artifacts/${id}`],
      ['delete', `/api/v1/artifacts/${id}`],
    ];

    it.each([
      ['a non-UUID string', 'not-a-uuid'],
      ['a UUIDv4', V4],
    ])(
      'answers 400 INVALID_IDENTIFIER for %s on every endpoint',
      async (_label, id) => {
        const agent = testApp.fixtures.createAgent();
        const team = testApp.fixtures.createTeam();

        for (const [method, path] of malformedPaths(id, agent.id, team.id)) {
          const req = testApp
            .request()
            [method as 'get' | 'post' | 'patch' | 'put' | 'delete'](path);
          const res = await (method === 'post' ||
          method === 'patch' ||
          method === 'put'
            ? req.send({ content: 'Fact' })
            : req);

          expect(res.status, `${method.toUpperCase()} ${path}`).toBe(400);
          expect(res.body.code, `${method.toUpperCase()} ${path}`).toBe(
            'INVALID_IDENTIFIER',
          );
          expect(res.body.message).not.toContain(id);
        }
      },
    );

    it('names the parameter in the message', async () => {
      const agent = testApp.fixtures.createAgent();

      const agentRes = await testApp
        .request()
        .get('/api/v1/agents/not-a-uuid')
        .expect(400);
      expect(agentRes.body.message).toBe('agentId must be a UUIDv7');

      const memoryRes = await testApp
        .request()
        .get(`/api/v1/agents/${agent.id}/memories/not-a-uuid`)
        .expect(400);
      expect(memoryRes.body.message).toBe('memoryId must be a UUIDv7');

      const chatRes = await testApp
        .request()
        .get('/api/v1/chats/not-a-uuid')
        .expect(400);
      expect(chatRes.body.message).toBe('chatId must be a UUIDv7');
    });

    it('does not echo an oversized or markup-bearing id back', async () => {
      for (const id of ['a'.repeat(4000), '<script>alert(1)</script>']) {
        const res = await testApp
          .request()
          .get(`/api/v1/agents/${encodeURIComponent(id)}`)
          .expect(400);

        expect(res.body.message).not.toContain(id);
        expect(res.body.message.length).toBeLessThan(64);
      }
    });

    it('still answers 404 for a well-formed id that names nothing', async () => {
      const res = await testApp
        .request()
        .get(`/api/v1/agents/${MISSING_V7}`)
        .expect(404);
      expect(res.body.code).toBe('AGENT_NOT_FOUND');

      const memRes = await testApp
        .request()
        .get(`/api/v1/memories/${MISSING_V7}`)
        .expect(404);
      expect(memRes.body.statusCode).toBe(404);

      const chatRes = await testApp
        .request()
        .get(`/api/v1/chats/${MISSING_V7}`)
        .expect(404);
      expect(chatRes.body.statusCode).toBe(404);
    });
  });

  describe('body fields', () => {
    it.each(['modelId', 'systemPromptId'])(
      'rejects a malformed %s on create and update with a field error',
      async (field) => {
        const created = await testApp
          .request()
          .post('/api/v1/agents')
          .send({ name: 'Agent', [field]: 'not-a-uuid' })
          .expect(400);
        expect(JSON.stringify(created.body.details)).toContain(
          `${field} must be a UUIDv7`,
        );

        const agent = testApp.fixtures.createAgent();
        const updated = await testApp
          .request()
          .patch(`/api/v1/agents/${agent.id}`)
          .send({ [field]: V4 })
          .expect(400);
        expect(JSON.stringify(updated.body.details)).toContain(
          `${field} must be a UUIDv7`,
        );
      },
    );

    it('still accepts null to unlink a model or template', async () => {
      const agent = testApp.fixtures.createAgent();

      await testApp
        .request()
        .patch(`/api/v1/agents/${agent.id}`)
        .send({ modelId: null, systemPromptId: null })
        .expect(200);
    });
  });

  describe('query filters', () => {
    it.each(['modelId', 'systemPromptId'])(
      'rejects a malformed %s filter',
      async (field) => {
        const res = await testApp
          .request()
          .get(`/api/v1/agents?${field}=not-a-uuid`)
          .expect(400);

        expect(res.body.details).toContain(
          `${field} must be a UUIDv7 or "null"`,
        );
      },
    );

    it.each(['modelId', 'systemPromptId'])(
      'keeps the literal "null" and a well-formed id valid for %s',
      async (field) => {
        await testApp.request().get(`/api/v1/agents?${field}=null`).expect(200);
        await testApp
          .request()
          .get(`/api/v1/agents?${field}=${MISSING_V7}`)
          .expect(200);
      },
    );
  });

  describe('chats and messages body fields', () => {
    it('rejects a malformed agentId on create message with a field error', async () => {
      const agent = testApp.fixtures.createAgent();
      const chat = testApp.fixtures.createChat({ agent_id: agent.id });

      const res = await testApp
        .request()
        .post(`/api/v1/chats/${chat.id}/messages`)
        .send({ content: 'Hi', agentId: 'not-a-uuid' })
        .expect(400);
      expect(JSON.stringify(res.body.details)).toContain(
        'agentId must be a UUIDv7',
      );
    });

    it('rejects a malformed projectId / agentId on create chat', async () => {
      const badProject = await testApp
        .request()
        .post('/api/v1/chats')
        .send({
          agentId: '018f3a9e-0000-7000-8000-000000000001',
          projectId: 'not-a-uuid',
        })
        .expect(400);
      expect(JSON.stringify(badProject.body.details)).toContain(
        'projectId must be a UUIDv7',
      );

      const badAgent = await testApp
        .request()
        .post('/api/v1/chats')
        .send({ agentId: 'not-a-uuid' })
        .expect(400);
      expect(JSON.stringify(badAgent.body.details)).toContain(
        'agentId must be a UUIDv7',
      );
    });
  });

  describe('chats and messages query filters', () => {
    it.each(['projectId', 'agentId', 'teamId'])(
      'rejects a malformed %s filter on chats',
      async (field) => {
        const res = await testApp
          .request()
          .get(`/api/v1/chats?${field}=not-a-uuid`)
          .expect(400);

        expect(res.body.details).toContain(
          `${field} must be a UUIDv7 or "null"`,
        );
      },
    );

    it('keeps agentId=null valid on message list', async () => {
      const agent = testApp.fixtures.createAgent();
      const chat = testApp.fixtures.createChat({ agent_id: agent.id });

      await testApp
        .request()
        .get(`/api/v1/chats/${chat.id}/messages?agentId=null`)
        .expect(200);
    });

    it('rejects a malformed agentId filter on messages', async () => {
      const agent = testApp.fixtures.createAgent();
      const chat = testApp.fixtures.createChat({ agent_id: agent.id });

      const res = await testApp
        .request()
        .get(`/api/v1/chats/${chat.id}/messages?agentId=not-a-uuid`)
        .expect(400);
      expect(res.body.details).toContain(
        'agentId must be a UUIDv7 or "null"',
      );
    });
  });

  describe('teams, models, artifacts, analytics and completions DTOs', () => {
    it('rejects a malformed agentId when adding or reordering team members', async () => {
      const team = testApp.fixtures.createTeam();

      const addRes = await testApp
        .request()
        .post(`/api/v1/teams/${team.id}/members`)
        .send({ agentId: 'not-a-uuid' })
        .expect(400);
      expect(JSON.stringify(addRes.body.details)).toContain(
        'agentId must be a UUIDv7',
      );

      const reorderRes = await testApp
        .request()
        .put(`/api/v1/teams/${team.id}/members/order`)
        .send({ agentIds: [V4] })
        .expect(400);
      expect(JSON.stringify(reorderRes.body.details)).toContain(
        'agentIds must contain only UUIDv7 identifiers',
      );
    });

    it('rejects a malformed providerId filter on GET /models', async () => {
      const res = await testApp
        .request()
        .get(`/api/v1/models?providerId=${V4}`)
        .expect(400);
      expect(res.body.details).toContain('providerId must be a UUIDv7');
    });

    it.each(['projectId', 'chatId', 'agentId'])(
      'rejects a malformed %s on artifacts create, update and list',
      async (field) => {
        const createRes = await testApp
          .request()
          .post('/api/v1/artifacts')
          .send({
            title: 'Spec',
            type: 'document',
            content: 'Hello',
            [field]: 'not-a-uuid',
          })
          .expect(400);
        expect(JSON.stringify(createRes.body.details)).toContain(
          `${field} must be a UUIDv7`,
        );

        const artifact = testApp.fixtures.createArtifact({ content: 'Hello' });
        const patchRes = await testApp
          .request()
          .patch(`/api/v1/artifacts/${artifact.id}`)
          .send({ [field]: V4 })
          .expect(400);
        expect(JSON.stringify(patchRes.body.details)).toContain(
          `${field} must be a UUIDv7`,
        );

        const listRes = await testApp
          .request()
          .get(`/api/v1/artifacts?${field}=not-a-uuid`)
          .expect(400);
        expect(listRes.body.details).toContain(
          `${field} must be a UUIDv7 or "null"`,
        );

        await testApp
          .request()
          .get(`/api/v1/artifacts?${field}=null`)
          .expect(200);
      },
    );

    it.each(['agentId', 'providerId', 'modelId'])(
      'rejects a malformed %s filter on analytics usage and activity',
      async (field) => {
        const usageRes = await testApp
          .request()
          .get(`/api/v1/analytics/usage?${field}=not-a-uuid`)
          .expect(400);
        expect(usageRes.body.details).toContain(`${field} must be a UUIDv7`);

        const activityRes = await testApp
          .request()
          .get(`/api/v1/analytics/activity?${field}=${V4}`)
          .expect(400);
        expect(activityRes.body.details).toContain(`${field} must be a UUIDv7`);
      },
    );

    it('rejects a malformed modelId on completions and compaction', async () => {
      const agent = testApp.fixtures.createAgent();
      const chat = testApp.fixtures.createChat({ agent_id: agent.id });

      const compRes = await testApp
        .request()
        .post(`/api/v1/chats/${chat.id}/completions`)
        .send({ modelId: 'not-a-uuid' })
        .expect(400);
      expect(JSON.stringify(compRes.body.details)).toContain(
        'modelId must be a UUIDv7',
      );

      const compactRes = await testApp
        .request()
        .post(`/api/v1/chats/${chat.id}/compact`)
        .send({ modelId: V4 })
        .expect(400);
      expect(JSON.stringify(compactRes.body.details)).toContain(
        'modelId must be a UUIDv7',
      );
    });
  });
});