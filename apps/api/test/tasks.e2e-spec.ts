import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { newId } from '../src/common/persistence/identifiers.js';
import { nowIso } from '../src/common/persistence/timestamps.js';
import {
  DEFAULT_MAX_TASK_CHILDREN,
  DEFAULT_MAX_TASK_DEPTH,
} from '../src/config/app.config.js';
import { MAX_TASK_RESULT_BYTES } from '../src/modules/tasks/tasks.types.js';
import { createTestApp, type TestApp } from './harness/index.js';

describe('Tasks API (/api/v1/tasks & /api/v1/runs/:runId/tasks) (#487) (e2e)', () => {
  let testApp: TestApp;

  beforeAll(async () => {
    testApp = await createTestApp();
  });

  afterAll(async () => {
    await testApp.close();
  });

  beforeEach(() => {
    testApp.reset();
  });

  function seedRun(agentId: string): string {
    const id = newId();
    const now = nowIso();
    testApp.db.run(
      `INSERT INTO runs (id, target_type, target_id, status, input, created_at, updated_at)
       VALUES (?, 'agent', ?, 'running', '{"instruction":"Execute graph"}', ?, ?)`,
      [id, agentId, now, now],
    );
    return id;
  }

  it('supports task CRUD, subtasks, run listing, derived blocked status, and compact result projection', async () => {
    const agent = testApp.fixtures.createAgent({ name: 'Architect' });
    const runId = seedRun(agent.id);

    // Create root task attached to run
    const rootRes = await testApp
      .request()
      .post('/api/v1/tasks')
      .send({
        title: 'Build feature',
        description: 'End-to-end work breakdown',
        runId,
        assignedAgentId: agent.id,
        createdByAgentId: agent.id,
      })
      .expect(201);

    const rootId: string = rootRes.body.id;
    expect(rootRes.headers.location).toBe(`/api/v1/tasks/${rootId}`);
    expect(rootRes.body).toMatchObject({
      id: rootId,
      runId,
      parentTaskId: null,
      title: 'Build feature',
      status: 'pending',
      assignedAgentId: agent.id,
      createdByAgentId: agent.id,
      subtaskCount: 0,
      dependencyCount: 0,
      unmetDependencyCount: 0,
    });

    // Create two subtasks via POST /tasks/:taskId/subtasks (inheriting runId)
    const sub1Res = await testApp
      .request()
      .post(`/api/v1/tasks/${rootId}/subtasks`)
      .send({ title: 'Design schema', assignedAgentId: agent.id })
      .expect(201);
    const sub1Id: string = sub1Res.body.id;
    expect(sub1Res.body.parentTaskId).toBe(rootId);
    expect(sub1Res.body.runId).toBe(runId);

    const sub2Res = await testApp
      .request()
      .post(`/api/v1/tasks/${rootId}/subtasks`)
      .send({ title: 'Implement API' })
      .expect(201);
    const sub2Id: string = sub2Res.body.id;

    // Parent lists its direct subtasks in standard envelope
    const subtasksRes = await testApp
      .request()
      .get(`/api/v1/tasks/${rootId}/subtasks`)
      .expect(200);
    expect(subtasksRes.body).toMatchObject({
      total: 2,
      limit: 50,
      offset: 0,
    });
    expect(
      subtasksRes.body.items.map((t: { id: string }) => t.id).sort(),
    ).toEqual([sub1Id, sub2Id].sort());

    // Make sub2 depend on sub1 -> sub2 becomes derived 'blocked'
    const depsPutRes = await testApp
      .request()
      .put(`/api/v1/tasks/${sub2Id}/dependencies`)
      .send({ dependsOnTaskIds: [sub1Id] })
      .expect(200);
    expect(depsPutRes.body.total).toBe(1);
    expect(depsPutRes.body.items[0].id).toBe(sub1Id);

    const depsGetRes = await testApp
      .request()
      .get(`/api/v1/tasks/${sub2Id}/dependencies`)
      .expect(200);
    expect(depsGetRes.body.total).toBe(1);

    // Filter by derived blocked status & GET /runs/:runId/tasks
    const blockedRes = await testApp
      .request()
      .get(`/api/v1/runs/${runId}/tasks?status=blocked`)
      .expect(200);
    expect(blockedRes.body.total).toBe(1);
    expect(blockedRes.body.items[0].id).toBe(sub2Id);
    expect(blockedRes.body.items[0].status).toBe('blocked');

    // Complete sub1 with a JSON result -> sub2 automatically unblocks to pending
    await testApp
      .request()
      .patch(`/api/v1/tasks/${sub1Id}`)
      .send({
        status: 'completed',
        result: { tables: ['tasks', 'task_dependencies'] },
      })
      .expect(200);

    const sub2AfterRes = await testApp
      .request()
      .get(`/api/v1/tasks/${sub2Id}`)
      .expect(200);
    expect(sub2AfterRes.body.status).toBe('pending');
    expect(sub2AfterRes.body.unmetDependencyCount).toBe(0);

    // GET /tasks/:taskId/result
    const resultRes = await testApp
      .request()
      .get(`/api/v1/tasks/${sub1Id}/result`)
      .expect(200);
    expect(resultRes.body).toMatchObject({
      taskId: sub1Id,
      status: 'completed',
      available: true,
      result: { tables: ['tasks', 'task_dependencies'] },
      errorMessage: null,
    });

    // Reject oversized result > 64 KiB with 400 TASK_RESULT_TOO_LARGE
    const oversizeRes = await testApp
      .request()
      .patch(`/api/v1/tasks/${sub2Id}`)
      .send({ result: { blob: 'a'.repeat(MAX_TASK_RESULT_BYTES + 10) } })
      .expect(400);
    expect(oversizeRes.body.code).toBe('TASK_RESULT_TOO_LARGE');

    // Deleting root cascades subtasks and leaves no dangling task_dependencies rows
    await testApp.request().delete(`/api/v1/tasks/${rootId}`).expect(204);
    await testApp.request().get(`/api/v1/tasks/${sub1Id}`).expect(404);
    await testApp.request().get(`/api/v1/tasks/${sub2Id}`).expect(404);

    const danglingDeps = testApp.db.get<{ cnt: number }>(
      'SELECT COUNT(*) AS cnt FROM task_dependencies',
    );
    expect(danglingDeps?.cnt).toBe(0);
  });

  it('refuses direct and transitive dependency cycles and parent cycles with domain code and path', async () => {
    const a = (
      await testApp.request().post('/api/v1/tasks').send({ title: 'Task A' })
    ).body.id as string;
    const b = (
      await testApp.request().post('/api/v1/tasks').send({ title: 'Task B' })
    ).body.id as string;
    const c = (
      await testApp.request().post('/api/v1/tasks').send({ title: 'Task C' })
    ).body.id as string;

    // Direct self-dependency
    const selfCycle = await testApp
      .request()
      .put(`/api/v1/tasks/${a}/dependencies`)
      .send({ dependsOnTaskIds: [a] })
      .expect(422);
    expect(selfCycle.body.code).toBe('TASK_DEPENDENCY_CYCLE');
    expect(selfCycle.body.message).toContain(`${a} -> ${a}`);

    // Build A -> B -> C
    await testApp
      .request()
      .put(`/api/v1/tasks/${a}/dependencies`)
      .send({ dependsOnTaskIds: [b] })
      .expect(200);
    await testApp
      .request()
      .put(`/api/v1/tasks/${b}/dependencies`)
      .send({ dependsOnTaskIds: [c] })
      .expect(200);

    // Transitive cycle C -> A
    const transitiveCycle = await testApp
      .request()
      .put(`/api/v1/tasks/${c}/dependencies`)
      .send({ dependsOnTaskIds: [a] })
      .expect(422);
    expect(transitiveCycle.body.code).toBe('TASK_DEPENDENCY_CYCLE');
    expect(transitiveCycle.body.message).toContain(
      `${c} -> ${a} -> ${b} -> ${c}`,
    );

    // Parent hierarchy cycle: A -> parent of B -> parent of C; reparenting A under C must fail
    await testApp
      .request()
      .patch(`/api/v1/tasks/${b}`)
      .send({ parentTaskId: a })
      .expect(200);
    await testApp
      .request()
      .patch(`/api/v1/tasks/${c}`)
      .send({ parentTaskId: b })
      .expect(200);

    const parentCycle = await testApp
      .request()
      .patch(`/api/v1/tasks/${a}`)
      .send({ parentTaskId: c })
      .expect(422);
    expect(parentCycle.body.code).toBe('TASK_PARENT_CYCLE');
    expect(parentCycle.body.message).toContain(a);
    expect(parentCycle.body.message).toContain(c);
  });

  it('enforces depth and breadth caps with 422 naming the exceeded limit', async () => {
    // 1. Depth cap: root (depth 0) -> depth 1 -> ... -> depth DEFAULT_MAX_TASK_DEPTH
    let currentParentId = (
      await testApp
        .request()
        .post('/api/v1/tasks')
        .send({ title: 'Depth Root' })
        .expect(201)
    ).body.id as string;

    for (let depth = 1; depth <= DEFAULT_MAX_TASK_DEPTH; depth++) {
      const res = await testApp
        .request()
        .post(`/api/v1/tasks/${currentParentId}/subtasks`)
        .send({ title: `Depth ${depth}` })
        .expect(201);
      currentParentId = res.body.id as string;
    }

    // Next level exceeds DEFAULT_MAX_TASK_DEPTH
    const depthOverflow = await testApp
      .request()
      .post(`/api/v1/tasks/${currentParentId}/subtasks`)
      .send({ title: 'Too Deep' })
      .expect(422);
    expect(depthOverflow.body.code).toBe('TASK_DEPTH_LIMIT_EXCEEDED');
    expect(depthOverflow.body.message).toContain(
      String(DEFAULT_MAX_TASK_DEPTH),
    );

    // 2. Breadth cap: DEFAULT_MAX_TASK_CHILDREN direct children allowed, next fails with 422
    const wideParentId = (
      await testApp
        .request()
        .post('/api/v1/tasks')
        .send({ title: 'Wide Parent' })
        .expect(201)
    ).body.id as string;

    for (let i = 1; i <= DEFAULT_MAX_TASK_CHILDREN; i++) {
      await testApp
        .request()
        .post(`/api/v1/tasks/${wideParentId}/subtasks`)
        .send({ title: `Child ${i}` })
        .expect(201);
    }

    const breadthOverflow = await testApp
      .request()
      .post(`/api/v1/tasks/${wideParentId}/subtasks`)
      .send({ title: 'One Too Many' })
      .expect(422);
    expect(breadthOverflow.body.code).toBe('TASK_BREADTH_LIMIT_EXCEEDED');
    expect(breadthOverflow.body.message).toContain(
      String(DEFAULT_MAX_TASK_CHILDREN),
    );
  });

  it('validates malformed IDs (400), unknown resources (404), and derived status writes (422)', async () => {
    await testApp.request().get('/api/v1/tasks/not-a-uuid').expect(400);
    await testApp.request().get(`/api/v1/tasks/${newId()}`).expect(404);
    await testApp.request().get(`/api/v1/runs/${newId()}/tasks`).expect(404);

    const taskId = (
      await testApp.request().post('/api/v1/tasks').send({ title: 'Probe' })
    ).body.id as string;

    const blockedWrite = await testApp
      .request()
      .patch(`/api/v1/tasks/${taskId}`)
      .send({ status: 'blocked' })
      .expect(422);
    expect(blockedWrite.body.code).toBe('DERIVED_STATUS_NOT_WRITABLE');
  });
});
