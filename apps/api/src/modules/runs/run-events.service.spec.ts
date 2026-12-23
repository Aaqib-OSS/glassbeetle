import {
  BadRequestException,
  type MessageEvent,
  NotFoundException,
} from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { newId } from '../../common/persistence/identifiers.js';
import { nowIso } from '../../common/persistence/timestamps.js';
import { DatabaseService } from '../../database/database.service.js';
import type { RunEventDto } from './dto/run-event.dto.js';
import { RunEventsService } from './run-events.service.js';
import { RunLifecycleService } from './run-lifecycle.service.js';

describe('RunEventsService', () => {
  let db: DatabaseService;
  let eventsService: RunEventsService;
  let lifecycleService: RunLifecycleService;
  let agentId: string;

  beforeEach(() => {
    db = new DatabaseService();
    db.connect(':memory:');

    eventsService = new RunEventsService(db);
    lifecycleService = new RunLifecycleService(db, eventsService);

    agentId = newId();
    const now = nowIso();
    db.run(
      'INSERT INTO agents (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)',
      [agentId, 'Events Agent', now, now],
    );
  });

  afterEach(() => {
    eventsService.onModuleDestroy();
    db.close();
  });

  function openTestRun() {
    return lifecycleService.openRunning({
      target: { type: 'agent', id: agentId },
      input: { instruction: 'Emit events' },
    });
  }

  it('appends monotonically sequenced events and replays them in order for a finished run', () => {
    const run = openTestRun(); // sequence 1: run.started
    eventsService.append(run.id, 'agent.started', { agentId });
    eventsService.append(run.id, 'message.created', { messageId: 'm1' });
    eventsService.append(run.id, 'agent.completed', { agentId });
    lifecycleService.completeRun(run.id); // sequence 5: run.completed

    const received: MessageEvent[] = [];
    let completed = false;

    const sub = eventsService.streamRunEvents(run.id).subscribe({
      next: (evt) => received.push(evt),
      complete: () => {
        completed = true;
      },
    });
    sub.unsubscribe();

    expect(completed).toBe(true);
    expect(received.map((e) => [e.id, e.type])).toEqual([
      ['1', 'run.started'],
      ['2', 'agent.started'],
      ['3', 'message.created'],
      ['4', 'agent.completed'],
      ['5', 'run.completed'],
    ]);
    expect((received[2].data as RunEventDto).payload).toEqual({
      messageId: 'm1',
    });
  });

  it('streams replay-then-follow mid-run without gaps or duplicates across the join seam', () => {
    const run = openTestRun(); // seq 1: run.started
    eventsService.append(run.id, 'agent.started', { agentId }); // seq 2

    // Simulate an event being emitted right while history is being listed (at the seam)
    const originalListForRun = eventsService.listForRun.bind(eventsService);
    let injectedAtSeam = false;
    vi.spyOn(eventsService, 'listForRun').mockImplementation((id, after) => {
      const history = originalListForRun(id, after);
      if (!injectedAtSeam) {
        injectedAtSeam = true;
        // Emitted after SQLite snapshot was read, before replay finished!
        eventsService.append(run.id, 'message.created', {
          messageId: 'm-seam',
        }); // seq 3
      }
      return history;
    });

    const received: MessageEvent[] = [];
    let completed = false;
    const sub = eventsService.streamRunEvents(run.id).subscribe({
      next: (evt) => received.push(evt),
      complete: () => {
        completed = true;
      },
    });

    // Still running after replay + seam drain
    expect(completed).toBe(false);
    expect(received.map((e) => [e.id, e.type])).toEqual([
      ['1', 'run.started'],
      ['2', 'agent.started'],
      ['3', 'message.created'],
    ]);

    // Live events follow and terminal event completes the stream
    eventsService.append(run.id, 'agent.completed', { agentId }); // seq 4
    lifecycleService.completeRun(run.id); // seq 5

    expect(completed).toBe(true);
    expect(received.map((e) => [e.id, e.type])).toEqual([
      ['1', 'run.started'],
      ['2', 'agent.started'],
      ['3', 'message.created'],
      ['4', 'agent.completed'],
      ['5', 'run.completed'],
    ]);
    sub.unsubscribe();
  });

  it('honours ?after and Last-Event-ID so a resumed connection continues without gaps or duplicates', () => {
    const run = openTestRun(); // seq 1
    eventsService.append(run.id, 'agent.started', { agentId }); // seq 2
    eventsService.append(run.id, 'message.created', { messageId: 'm1' }); // seq 3
    eventsService.append(run.id, 'agent.completed', { agentId }); // seq 4
    lifecycleService.completeRun(run.id); // seq 5

    const fromAfter: MessageEvent[] = [];
    eventsService
      .streamRunEvents(run.id, { after: 2 })
      .subscribe((e) => fromAfter.push(e))
      .unsubscribe();
    expect(fromAfter.map((e) => e.id)).toEqual(['3', '4', '5']);

    // When both ?after=1 and Last-Event-ID: 3 are supplied, max() resumes strictly after 3
    const fromHeader: MessageEvent[] = [];
    eventsService
      .streamRunEvents(run.id, { after: 1, lastEventId: '3' })
      .subscribe((e) => fromHeader.push(e))
      .unsubscribe();
    expect(fromHeader.map((e) => e.id)).toEqual(['4', '5']);
  });

  it('fans out live events to two concurrent watchers on the same run', () => {
    const run = openTestRun(); // seq 1

    const watcherA: MessageEvent[] = [];
    const watcherB: MessageEvent[] = [];

    const subA = eventsService
      .streamRunEvents(run.id)
      .subscribe((e) => watcherA.push(e));
    const subB = eventsService
      .streamRunEvents(run.id)
      .subscribe((e) => watcherB.push(e));

    eventsService.append(run.id, 'agent.started', { agentId }); // seq 2
    eventsService.append(run.id, 'message.created', { messageId: 'm1' }); // seq 3
    lifecycleService.completeRun(run.id); // seq 4

    expect(watcherA.map((e) => [e.id, e.type])).toEqual([
      ['1', 'run.started'],
      ['2', 'agent.started'],
      ['3', 'message.created'],
      ['4', 'run.completed'],
    ]);
    expect(watcherB.map((e) => [e.id, e.type])).toEqual(
      watcherA.map((e) => [e.id, e.type]),
    );

    subA.unsubscribe();
    subB.unsubscribe();
  });

  it('never fails or rolls back the run when an event insert throws', () => {
    // Force every INSERT into run_events to fail at the SQLite level
    db.exec(`
      CREATE TRIGGER fail_run_events_insert
      BEFORE INSERT ON run_events
      BEGIN
        SELECT RAISE(ABORT, 'simulated run_events failure');
      END;
    `);

    const run = openTestRun();
    expect(run.status).toBe('running');

    const failedAppend = eventsService.append(run.id, 'agent.started', {
      agentId,
    });
    expect(failedAppend).toBeNull();

    lifecycleService.completeRun(run.id);
    const persisted = lifecycleService.getRowOrThrow(run.id);
    expect(persisted.status).toBe('succeeded');
    expect(eventsService.listForRun(run.id)).toEqual([]);
  });

  it('cascades deletion of run_events when the owning run is deleted', () => {
    const run = openTestRun();
    eventsService.append(run.id, 'agent.started', { agentId });
    lifecycleService.completeRun(run.id);
    expect(eventsService.listForRun(run.id)).toHaveLength(3);

    db.run('DELETE FROM runs WHERE id = ?', [run.id]);
    expect(eventsService.listForRun(run.id)).toEqual([]);
  });

  it('validates unknown runId (404) and malformed Last-Event-ID (400)', () => {
    expect(() => eventsService.streamRunEvents(newId())).toThrowError(
      NotFoundException,
    );

    const run = openTestRun();
    expect(() =>
      eventsService.streamRunEvents(run.id, { lastEventId: 'abc' }),
    ).toThrowError(BadRequestException);
    expect(() =>
      eventsService.streamWorkspaceEvents({ lastEventId: 'not-a-uuid' }),
    ).toThrowError(BadRequestException);
  });

  it('filters workspace-wide live events by type and runId and resumes via Last-Event-ID', () => {
    const runA = openTestRun();
    const runB = openTestRun();

    const filtered: MessageEvent[] = [];
    const sub = eventsService
      .streamWorkspaceEvents({ type: 'message.created', runId: runA.id })
      .subscribe((e) => filtered.push(e));

    eventsService.append(runA.id, 'agent.started', { agentId });
    eventsService.append(runB.id, 'message.created', { messageId: 'mB' });
    const evA = eventsService.append(runA.id, 'message.created', {
      messageId: 'mA',
    });

    expect(filtered).toHaveLength(1);
    expect((filtered[0].data as RunEventDto).id).toBe(evA?.id);
    sub.unsubscribe();

    // Global resume by UUIDv7 Last-Event-ID replays events created strictly after evA
    const afterEvA = eventsService.append(runB.id, 'agent.completed', {
      agentId,
    });
    const resumed: MessageEvent[] = [];
    const resumeSub = eventsService
      .streamWorkspaceEvents({ lastEventId: evA!.id })
      .subscribe((e) => resumed.push(e));

    expect(resumed.map((e) => (e.data as RunEventDto).id)).toEqual([
      afterEvA!.id,
    ]);
    resumeSub.unsubscribe();
  });
});
