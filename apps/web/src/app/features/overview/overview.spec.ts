import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { environment } from '../../../environments/environment';
import type { Agent } from '../../core/api/agents.models';
import type { ProbedSurface, SurfaceState } from '../../core/platform/capabilities.service';
import { AgentRosterService } from '../../core/workspace/agent-roster.service';
import { ApiStatusService } from '../api-status/api-status.service';
import { CapabilitiesService } from '../../core/platform/capabilities.service';
import { Overview } from './overview';

const AGENTS_URL = `${environment.apiBaseUrl}/agents`;
const MEMORIES_URL = `${environment.apiBaseUrl}/memories`;
const PROMPTS_URL = `${environment.apiBaseUrl}/system-prompts`;
const TEAMS_URL = `${environment.apiBaseUrl}/teams`;
const PROJECTS_URL = `${environment.apiBaseUrl}/projects`;
const ARTIFACTS_URL = `${environment.apiBaseUrl}/artifacts`;
const CHATS_URL = `${environment.apiBaseUrl}/chats`;

function createAgent(overrides: Partial<Agent> = {}): Agent {
  return {
    id: 'a1',
    name: 'Agent 1',
    personality: 'Friendly and precise',
    instructions: 'Help the user solve problems',
    systemPromptId: null,
    modelId: 'm1',
    temperature: 0.7,
    maxTokens: 2048,
    modelParams: null,
    hasPicture: false,
    createdAt: '2026-10-01T12:00:00.000Z',
    updatedAt: '2026-10-01T12:00:00.000Z',
    ...overrides,
  };
}

interface SetupOptions {
  agents?: Agent[];
  rosterLoaded?: boolean;
  total?: number;
  readyCount?: number;
  databaseStatus?: 'up' | 'down' | null;
  modelsAvailable?: boolean;
  surfaces?: Partial<Record<ProbedSurface, SurfaceState>>;
  flush?: boolean;
  memoriesCount?: number | null;
  promptsCount?: number | null;
  agentsActivity?: unknown[];
  memoriesActivity?: unknown[];
  promptsActivity?: unknown[];
  teamsActivity?: unknown[];
  projectsActivity?: unknown[];
  artifactsActivity?: unknown[];
}

interface ActivityPages {
  agents?: unknown[];
  memories?: unknown[];
  prompts?: unknown[];
  teams?: unknown[];
  projects?: unknown[];
  artifacts?: unknown[];
}

function flushActivity(httpMock: HttpTestingController, events: ActivityPages = {}) {
  const agents = events.agents ?? [];
  const memories = events.memories ?? [];
  const prompts = events.prompts ?? [];

  httpMock
    .expectOne((req) => req.url === AGENTS_URL && req.params.get('limit') === '15')
    .flush({ items: agents, total: agents.length, limit: 15, offset: 0 });

  httpMock
    .expectOne((req) => req.url === MEMORIES_URL && req.params.get('limit') === '15')
    .flush({ items: memories, total: memories.length, limit: 15, offset: 0 });

  httpMock
    .expectOne((req) => req.url === PROMPTS_URL && req.params.get('limit') === '15')
    .flush({ items: prompts, total: prompts.length, limit: 15, offset: 0 });

  for (const [url, items] of [
    [TEAMS_URL, events.teams ?? []],
    [PROJECTS_URL, events.projects ?? []],
    [ARTIFACTS_URL, events.artifacts ?? []],
  ] as const) {
    for (const req of httpMock.match((r) => r.url === url && r.params.get('limit') === '15')) {
      req.flush({ items, total: items.length, limit: 15, offset: 0 });
    }
  }
}

function flushCounts(
  httpMock: HttpTestingController,
  counts: { memories?: number | null; prompts?: number | null } = {},
) {
  const memoriesTotal = counts.memories !== undefined ? counts.memories : 10;
  const promptsTotal = counts.prompts !== undefined ? counts.prompts : 5;

  const memReq = httpMock.expectOne(
    (req) => req.url === MEMORIES_URL && req.params.get('limit') === '1',
  );
  if (memoriesTotal === null) {
    memReq.error(new ProgressEvent('error'), { status: 500, statusText: 'Server Error' });
  } else {
    memReq.flush({ items: [], total: memoriesTotal, limit: 1, offset: 0 });
  }

  const promptReq = httpMock.expectOne(
    (req) => req.url === PROMPTS_URL && req.params.get('limit') === '1',
  );
  if (promptsTotal === null) {
    promptReq.error(new ProgressEvent('error'), { status: 500, statusText: 'Server Error' });
  } else {
    promptReq.flush({ items: [], total: promptsTotal, limit: 1, offset: 0 });
  }
}

function flushAll(
  httpMock: HttpTestingController,
  options: {
    memories?: number | null;
    prompts?: number | null;
    agents?: unknown[];
    memoriesActivity?: unknown[];
    promptsActivity?: unknown[];
    teamsActivity?: unknown[];
    projectsActivity?: unknown[];
    artifactsActivity?: unknown[];
  } = {},
) {
  flushCounts(httpMock, { memories: options.memories, prompts: options.prompts });
  flushActivity(httpMock, {
    agents: options.agents,
    memories: options.memoriesActivity,
    prompts: options.promptsActivity,
    teams: options.teamsActivity,
    projects: options.projectsActivity,
    artifacts: options.artifactsActivity,
  });
}

function setup(options: SetupOptions = {}) {
  const agentsList = options.agents ?? [createAgent()];
  const rosterLoaded = options.rosterLoaded ?? true;
  const rosterTotal = options.total ?? (rosterLoaded ? agentsList.length : 0);
  const readyCount =
    options.readyCount ??
    (rosterLoaded
      ? agentsList.filter(
          (a) => !!a.modelId && (!!a.instructions || !!a.systemPromptId || !!a.personality),
        ).length
      : 0);

  const roster = {
    agents: signal<readonly Agent[]>(agentsList),
    loaded: signal(rosterLoaded),
    loading: signal(false),
    total: signal(rosterTotal),
    truncated: signal(rosterTotal > 100 && rosterTotal > agentsList.length),
    readyCount: signal(readyCount),
    refresh: vi.fn(),
  };

  const status = {
    health: signal(
      options.databaseStatus !== undefined
        ? options.databaseStatus
          ? { checks: { database: { status: options.databaseStatus } } }
          : null
        : { checks: { database: { status: 'up' } } },
    ),
    refresh: vi.fn(),
  };

  const capabilities = {
    modelsAvailable: signal(options.modelsAvailable ?? true),
    surfaces: signal<Record<ProbedSurface, SurfaceState>>({
      projects: 'available',
      artifacts: 'available',
      analytics: 'available',
      ...options.surfaces,
    }),
  };

  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    imports: [Overview],
    providers: [
      provideRouter([]),
      provideHttpClient(),
      provideHttpClientTesting(),
      { provide: AgentRosterService, useValue: roster },
      { provide: ApiStatusService, useValue: status },
      { provide: CapabilitiesService, useValue: capabilities },
    ],
  });

  const httpMock = TestBed.inject(HttpTestingController);
  const fixture = TestBed.createComponent(Overview);
  fixture.detectChanges();

  if (options.flush !== false) {
    flushAll(httpMock, {
      memories: options.memoriesCount,
      prompts: options.promptsCount,
      agents: options.agentsActivity,
      memoriesActivity: options.memoriesActivity,
      promptsActivity: options.promptsActivity,
      teamsActivity: options.teamsActivity,
      projectsActivity: options.projectsActivity,
      artifactsActivity: options.artifactsActivity,
    });
    fixture.detectChanges();
  }

  return {
    fixture,
    component: fixture.componentInstance,
    httpMock,
    roster,
    status,
    capabilities,
    root: fixture.nativeElement as HTMLElement,
  };
}

describe('Overview', () => {
  afterEach(() => {
    const httpMock = TestBed.inject(HttpTestingController, null);
    httpMock?.verify();
    vi.restoreAllMocks();
  });

  describe('Shell coordination and performance', () => {
    it('does not re-read shell state (health check or roster) on initial navigation', () => {
      const { roster, status } = setup();

      expect(roster.refresh).not.toHaveBeenCalled();
      expect(status.refresh).not.toHaveBeenCalled();
    });

    it('refetches shell state and screen collections when clicking the Refresh button', () => {
      const { root, roster, status, httpMock, fixture } = setup();

      const refreshButton = Array.from(root.querySelectorAll<HTMLButtonElement>('button')).find(
        (b) => b.textContent?.includes('Refresh'),
      );
      expect(refreshButton).toBeDefined();

      refreshButton!.click();
      fixture.detectChanges();

      expect(roster.refresh).toHaveBeenCalledOnce();
      expect(status.refresh).toHaveBeenCalledOnce();

      // Refresh resets loaded states and dispatches new activity and counts requests
      flushAll(httpMock);
      fixture.detectChanges();
    });
  });

  describe('Header and summary counts', () => {
    it('shows loading indicator when the roster has not arrived yet', () => {
      const { root } = setup({ rosterLoaded: false });

      expect(root.querySelector('.view__subtitle')?.textContent?.trim()).toBe(
        'Loading the roster…',
      );
    });

    it('shows "0 agents" without attention badge when workspace has no agents', () => {
      const { root } = setup({ agents: [], total: 0 });

      const subtitle = root.querySelector('.view__subtitle')?.textContent?.trim();
      expect(subtitle).toBe('0 agents');
      expect(root.querySelector('.attention')).toBeNull();
    });

    it('uses singular "agent" and says "all configured" when a single agent is ready', () => {
      const { root } = setup({
        agents: [createAgent({ name: 'Solo', modelId: 'm1', instructions: 'Ready' })],
        total: 1,
      });

      const subtitle = root.querySelector('.view__subtitle')?.textContent?.trim();
      expect(subtitle).toContain('1 agent');
      expect(subtitle).toContain('all configured');
      expect(root.querySelector('.attention')).toBeNull();
    });

    it('uses plural "agents" and says "all configured" when multiple agents are all ready', () => {
      const { root } = setup({
        agents: [
          createAgent({ id: 'a1', name: 'Alpha', modelId: 'm1', instructions: 'Help' }),
          createAgent({ id: 'a2', name: 'Beta', modelId: 'm1', instructions: 'Assist' }),
        ],
        total: 2,
      });

      const subtitle = root.querySelector('.view__subtitle')?.textContent?.trim();
      expect(subtitle).toContain('2 agents');
      expect(subtitle).toContain('all configured');
      expect(root.querySelector('.attention')).toBeNull();
    });

    it('highlights the attention count when any agent requires configuration', () => {
      const { root } = setup({
        agents: [
          createAgent({ id: 'a1', name: 'Ready Agent', modelId: 'm1', instructions: 'Help' }),
          createAgent({ id: 'a2', name: 'Blocked Agent', modelId: null }), // blocked
          createAgent({
            id: 'a3',
            name: 'Unguided Agent',
            modelId: 'm1',
            instructions: null,
            personality: null,
          }), // unguided
        ],
        total: 3,
      });

      const subtitle = root.querySelector('.view__subtitle')?.textContent?.trim();
      expect(subtitle).toContain('3 agents');
      const attention = root.querySelector('.attention');
      expect(attention?.textContent?.trim()).toBe('2 need attention');
    });
  });

  it('labels readiness as partial when the workspace exceeds the roster limit', () => {
    const agents = Array.from({ length: 100 }, (_, i) => createAgent({ id: `a${i}` }));
    const { root } = setup({ agents, total: 105 });
    const subtitle = root.querySelector('.view__subtitle')?.textContent;
    expect(subtitle).toContain('105');
    expect(subtitle).toContain('showing 100');
    expect(subtitle).not.toContain('all configured');
    expect(root.querySelector('.grid__roster .panel__subtitle')?.textContent).toContain(
      '100 of 100 loaded agents ready to run',
    );
  });

  describe('Agents roster panel', () => {
    it('shows skeleton cards while the roster is loading', () => {
      const { root } = setup({ rosterLoaded: false });

      const skeletonCards = root.querySelectorAll('.grid__roster .card--skeleton');
      expect(skeletonCards.length).toBe(3);
    });

    it('shows empty blank slate when loaded with no agents', () => {
      const { root } = setup({ agents: [], total: 0 });

      expect(root.querySelector('.grid__roster .blank__title')?.textContent?.trim()).toBe(
        'No agents in this workspace',
      );
      expect(root.querySelector('.grid__roster .blank__text')?.textContent).toContain(
        'An agent bundles a model, a system prompt and its own private memory.',
      );

      const newAgentLink = root.querySelector<HTMLAnchorElement>('.grid__roster .blank a');
      expect(newAgentLink?.getAttribute('routerlink')).toBe('/agents');
      expect(newAgentLink?.textContent).toContain('New agent');
    });

    it('links the Manage button in the roster panel to /agents', () => {
      const { root } = setup();

      const manageLink = root.querySelector<HTMLAnchorElement>('.grid__roster [panel-actions]');
      expect(manageLink?.getAttribute('routerlink')).toBe('/agents');
      expect(manageLink?.textContent).toContain('Manage');
    });

    it('displays ready ratio in the panel subtitle', () => {
      const { root } = setup({ total: 4, readyCount: 3 });

      const panelSubtitle = root
        .querySelector('.grid__roster .panel__subtitle')
        ?.textContent?.trim();
      expect(panelSubtitle).toBe('3 of 4 ready to run');
    });

    it('sorts agents surfacing blocked first, then unguided, then ready, and alphabetically within level', () => {
      const agents = [
        createAgent({ id: 'a1', name: 'Zack Ready', modelId: 'm1', instructions: 'Help' }),
        createAgent({ id: 'a2', name: 'Adam Ready', modelId: 'm1', instructions: 'Help' }),
        createAgent({
          id: 'a3',
          name: 'Uma Unguided',
          modelId: 'm1',
          instructions: null,
          personality: null,
        }),
        createAgent({ id: 'a4', name: 'Zeta Blocked', modelId: null }),
        createAgent({ id: 'a5', name: 'Beta Blocked', modelId: null }),
      ];

      const { root } = setup({ agents, total: 5 });

      const names = Array.from(root.querySelectorAll('.grid__roster .card__name')).map((el) =>
        el.textContent?.trim(),
      );

      // Blocked (Beta Blocked, Zeta Blocked) -> Unguided (Uma Unguided) -> Ready (Adam Ready, Zack Ready)
      expect(names).toEqual([
        'Beta Blocked',
        'Zeta Blocked',
        'Uma Unguided',
        'Adam Ready',
        'Zack Ready',
      ]);
    });

    it('renders agent cards with avatar, readiness badge, configuration meter, and remedy', () => {
      const agent = createAgent({
        id: 'a42',
        name: 'Research Lead',
        personality: 'Analytical and rigorous',
        modelId: null, // blocked
        instructions: null,
      });

      const { root } = setup({ agents: [agent], total: 1 });

      const card = root.querySelector<HTMLAnchorElement>('.grid__roster .card');
      expect(card).toBeDefined();
      expect(card?.getAttribute('href') ?? card?.getAttribute('ng-reflect-router-link')).toContain(
        'a42',
      );

      expect(card?.querySelector('app-agent-avatar')).not.toBeNull();
      expect(card?.querySelector('gb-readiness-badge')).not.toBeNull();
      expect(card?.querySelector('.card__name')?.textContent?.trim()).toBe('Research Lead');
      expect(card?.querySelector('.card__desc')?.textContent?.trim()).toBe(
        'Analytical and rigorous',
      );

      const meter = card?.querySelector('.card__meter');
      expect(meter?.getAttribute('aria-label')).toContain('% configured');
      expect(card?.querySelector('.card__remedy')?.textContent?.trim()).toBe('Assign a model');
    });

    it('falls back to "No personality set" when an agent has none', () => {
      const agent = createAgent({ personality: null });
      const { root } = setup({ agents: [agent], total: 1 });

      const desc = root.querySelector('.grid__roster .card__desc');
      expect(desc?.textContent?.trim()).toBe('No personality set');
      expect(desc?.querySelector('.unset')).not.toBeNull();
    });

    it('adapts agent readiness when platform lacks model capability (modelsAvailable is false)', () => {
      // When models cannot be assigned, an agent without a model is NOT blamed for it
      const agent = createAgent({
        name: 'Guided Agent Without Model',
        modelId: null,
        instructions: 'Follow guidelines',
      });

      const withModels = setup({ agents: [agent], modelsAvailable: true, total: 1 });
      expect(withModels.root.querySelector('gb-readiness-badge')?.textContent).toContain(
        'No model',
      );

      const withoutModels = setup({ agents: [agent], modelsAvailable: false, total: 1 });
      expect(withoutModels.root.querySelector('gb-readiness-badge')?.textContent).toContain(
        'Configured',
      );
    });
  });

  describe('Recent changes (activity feed)', () => {
    it('shows skeleton items while activity is loading', () => {
      const { root, httpMock } = setup({ flush: false });

      expect(root.querySelectorAll('.grid__activity .feed__item').length).toBe(4);
      expect(root.querySelectorAll('.grid__activity gb-skeleton').length).toBeGreaterThan(0);

      flushAll(httpMock);
    });

    it('shows empty blank slate when no recent changes exist', () => {
      const { root } = setup({
        agentsActivity: [],
        memoriesActivity: [],
        promptsActivity: [],
      });

      expect(root.querySelector('.grid__activity .blank__title')?.textContent?.trim()).toBe(
        'Nothing has changed yet',
      );
      expect(root.querySelector('.grid__activity .blank__text')?.textContent?.trim()).toBe(
        'Creating an agent, a memory or a prompt will show up here.',
      );
    });

    it('renders recent changes with entity icons, titles, links, and relative timestamps', () => {
      const recentAgent = {
        id: 'agent-1',
        name: 'Archivist',
        personality: 'Detailed records',
        instructions: 'Track everything',
        systemPromptId: null,
        modelId: 'm1',
        temperature: null,
        maxTokens: null,
        modelParams: null,
        hasPicture: false,
        createdAt: '2026-10-02T10:00:00.000Z',
        updatedAt: '2026-10-02T10:00:00.000Z', // created
      };

      const recentMemory = {
        id: 'mem-1',
        content: 'Project architecture notes',
        tags: ['architecture'],
        createdAt: '2026-10-01T08:00:00.000Z',
        updatedAt: '2026-10-02T12:00:00.000Z', // updated
      };

      const recentPrompt = {
        id: 'prompt-1',
        name: 'Strict Verifier',
        content: 'Verify all steps',
        description: null,
        createdAt: '2026-10-02T14:00:00.000Z',
        updatedAt: '2026-10-02T14:00:00.000Z', // created
      };

      const { root } = setup({
        agentsActivity: [recentAgent],
        memoriesActivity: [recentMemory],
        promptsActivity: [recentPrompt],
      });

      const feedItems = root.querySelectorAll('.grid__activity .feed__item');
      expect(feedItems.length).toBe(3);

      // Most recent first: prompt (14:00) -> memory (12:00) -> agent (10:00)
      const titles = Array.from(root.querySelectorAll('.grid__activity .feed__title')).map((el) =>
        el.textContent?.trim(),
      );
      expect(titles).toEqual(['Strict Verifier', 'Project architecture notes', 'Archivist']);

      // Check icons
      const icons = Array.from(root.querySelectorAll('.grid__activity .feed__icon')).map((el) =>
        el.textContent?.trim(),
      );
      expect(icons).toEqual(['article', 'database', 'graph_3']);

      // Check created vs updated styling
      const createdIcons = root.querySelectorAll('.grid__activity .feed__icon--created');
      expect(createdIcons.length).toBe(2); // prompt and agent
    });

    it('includes teams, projects and artifacts, newest first, each linking to its page', () => {
      const agent = createAgent({
        id: 'agent-1',
        name: 'Archivist',
        createdAt: '2026-10-02T10:00:00.000Z',
        updatedAt: '2026-10-02T10:00:00.000Z',
      });
      const project = {
        id: 'project-1',
        name: 'Zeta Project',
        description: 'Quarterly planning',
        createdAt: '2026-10-01T09:00:00.000Z',
        updatedAt: '2026-10-02T11:00:00.000Z', // updated
      };
      const artifact = {
        id: 'artifact-1',
        title: 'Zeta Artifact',
        type: 'document',
        createdAt: '2026-10-02T12:00:00.000Z',
        updatedAt: '2026-10-02T12:00:00.000Z', // created
      };
      const team = {
        id: 'team-1',
        name: 'Release Crew',
        description: null,
        createdAt: '2026-10-02T13:00:00.000Z',
        updatedAt: '2026-10-02T13:00:00.000Z', // created
      };

      const { root } = setup({
        agentsActivity: [agent],
        projectsActivity: [project],
        artifactsActivity: [artifact],
        teamsActivity: [team],
      });

      const titles = Array.from(root.querySelectorAll('.grid__activity .feed__title'));
      expect(titles.map((el) => el.textContent?.trim())).toEqual([
        'Release Crew',
        'Zeta Artifact',
        'Zeta Project',
        'Archivist',
      ]);
      expect(titles.map((el) => el.getAttribute('href'))).toEqual([
        '/teams/team-1',
        '/artifacts/artifact-1',
        '/projects/project-1',
        '/agents/agent-1',
      ]);

      const icons = Array.from(root.querySelectorAll('.grid__activity .feed__icon')).map((el) =>
        el.textContent?.trim(),
      );
      expect(icons).toEqual(['groups', 'inventory_2', 'folder', 'graph_3']);
    });

    it('keeps the other collections when one of the new ones fails', () => {
      const { fixture, root, httpMock } = setup({ flush: false });
      flushCounts(httpMock);

      const page = (items: unknown[]) => ({ items, total: items.length, limit: 15, offset: 0 });
      const byUrl =
        (url: string) => (req: { url: string; params: { get(k: string): string | null } }) =>
          req.url === url && req.params.get('limit') === '15';

      httpMock.expectOne(byUrl(AGENTS_URL)).flush(page([]));
      httpMock.expectOne(byUrl(MEMORIES_URL)).flush(page([]));
      httpMock.expectOne(byUrl(PROMPTS_URL)).flush(page([]));
      httpMock.expectOne(byUrl(TEAMS_URL)).flush(page([]));
      httpMock.expectOne(byUrl(PROJECTS_URL)).flush(
        page([
          {
            id: 'project-1',
            name: 'Zeta Project',
            description: null,
            createdAt: '2026-10-02T11:00:00.000Z',
            updatedAt: '2026-10-02T11:00:00.000Z',
          },
        ]),
      );
      httpMock
        .expectOne(byUrl(ARTIFACTS_URL))
        .error(new ProgressEvent('error'), { status: 500, statusText: 'Server Error' });
      fixture.detectChanges();

      const titles = Array.from(root.querySelectorAll('.grid__activity .feed__title')).map((el) =>
        el.textContent?.trim(),
      );
      expect(titles).toEqual(['Zeta Project']);
    });

    it('does not read chats', () => {
      const { httpMock } = setup();

      expect(httpMock.match((req) => req.url === CHATS_URL)).toHaveLength(0);
    });
  });

  describe('Shared context panel', () => {
    it('shows skeletons while collection counts are in flight', () => {
      const { root, httpMock } = setup({ flush: false });

      expect(root.querySelectorAll('.grid__context gb-skeleton').length).toBe(2);

      flushAll(httpMock);
    });

    it('displays counts for shared memories and system prompts', () => {
      const { root } = setup({ memoriesCount: 14, promptsCount: 8 });

      const statValues = Array.from(root.querySelectorAll('.grid__context .stat__value')).map(
        (el) => el.textContent?.trim(),
      );
      expect(statValues).toEqual(['14', '8']);

      const links = Array.from(
        root.querySelectorAll<HTMLAnchorElement>('.grid__context .stat__link'),
      ).map((el) => el.getAttribute('routerlink'));
      expect(links).toEqual(['/memory', '/prompts']);
    });

    it('gracefully renders a dash "—" when count requests fail', () => {
      const { root } = setup({ memoriesCount: null, promptsCount: null });

      const statValues = Array.from(root.querySelectorAll('.grid__context .stat__value')).map(
        (el) => el.textContent?.trim(),
      );
      expect(statValues).toEqual(['—', '—']);
    });
  });

  describe('Platform capability panel', () => {
    it('shows ok pill when database health is up', () => {
      const { root } = setup({ databaseStatus: 'up' });

      const pill = root.querySelector('.capability .pill');
      expect(pill?.classList.contains('pill--ok')).toBe(true);
      expect(pill?.textContent?.trim()).toBe('up');
    });

    it('shows error pill when database health is down', () => {
      const { root } = setup({ databaseStatus: 'down' });

      const pill = root.querySelector('.capability .pill');
      expect(pill?.classList.contains('pill--error')).toBe(true);
      expect(pill?.textContent?.trim()).toBe('down');
    });

    it('shows idle pill with "unknown" when database health is missing', () => {
      const { root } = setup({ databaseStatus: null });

      const pill = root.querySelector('.capability .pill');
      expect(pill?.classList.contains('pill--idle')).toBe(true);
      expect(pill?.textContent?.trim()).toBe('unknown');
    });

    it('shows model catalogue as available or no endpoint based on platform capability', () => {
      const withModels = setup({ modelsAvailable: true });
      const modelPillWith = withModels.root
        .querySelectorAll('.capability')[1]
        ?.querySelector('.pill');
      expect(modelPillWith?.classList.contains('pill--ok')).toBe(true);
      expect(modelPillWith?.textContent?.trim()).toBe('available');

      const withoutModels = setup({ modelsAvailable: false });
      const modelPillWithout = withoutModels.root
        .querySelectorAll('.capability')[1]
        ?.querySelector('.pill');
      expect(modelPillWithout?.classList.contains('pill--idle')).toBe(true);
      expect(modelPillWithout?.textContent?.trim()).toBe('no endpoint');
    });

    it('reports probed surfaces as available, no endpoint, or unknown', () => {
      const { root } = setup({
        surfaces: {
          projects: 'available',
          artifacts: 'missing',
          analytics: 'unknown',
        },
      });

      const capabilities = Array.from(root.querySelectorAll('.capability')).slice(2);
      expect(capabilities.length).toBe(3);

      const [projects, artifacts, analytics] = capabilities;

      expect(projects.querySelector('.capability__name')?.textContent?.trim()).toBe('Projects');
      expect(projects.querySelector('.pill')?.classList.contains('pill--ok')).toBe(true);
      expect(projects.querySelector('.pill')?.textContent?.trim()).toBe('available');

      expect(artifacts.querySelector('.capability__name')?.textContent?.trim()).toBe('Artifacts');
      expect(artifacts.querySelector('.pill')?.classList.contains('pill--idle')).toBe(true);
      expect(artifacts.querySelector('.pill')?.textContent?.trim()).toBe('no endpoint');

      expect(analytics.querySelector('.capability__name')?.textContent?.trim()).toBe('Analytics');
      expect(analytics.querySelector('.pill')?.classList.contains('pill--idle')).toBe(true);
      expect(analytics.querySelector('.pill')?.textContent?.trim()).toBe('unknown');
    });

    it('displays the honest platform note about available screens', () => {
      const { root } = setup();

      const note = root.querySelector('.grid__runtime .note');
      expect(note?.textContent?.trim()).toContain(
        'The API for projects, artifacts, analytics, providers and models is in place.',
      );
      expect(note?.textContent?.trim()).toContain('Providers screen');
    });
  });
});
