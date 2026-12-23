import { NotFoundException } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { newId } from '../../common/persistence/identifiers.js';
import { nowIso } from '../../common/persistence/timestamps.js';
import { DatabaseService } from '../../database/database.service.js';
import { RunEventsService } from './run-events.service.js';
import { RunInspectionService } from './run-inspection.service.js';
import { RunLifecycleService } from './run-lifecycle.service.js';
import { RunStepsService } from './run-steps.service.js';

describe('RunStepsService & RunInspectionService', () => {
  let db: DatabaseService;
  let eventsService: RunEventsService;
  let lifecycle: RunLifecycleService;
  let stepsService: RunStepsService;
  let inspection: RunInspectionService;

  let providerId: string;
  let modelAId: string;
  let modelBId: string;
  let agentAId: string;
  let agentBId: string;
  let teamId: string;
  let chatId: string;

  beforeEach(() => {
    db = new DatabaseService();
    db.connect(':memory:');
    eventsService = new RunEventsService(db);
    lifecycle = new RunLifecycleService(db, eventsService);
    stepsService = new RunStepsService(db);
    inspection = new RunInspectionService(db);

    const now = nowIso();
    providerId = newId();
    modelAId = newId();
    modelBId = newId();
    agentAId = newId();
    agentBId = newId();
    teamId = newId();
    chatId = newId();

    db.run(
      `INSERT INTO providers (id, name, kind, is_local, enabled, created_at, updated_at)
       VALUES (?, 'OpenAI', 'openai', 0, 1, ?, ?)`,
      [providerId, now, now],
    );
    db.run(
      `INSERT INTO models (id, provider_id, model_identifier, display_name, source, enabled, created_at, updated_at)
       VALUES (?, ?, 'gpt-4o', 'GPT-4o', 'manual', 1, ?, ?)`,
      [modelAId, providerId, now, now],
    );
    db.run(
      `INSERT INTO models (id, provider_id, model_identifier, display_name, source, enabled, created_at, updated_at)
       VALUES (?, ?, 'gpt-4o-mini', 'GPT-4o Mini', 'manual', 1, ?, ?)`,
      [modelBId, providerId, now, now],
    );
    db.run(
      `INSERT INTO agents (id, name, model_id, created_at, updated_at)
       VALUES (?, 'Architect', ?, ?, ?)`,
      [agentAId, modelAId, now, now],
    );
    db.run(
      `INSERT INTO agents (id, name, model_id, created_at, updated_at)
       VALUES (?, 'Reviewer', ?, ?, ?)`,
      [agentBId, modelBId, now, now],
    );
    db.run(
      `INSERT INTO teams (id, name, strategy, max_turns_per_interaction, created_at, updated_at)
       VALUES (?, 'Core Team', 'sequential', 5, ?, ?)`,
      [teamId, now, now],
    );
    db.run(
      `INSERT INTO team_members (team_id, agent_id, role, position, is_coordinator, created_at)
       VALUES (?, ?, 'architect', 0, 1, ?)`,
      [teamId, agentAId, now],
    );
    db.run(
      `INSERT INTO team_members (team_id, agent_id, role, position, is_coordinator, created_at)
       VALUES (?, ?, 'reviewer', 1, 0, ?)`,
      [teamId, agentBId, now],
    );
    db.run(
      `INSERT INTO chats (id, title, team_id, created_at, updated_at)
       VALUES (?, 'Design Chat', ?, ?, ?)`,
      [chatId, teamId, now, now],
    );
  });

  afterEach(() => {
    eventsService.onModuleDestroy();
    db.close();
  });

  it('records nested steps in order, filters them, and never fails a run when a step write throws', () => {
    const run = lifecycle.openRunning({
      target: { type: 'team', id: teamId },
      chatId,
      input: { instruction: 'Review design' },
    });

    const root = stepsService.startStep({
      runId: run.id,
      type: 'delegation',
      agentId: agentAId,
      startedAt: '2026-12-23T10:00:00.000Z',
      summary: { delegatedTo: agentBId },
    });
    const child = stepsService.startStep({
      runId: run.id,
      parentStepId: root!.id,
      type: 'completion',
      agentId: agentBId,
      modelId: modelBId,
      startedAt: '2026-12-23T10:00:01.000Z',
    });
    stepsService.completeStep(child!.id, {
      status: 'succeeded',
      endedAt: '2026-12-23T10:00:02.500Z',
      inputTokens: 120,
      outputTokens: 80,
      costUsd: null,
      summary: { finishReason: 'stop' },
    });
    stepsService.completeStep(root!.id, {
      status: 'succeeded',
      endedAt: '2026-12-23T10:00:03.000Z',
    });

    // Flat ordered list preserving parentStepId
    const page = inspection.listSteps(run.id);
    expect(page.total).toBe(2);
    expect(page.items.map((s) => s.sequence)).toEqual([1, 2]);
    expect(page.items[0].parentStepId).toBeNull();
    expect(page.items[0].durationMs).toBe(3000);
    expect(page.items[1].parentStepId).toBe(root!.id);
    expect(page.items[1].durationMs).toBe(1500);
    expect(page.items[1].totalTokens).toBe(200);

    // Filter root steps via parentStepId='null'
    const roots = inspection.listSteps(run.id, { parentStepId: 'null' });
    expect(roots.total).toBe(1);
    expect(roots.items[0].id).toBe(root!.id);

    // Retrieve single step
    const fetched = inspection.getStep(run.id, child!.id);
    expect(fetched.id).toBe(child!.id);
    expect(fetched.summary).toEqual({ finishReason: 'stop' });

    // Unknown step throws 404
    expect(() => inspection.getStep(run.id, newId())).toThrowError(
      NotFoundException,
    );

    // Non-fatal guarantee: trigger forces run_steps inserts to fail
    db.exec(`
      CREATE TRIGGER fail_run_steps_insert
      BEFORE INSERT ON run_steps
      BEGIN
        SELECT RAISE(ABORT, 'simulated run_steps failure');
      END;
    `);
    const failedStep = stepsService.startStep({
      runId: run.id,
      type: 'completion',
      agentId: agentAId,
    });
    expect(failedStep).toBeNull();

    // Run still completes cleanly
    lifecycle.completeRun(run.id);
    const runRow = db.get<{ status: string }>(
      'SELECT status FROM runs WHERE id = ?',
      [run.id],
    );
    expect(runRow?.status).toBe('succeeded');
  });

  it('honestly distinguishes none, unknown, partial, and known cost in getUsage()', () => {
    const runEmpty = lifecycle.openRunning({
      target: { type: 'agent', id: agentAId },
      input: { instruction: 'No calls yet' },
    });
    const emptyUsage = inspection.getUsage(runEmpty.id);
    expect(emptyUsage.totals).toEqual({
      inputTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      costUsd: 0,
      costStatus: 'none',
      eventCount: 0,
      pricedEventCount: 0,
      unknownCostEventCount: 0,
      unknownTokensEventCount: 0,
    });
    expect(emptyUsage.byAgent).toEqual([]);
    expect(emptyUsage.byModel).toEqual([]);

    const runUnknown = lifecycle.openRunning({
      target: { type: 'team', id: teamId },
      chatId,
      input: { instruction: 'Unpriced run' },
    });
    const now = nowIso();
    db.run(
      `INSERT INTO usage_events (id, occurred_at, event_type, agent_id, provider_id, model_id, chat_id, run_id, input_tokens, output_tokens, cost_usd)
       VALUES (?, ?, 'chat_completion', ?, ?, ?, ?, ?, 100, 40, NULL)`,
      [newId(), now, agentAId, providerId, modelAId, chatId, runUnknown.id],
    );
    db.run(
      `INSERT INTO usage_events (id, occurred_at, event_type, agent_id, provider_id, model_id, chat_id, run_id, input_tokens, output_tokens, cost_usd)
       VALUES (?, ?, 'chat_completion', ?, ?, ?, ?, ?, 150, 60, NULL)`,
      [newId(), now, agentBId, providerId, modelBId, chatId, runUnknown.id],
    );

    const unknownUsage = inspection.getUsage(runUnknown.id);
    expect(unknownUsage.totals.costUsd).toBeNull();
    expect(unknownUsage.totals.costStatus).toBe('unknown');
    expect(unknownUsage.totals.unknownCostEventCount).toBe(2);
    expect(unknownUsage.totals.inputTokens).toBe(250);
    expect(unknownUsage.totals.outputTokens).toBe(100);
    expect(unknownUsage.totals.totalTokens).toBe(350);
    expect(unknownUsage.byAgent).toHaveLength(2);
    expect(unknownUsage.byModel).toHaveLength(2);
    expect(unknownUsage.byAgent.every((a) => a.costUsd === null)).toBe(true);
    expect(unknownUsage.byAgent.every((a) => a.costStatus === 'unknown')).toBe(
      true,
    );

    // Add one priced event to make the run partially priced
    db.run(
      `INSERT INTO usage_events (id, occurred_at, event_type, agent_id, provider_id, model_id, chat_id, run_id, input_tokens, output_tokens, cost_usd)
       VALUES (?, ?, 'chat_completion', ?, ?, ?, ?, ?, 50, 25, 0.0045)`,
      [newId(), now, agentAId, providerId, modelAId, chatId, runUnknown.id],
    );
    const partialUsage = inspection.getUsage(runUnknown.id);
    expect(partialUsage.totals.costUsd).toBe(0.0045);
    expect(partialUsage.totals.costStatus).toBe('partial');
    expect(partialUsage.totals.pricedEventCount).toBe(1);
    expect(partialUsage.totals.unknownCostEventCount).toBe(2);

    // Fully priced run (including explicit 0.0 local cost)
    const runKnown = lifecycle.openRunning({
      target: { type: 'agent', id: agentAId },
      input: { instruction: 'Priced run' },
    });
    db.run(
      `INSERT INTO usage_events (id, occurred_at, event_type, agent_id, provider_id, model_id, run_id, input_tokens, output_tokens, cost_usd)
       VALUES (?, ?, 'chat_completion', ?, ?, ?, ?, 10, 5, 0.0012)`,
      [newId(), now, agentAId, providerId, modelAId, runKnown.id],
    );
    db.run(
      `INSERT INTO usage_events (id, occurred_at, event_type, agent_id, provider_id, model_id, run_id, input_tokens, output_tokens, cost_usd)
       VALUES (?, ?, 'chat_completion', ?, ?, ?, ?, 20, 10, 0.0)`,
      [newId(), now, agentAId, providerId, modelAId, runKnown.id],
    );
    const knownUsage = inspection.getUsage(runKnown.id);
    expect(knownUsage.totals.costUsd).toBe(0.0012);
    expect(knownUsage.totals.costStatus).toBe('known');
    expect(knownUsage.totals.pricedEventCount).toBe(2);
    expect(knownUsage.totals.unknownCostEventCount).toBe(0);
  });

  it('lists participants with roles/tokens, builds compact results, and preserves artifacts on run deletion', () => {
    const run = lifecycle.openRunning({
      target: { type: 'team', id: teamId },
      chatId,
      input: { instruction: 'Ship report', operation: 'completion' },
    });
    const now = nowIso();

    const msg1Id = newId();
    const msg2Id = newId();
    db.run(
      `INSERT INTO messages (id, chat_id, sequence, role, agent_id, content, status, created_at)
       VALUES (?, ?, 1, 'assistant', ?, 'Draft from Architect', 'complete', ?)`,
      [msg1Id, chatId, agentAId, now],
    );
    db.run(
      `INSERT INTO messages (id, chat_id, sequence, role, agent_id, content, status, created_at)
       VALUES (?, ?, 2, 'assistant', ?, 'Final sign-off from Reviewer', 'complete', ?)`,
      [msg2Id, chatId, agentBId, now],
    );

    const step1 = stepsService.startStep({
      runId: run.id,
      type: 'completion',
      agentId: agentAId,
      modelId: modelAId,
    });
    stepsService.completeStep(step1!.id, {
      status: 'succeeded',
      inputTokens: 100,
      outputTokens: 30,
      summary: { messageId: msg1Id },
    });

    const step2 = stepsService.startStep({
      runId: run.id,
      type: 'completion',
      agentId: agentBId,
      modelId: modelBId,
    });
    stepsService.completeStep(step2!.id, {
      status: 'succeeded',
      inputTokens: 140,
      outputTokens: 50,
      summary: { messageId: msg2Id },
    });

    const artifactId = newId();
    db.run(
      `INSERT INTO artifacts (id, chat_id, agent_id, run_id, title, type, content, version, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'Architecture Summary', 'document', '# Summary', 1, ?, ?)`,
      [artifactId, chatId, agentBId, run.id, now, now],
    );

    lifecycle.completeRun(run.id);

    // Participants
    const participants = inspection.listParticipants(run.id);
    expect(participants.total).toBe(2);
    expect(participants.items[0]).toMatchObject({
      agentId: agentAId,
      agentName: 'Architect',
      role: 'architect',
      stepCount: 1,
      completedStepCount: 1,
      failedStepCount: 0,
      stepTypes: ['completion'],
      inputTokens: 100,
      outputTokens: 30,
      totalTokens: 130,
      firstStepSequence: 1,
    });
    expect(participants.items[1]).toMatchObject({
      agentId: agentBId,
      agentName: 'Reviewer',
      role: 'reviewer',
      stepCount: 1,
      totalTokens: 190,
      firstStepSequence: 2,
    });

    // Result (compact final answer + ordered messageIds + artifactIds)
    const result = inspection.getResult(run.id);
    expect(result).toMatchObject({
      runId: run.id,
      status: 'succeeded',
      target: { type: 'team', id: teamId },
      operation: 'completion',
      chatId,
      available: true,
      output: 'Final sign-off from Reviewer',
      outputMessageId: msg2Id,
      messageIds: [msg1Id, msg2Id],
      artifactIds: [artifactId],
      errorCode: null,
      errorMessage: null,
    });

    // Artifacts for run (content omitted in list)
    const artifactsPage = inspection.listArtifacts(run.id);
    expect(artifactsPage.total).toBe(1);
    expect(artifactsPage.items[0].id).toBe(artifactId);
    expect(artifactsPage.items[0].runId).toBe(run.id);
    expect(artifactsPage.items[0]).not.toHaveProperty('content');

    // Deleting the run cascades run_steps but preserves the artifact with run_id = NULL
    db.run('DELETE FROM runs WHERE id = ?', [run.id]);
    const remainingSteps = db.get<{ cnt: number }>(
      'SELECT COUNT(*) AS cnt FROM run_steps WHERE run_id = ?',
      [run.id],
    );
    expect(remainingSteps?.cnt).toBe(0);

    const survivingArtifact = db.get<{ id: string; run_id: string | null }>(
      'SELECT id, run_id FROM artifacts WHERE id = ?',
      [artifactId],
    );
    expect(survivingArtifact).toEqual({ id: artifactId, run_id: null });
  });
});
