import {
  BadRequestException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { newId } from '../../common/persistence/identifiers.js';
import { nowIso } from '../../common/persistence/timestamps.js';
import { DatabaseService } from '../../database/database.service.js';
import { TasksService } from './tasks.service.js';
import { MAX_TASK_RESULT_BYTES } from './tasks.types.js';

describe('TasksService', () => {
  let db: DatabaseService;
  let service: TasksService;
  let agentAId: string;
  let agentBId: string;
  let runId: string;

  beforeEach(() => {
    db = new DatabaseService();
    db.connect(':memory:');
    service = new TasksService(db, undefined, {
      maxTaskDepth: 3,
      maxTaskChildren: 3,
    });

    const now = nowIso();
    agentAId = newId();
    agentBId = newId();
    runId = newId();

    db.run(
      `INSERT INTO agents (id, name, created_at, updated_at)
       VALUES (?, 'Planner', ?, ?)`,
      [agentAId, now, now],
    );
    db.run(
      `INSERT INTO agents (id, name, created_at, updated_at)
       VALUES (?, 'Worker', ?, ?)`,
      [agentBId, now, now],
    );
    db.run(
      `INSERT INTO runs (id, target_type, target_id, status, input, created_at, updated_at)
       VALUES (?, 'agent', ?, 'running', '{"instruction":"Plan work"}', ?, ?)`,
      [runId, agentAId, now, now],
    );
  });

  afterEach(() => {
    db.close();
  });

  it('creates, reads, lists, filters, updates, and deletes tasks with derived blocked status', () => {
    const tA = service.create({
      title: 'Step A',
      description: 'Foundational work',
      runId,
      assignedAgentId: agentAId,
      createdByAgentId: agentAId,
    });
    const tB = service.create({
      title: 'Step B',
      runId,
      assignedAgentId: agentBId,
    });
    const tStandalone = service.create({
      title: 'Backlog item',
    });

    expect(tA.status).toBe('pending');
    expect(tA.runId).toBe(runId);
    expect(tStandalone.runId).toBeNull();

    // B depends on A -> B becomes effectively blocked while A is not completed
    service.setDependencies(tB.id, { dependsOnTaskIds: [tA.id] });
    const bAfterDep = service.findOne(tB.id);
    expect(bAfterDep.status).toBe('blocked');
    expect(bAfterDep.dependencyCount).toBe(1);
    expect(bAfterDep.unmetDependencyCount).toBe(1);

    // Filtering by status=blocked vs status=pending agrees with derived status
    const blocked = service.findAll({ status: 'blocked' });
    expect(blocked.items.map((t) => t.id)).toEqual([tB.id]);

    const pending = service.findAll({ status: 'pending' });
    expect(pending.items.map((t) => t.id).sort()).toEqual(
      [tA.id, tStandalone.id].sort(),
    );

    // Direct write to derived 'blocked' status is rejected
    expect(() => service.update(tA.id, { status: 'blocked' })).toThrowError(
      UnprocessableEntityException,
    );

    // Completing A automatically unblocks B
    service.update(tA.id, {
      status: 'completed',
      result: { summary: 'A finished' },
    });
    const bAfterComplete = service.findOne(tB.id);
    expect(bAfterComplete.status).toBe('pending');
    expect(bAfterComplete.unmetDependencyCount).toBe(0);

    // Result projection
    expect(service.getResult(tA.id)).toMatchObject({
      taskId: tA.id,
      status: 'completed',
      available: true,
      result: { summary: 'A finished' },
      errorMessage: null,
    });

    // Filtering by runId and null runId
    expect(service.findByRun(runId).total).toBe(2);
    expect(service.findAll({ runId: 'null' }).items.map((t) => t.id)).toEqual([
      tStandalone.id,
    ]);
  });

  it('rejects direct and transitive dependency cycles with domain code and offending path', () => {
    const a = service.create({ title: 'A' });
    const b = service.create({ title: 'B' });
    const c = service.create({ title: 'C' });

    // Direct self-loop A -> A
    try {
      service.setDependencies(a.id, { dependsOnTaskIds: [a.id] });
      expect.unreachable('Expected self-loop cycle error');
    } catch (err) {
      expect(err).toBeInstanceOf(UnprocessableEntityException);
      const body = (err as UnprocessableEntityException).getResponse() as {
        code: string;
        message: string;
      };
      expect(body.code).toBe('TASK_DEPENDENCY_CYCLE');
      expect(body.message).toContain(`${a.id} -> ${a.id}`);
    }

    // Valid chain: A -> B -> C
    service.setDependencies(a.id, { dependsOnTaskIds: [b.id] });
    service.setDependencies(b.id, { dependsOnTaskIds: [c.id] });

    // Transitive cycle: C -> A closes C -> A -> B -> C
    try {
      service.setDependencies(c.id, { dependsOnTaskIds: [a.id] });
      expect.unreachable('Expected transitive cycle error');
    } catch (err) {
      expect(err).toBeInstanceOf(UnprocessableEntityException);
      const body = (err as UnprocessableEntityException).getResponse() as {
        code: string;
        message: string;
      };
      expect(body.code).toBe('TASK_DEPENDENCY_CYCLE');
      expect(body.message).toContain(
        `${c.id} -> ${a.id} -> ${b.id} -> ${c.id}`,
      );
    }

    // Existing dependencies remain untouched after rollback
    expect(service.listDependencies(c.id).total).toBe(0);
  });

  it('rejects parent_task_id cycles and enforces configurable depth and breadth caps', () => {
    const root = service.create({ title: 'Root', runId });
    const d1 = service.createSubtask(root.id, { title: 'Depth 1' });
    // Inherits parent's runId
    expect(d1.runId).toBe(runId);

    const d2 = service.createSubtask(d1.id, { title: 'Depth 2' });
    const d3 = service.createSubtask(d2.id, { title: 'Depth 3' });

    // Depth 4 exceeds maxTaskDepth=3
    try {
      service.createSubtask(d3.id, { title: 'Depth 4' });
      expect.unreachable('Expected depth limit error');
    } catch (err) {
      expect(err).toBeInstanceOf(UnprocessableEntityException);
      const body = (err as UnprocessableEntityException).getResponse() as {
        code: string;
        message: string;
      };
      expect(body.code).toBe('TASK_DEPTH_LIMIT_EXCEEDED');
      expect(body.message).toContain('3');
    }

    // Reparenting root under d2 closes a parent cycle
    try {
      service.update(root.id, { parentTaskId: d2.id });
      expect.unreachable('Expected parent cycle error');
    } catch (err) {
      expect(err).toBeInstanceOf(UnprocessableEntityException);
      const body = (err as UnprocessableEntityException).getResponse() as {
        code: string;
        message: string;
      };
      expect(body.code).toBe('TASK_PARENT_CYCLE');
      expect(body.message).toContain(root.id);
      expect(body.message).toContain(d2.id);
    }

    // Breadth cap: maxTaskChildren=3 on a parent
    const hub = service.create({ title: 'Hub' });
    service.createSubtask(hub.id, { title: 'Child 1' });
    service.createSubtask(hub.id, { title: 'Child 2' });
    service.createSubtask(hub.id, { title: 'Child 3' });

    try {
      service.createSubtask(hub.id, { title: 'Child 4' });
      expect.unreachable('Expected breadth limit error');
    } catch (err) {
      expect(err).toBeInstanceOf(UnprocessableEntityException);
      const body = (err as UnprocessableEntityException).getResponse() as {
        code: string;
        message: string;
      };
      expect(body.code).toBe('TASK_BREADTH_LIMIT_EXCEEDED');
      expect(body.message).toContain('3');
    }
  });

  it('cascades deletion to subtasks and leaves no dangling dependency rows', () => {
    const parent = service.create({ title: 'Parent' });
    const child = service.createSubtask(parent.id, { title: 'Child' });
    const outside = service.create({ title: 'Outside' });

    service.setDependencies(outside.id, { dependsOnTaskIds: [child.id] });
    service.setDependencies(child.id, { dependsOnTaskIds: [parent.id] });

    service.remove(parent.id);

    expect(() => service.findOne(parent.id)).toThrowError(NotFoundException);
    expect(() => service.findOne(child.id)).toThrowError(NotFoundException);

    const remainingDeps = db.get<{ cnt: number }>(
      'SELECT COUNT(*) AS cnt FROM task_dependencies',
    );
    expect(remainingDeps?.cnt).toBe(0);

    // Outside task survives and is now unblocked
    const outsideAfter = service.findOne(outside.id);
    expect(outsideAfter.status).toBe('pending');
    expect(outsideAfter.dependencyCount).toBe(0);
  });

  it('enforces the 64 KiB size cap on task result JSON', () => {
    const oversized = { payload: 'x'.repeat(MAX_TASK_RESULT_BYTES + 1) };
    expect(() =>
      service.create({ title: 'Too big', result: oversized }),
    ).toThrowError(BadRequestException);
  });
});
