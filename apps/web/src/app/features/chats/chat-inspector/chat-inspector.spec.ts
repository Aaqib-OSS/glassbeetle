import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { environment } from '../../../../environments/environment';
import type { Agent } from '../../../core/api/agents.models';
import type { Chat } from '../../../core/api/chats.models';
import type { ChatContext } from '../../../core/api/completions.models';
import type { TeamMember } from '../../../core/api/teams.models';
import { AgentRosterService } from '../../../core/workspace/agent-roster.service';
import { ChatInspector } from './chat-inspector';

const MEMBERS_URL = `${environment.apiBaseUrl}/teams/t1/members`;
const ARTIFACTS_URL = `${environment.apiBaseUrl}/artifacts`;

function agent(id: string, name: string): Agent {
  return {
    id,
    name,
    personality: null,
    instructions: null,
    systemPromptId: null,
    modelId: 'm1',
    temperature: null,
    maxTokens: null,
    modelParams: null,
    hasPicture: false,
    createdAt: '2026-10-01T08:00:00.000Z',
    updatedAt: '2026-10-01T08:00:00.000Z',
  };
}

function member(agentId: string, position: number): TeamMember {
  return {
    teamId: 't1',
    agentId,
    role: null,
    position,
    isCoordinator: false,
    createdAt: '2026-10-01T08:00:00.000Z',
  };
}

function chat(overrides: Partial<Chat> = {}): Chat {
  return {
    id: 'c1',
    title: 'Release planning',
    projectId: null,
    agentId: null,
    teamId: 't1',
    contextSummary: null,
    createdAt: '2026-10-01T08:00:00.000Z',
    updatedAt: '2026-10-02T08:00:00.000Z',
    ...overrides,
  };
}

/** A context as the API returns it, assembled for the agent named. */
function context(agentId: string, name: string): ChatContext {
  return {
    agent: { id: agentId, name },
    systemDetails: {
      promptTemplate: null,
      personality: 'Methodical.',
      instructions: null,
      userProfile: null,
      memorySeam: null,
      contextSummary: null,
    },
    messageDetails: [{ sequence: 1 }],
    excludedMessages: [],
    tokenEstimate: {
      systemTokens: 120,
      messagesTokens: 30,
      totalTokens: 150,
      contextWindow: 1000,
      fitsContextWindow: true,
      heuristic: 'chars/4',
    },
  };
}

interface InspectorInternals {
  memberOptions(): readonly { id: string; name: string }[];
  chooseMember(agentId: string): void;
}

function setup(
  current: Chat,
  shown: ChatContext,
  options: { roster?: readonly Agent[]; members?: readonly TeamMember[] | 'fails' } = {},
) {
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    imports: [ChatInspector],
    providers: [
      provideRouter([]),
      provideHttpClient(),
      provideHttpClientTesting(),
      {
        provide: AgentRosterService,
        useValue: {
          agents: signal<readonly Agent[]>(
            options.roster ?? [agent('a1', 'Ada'), agent('a2', 'Grace')],
          ),
        },
      },
    ],
  });

  const httpMock = TestBed.inject(HttpTestingController);
  const fixture = TestBed.createComponent(ChatInspector);
  fixture.componentRef.setInput('chat', current);
  fixture.componentRef.setInput('context', shown);

  const chosen: string[] = [];
  fixture.componentInstance.memberChosen.subscribe((agentId) => chosen.push(agentId));

  fixture.detectChanges();

  httpMock
    .expectOne((request) => request.url === ARTIFACTS_URL)
    .flush({ items: [], total: 0, limit: 20, offset: 0 });

  if (current.teamId) {
    const roster = httpMock.expectOne((request) => request.url === MEMBERS_URL);
    if (options.members === 'fails') {
      roster.flush({ message: 'Unavailable' }, { status: 503, statusText: 'Unavailable' });
    } else {
      const members = options.members ?? [member('a1', 0), member('a2', 1)];
      roster.flush({ items: members, total: members.length, limit: 100, offset: 0 });
    }
  }

  fixture.detectChanges();

  return {
    fixture,
    httpMock,
    chosen,
    element: fixture.nativeElement as HTMLElement,
    component: fixture.componentInstance as unknown as InspectorInternals,
  };
}

function text(element: Element | null | undefined): string {
  return element?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
}

describe('ChatInspector', () => {
  describe('in a team chat', () => {
    it('names the member whose context it shows, and offers every member in turn order', async () => {
      const { element, component, fixture } = setup(chat(), context('a2', 'Grace'));
      // The select applies its value once its options are in, a microtask later.
      await fixture.whenStable();
      fixture.detectChanges();

      expect(component.memberOptions()).toEqual([
        { id: 'a1', name: 'Ada' },
        { id: 'a2', name: 'Grace' },
      ]);
      expect(text(element.querySelector('.block__field .mat-mdc-select-value'))).toBe('Grace');
      expect(text(element.querySelector('.block__note'))).toBe(
        'What the model would be sent the next time Grace takes a turn. Each member of the team is ' +
          'sent its own. Token figures are the API’s estimate, not a count.',
      );
    });

    it('asks for another member, and for nothing when the member shown is picked again', () => {
      const { component, chosen } = setup(chat(), context('a2', 'Grace'));

      component.chooseMember('a1');
      component.chooseMember('a2');

      expect(chosen).toEqual(['a1']);
    });

    it('names the others by their place in the turn order when the roster has not got that far', () => {
      const { component } = setup(chat(), context('a2', 'Grace'), {
        roster: [],
        members: [member('a1', 0), member('a2', 1), member('a3', 2)],
      });

      expect(component.memberOptions()).toEqual([
        { id: 'a1', name: 'Member 1' },
        { id: 'a2', name: 'Grace' },
        { id: 'a3', name: 'Member 3' },
      ]);
    });

    it('names the member shown as the API does, so the list and the sentence agree', () => {
      const { component, element } = setup(chat(), context('a2', 'Grace Hopper'));

      expect(component.memberOptions()).toEqual([
        { id: 'a1', name: 'Ada' },
        { id: 'a2', name: 'Grace Hopper' },
      ]);
      expect(text(element.querySelector('.block__note'))).toContain(
        'the next time Grace Hopper takes a turn',
      );
    });

    it('still says whose context it is when the roster cannot be read, and offers no choice', () => {
      const { element } = setup(chat(), context('a2', 'Grace'), { members: 'fails' });

      expect(element.querySelector('.block__field')).toBeNull();
      expect(text(element.querySelector('.block__note'))).toContain(
        'the next time Grace takes a turn',
      );
    });

    it('offers no choice to a team of one', () => {
      const { element } = setup(chat(), context('a1', 'Ada'), { members: [member('a1', 0)] });

      expect(element.querySelector('.block__field')).toBeNull();
      expect(text(element.querySelector('.block__note'))).toContain(
        'the next time Ada takes a turn',
      );
    });
  });

  describe('in a single-agent chat', () => {
    it('reads no roster, offers no choice and keeps its sentence', () => {
      const { element, httpMock } = setup(
        chat({ agentId: 'a1', teamId: null }),
        context('a1', 'Ada'),
      );

      httpMock.expectNone((request) => request.url.includes('/teams/'));
      expect(element.querySelector('.block__field')).toBeNull();
      expect(text(element.querySelector('.block__note'))).toBe(
        'What the model would be sent for the next turn. Token figures are the API’s estimate, ' +
          'not a count.',
      );
    });
  });
});
