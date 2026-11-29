import { TestBed } from '@angular/core/testing';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { AgentsService } from '../api/agents.service';
import type { Agent } from '../api/agents.models';
import { CapabilitiesService } from '../platform/capabilities.service';
import { AgentRosterService } from './agent-roster.service';

function setup() {
  TestBed.resetTestingModule();
  const list = vi.fn();
  TestBed.configureTestingModule({
    providers: [
      { provide: AgentsService, useValue: { list } },
      { provide: CapabilitiesService, useValue: {} },
    ],
  });
  return { roster: TestBed.inject(AgentRosterService), list };
}

describe('AgentRosterService', () => {
  it.each([0, 100, 105])('retains the API total of %i', (total) => {
    const { roster, list } = setup();
    const items = Array.from({ length: Math.min(total, 100) }, (_, i) => ({
      id: String(i),
    })) as Agent[];
    list.mockReturnValue(of({ items, total, limit: 100, offset: 0 }));
    roster.refresh();
    expect(roster.total()).toBe(total);
    expect(roster.agents()).toHaveLength(items.length);
    expect(roster.truncated()).toBe(total > 100);
    expect(list).toHaveBeenCalledWith({ limit: 100, sort: 'name', order: 'asc' });
  });

  it('clears the total when refresh fails', () => {
    const { roster, list } = setup();
    list.mockReturnValueOnce(of({ items: [], total: 105, limit: 100, offset: 0 }));
    roster.refresh();
    list.mockReturnValueOnce(throwError(() => new Error('failed')));
    roster.refresh();
    expect(roster.total()).toBe(0);
    expect(roster.truncated()).toBe(false);
    expect(roster.loading()).toBe(false);
  });
});
