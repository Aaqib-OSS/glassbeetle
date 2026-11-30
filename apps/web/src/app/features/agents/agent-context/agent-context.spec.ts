import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { of } from 'rxjs';

import type { Agent } from '../../../core/api/agents.models';
import { AgentMemoriesService, SharedMemoriesService } from '../../../core/api/memories.service';
import type { SystemPrompt } from '../../../core/api/system-prompts.models';
import { AgentContext } from './agent-context';

function createAgent(overrides: Partial<Agent> = {}): Agent {
  return {
    id: 'a1',
    name: 'Reviewer',
    personality: null,
    instructions: null,
    systemPromptId: null,
    modelId: null,
    temperature: null,
    maxTokens: null,
    modelParams: null,
    hasPicture: false,
    createdAt: '2026-10-01T08:00:00.000Z',
    updatedAt: '2026-10-02T08:00:00.000Z',
    ...overrides,
  };
}

function createPrompt(content: string): SystemPrompt {
  return {
    id: 'sp1',
    name: 'Base',
    content,
    createdAt: '2026-10-01T08:00:00.000Z',
    updatedAt: '2026-10-02T08:00:00.000Z',
  };
}

function setup(options: {
  agent?: Agent;
  systemPrompt?: SystemPrompt | null;
  sharedTotal?: number;
  privateTotal?: number;
}) {
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    imports: [AgentContext],
    providers: [
      provideRouter([]),
      {
        provide: SharedMemoriesService,
        useValue: {
          list: () => of({ items: [], total: options.sharedTotal ?? 0, limit: 4, offset: 0 }),
        },
      },
      {
        provide: AgentMemoriesService,
        useValue: {
          list: () => of({ items: [], total: options.privateTotal ?? 0, limit: 4, offset: 0 }),
        },
      },
    ],
  });

  const fixture = TestBed.createComponent(AgentContext);
  fixture.componentRef.setInput('agent', options.agent ?? createAgent());
  fixture.componentRef.setInput('systemPrompt', options.systemPrompt ?? null);
  fixture.detectChanges();

  const element = fixture.nativeElement as HTMLElement;
  const subtitles = Array.from(element.querySelectorAll('.panel__subtitle')).map((el) =>
    el.textContent?.trim(),
  );

  return { fixture, element, subtitles };
}

describe('AgentContext', () => {
  it('renders singular counts in panel subtitles', () => {
    const { subtitles } = setup({
      agent: createAgent({ personality: 'A', instructions: 'B' }),
      systemPrompt: createPrompt('X'),
      sharedTotal: 1,
      privateTotal: 1,
    });

    expect(subtitles).toContain('Base · 1 character');
    expect(subtitles).toContain('1 character');
    expect(subtitles).toContain('1 entry · every agent');
    expect(subtitles).toContain('1 entry · this agent only');
  });

  it('renders plural counts in panel subtitles', () => {
    const { subtitles } = setup({
      agent: createAgent({ personality: 'Calm', instructions: 'Be concise.' }),
      systemPrompt: createPrompt('Hello'),
      sharedTotal: 0,
      privateTotal: 3,
    });

    expect(subtitles).toContain('Base · 5 characters');
    expect(subtitles).toContain('4 characters');
    expect(subtitles).toContain('11 characters');
    expect(subtitles).toContain('0 entries · every agent');
    expect(subtitles).toContain('3 entries · this agent only');
  });
});
