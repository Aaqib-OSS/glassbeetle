import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { of } from 'rxjs';

import type { Agent } from '../../../core/api/agents.models';
import { AgentMemoriesService, SharedMemoriesService } from '../../../core/api/memories.service';
import type { SystemPrompt } from '../../../core/api/system-prompts.models';
import type { UserProfile } from '../../../core/api/user.models';
import { UserProfileService } from '../../../core/workspace/user-profile.service';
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
  /** The profile's Language field; null is a profile that has none set. */
  locale?: string | null;
}) {
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    imports: [AgentContext],
    providers: [
      provideRouter([]),
      {
        // Only the Language field matters here.
        provide: UserProfileService,
        useValue: { profile: () => ({ locale: options.locale ?? null }) as UserProfile },
      },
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
  const values = Array.from(element.querySelectorAll('.summary__value')).map((el) =>
    el.textContent?.trim(),
  );
  const labels = Array.from(element.querySelectorAll('.summary__label')).map((el) =>
    el.textContent?.trim().replace(/\s+/g, ' '),
  );

  return { fixture, element, subtitles, values, labels };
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

  it('writes one long count one way, following the profile language', () => {
    // The summary and the panel subtitle measure the same two text layers, so
    // 6 + 2,460 characters has to read the same four lines apart.
    const { subtitles, values } = setup({
      agent: createAgent({ instructions: 'x'.repeat(2460) }),
      systemPrompt: createPrompt('zzzzzz'),
      locale: 'de-CH',
    });

    // Grouping comes from the runtime's CLDR data (de-CH uses U+2019 in some
    // ICU builds, an apostrophe in others), so the expected text is derived
    // rather than written as a literal.
    const swiss = (n: number) => new Intl.NumberFormat('de-CH').format(n);
    expect(swiss(2466)).not.toBe(new Intl.NumberFormat('en-US').format(2466));

    expect(values[1]).toBe(swiss(2466));
    expect(subtitles).toContain(`${swiss(2460)} characters`);
  });

  it('gives the memory count a plural like the two beside it', () => {
    const { labels, values } = setup({
      agent: createAgent({ instructions: 'x'.repeat(1200) }),
      sharedTotal: 1,
      privateTotal: 0,
      locale: 'de-CH',
    });

    expect(values[2]).toBe('1');
    expect(labels[2]).toBe('memory in scope');
  });

  it('falls back to the build locale for a language the platform has no data for', () => {
    const { values } = setup({
      agent: createAgent({ instructions: 'x'.repeat(2466) }),
      locale: 'xx-FF',
    });

    expect(values[1]).toBe('2,466');
  });
});
