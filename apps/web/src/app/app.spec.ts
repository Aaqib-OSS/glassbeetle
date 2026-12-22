import { LiveAnnouncer } from '@angular/cdk/a11y';
import { OverlayContainer } from '@angular/cdk/overlay';
import { HttpErrorResponse, provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideLocationMocks } from '@angular/common/testing';
import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { provideRouter, Router } from '@angular/router';
import { Subject, firstValueFrom } from 'rxjs';
import { vi } from 'vitest';

import { environment } from '../environments/environment';
import { App } from './app';
import { DesktopService, type ShellAction } from './core/desktop/desktop.service';
import { PRIMARY_LINKS, WORKSPACE_LINKS } from './core/workspace/shortcuts';
import { ApiStatusService } from './features/api-status/api-status.service';

@Component({ template: '' })
class TestRoute {}

// Derived from the environment so the version prefix cannot drift out of sync
// with the API again.
const HEALTH_URL = `${environment.apiBaseUrl}/health`;
const AGENTS_URL = `${environment.apiBaseUrl}/agents`;
const MODELS_URL = `${environment.apiBaseUrl}/models`;
const CHATS_URL = `${environment.apiBaseUrl}/chats`;
const TEAMS_URL = `${environment.apiBaseUrl}/teams`;
const PROJECTS_URL = `${environment.apiBaseUrl}/projects`;
const USER_URL = `${environment.apiBaseUrl}/user`;
const BUDGET_URL = `${environment.apiBaseUrl}/budget`;

const HEALTHY = {
  status: 'ok',
  service: 'glassbeetle-api',
  uptimeSeconds: 12,
  timestamp: '2026-10-06T12:00:00.000Z',
  checks: { database: { status: 'up' } },
};

const PROFILE = {
  id: 'u1',
  displayName: 'Ada',
  pronouns: null,
  about: null,
  locale: 'de-CH',
  timezone: 'Europe/Zurich',
  includeInPrompts: true,
  hasPicture: false,
  pictureUpdatedAt: null,
  createdAt: '2026-10-01T08:00:00.000Z',
  updatedAt: '2026-10-01T08:00:00.000Z',
};

const BUDGET = {
  id: 'b1',
  limitUsd: null,
  period: 'monthly',
  periodStart: '2026-10-01T00:00:00.000Z',
  periodEnd: '2026-11-01T00:00:00.000Z',
  spentUsd: 0,
  remainingUsd: null,
  usedFraction: null,
  callCount: 0,
  createdAt: '2026-10-01T08:00:00.000Z',
  updatedAt: '2026-10-01T08:00:00.000Z',
};

function agent(overrides: Record<string, unknown> = {}) {
  return {
    id: 'a1',
    name: 'Research Assistant',
    personality: null,
    instructions: null,
    systemPromptId: null,
    modelId: null,
    temperature: null,
    maxTokens: null,
    modelParams: null,
    hasPicture: false,
    createdAt: '2026-10-04T12:00:00.000Z',
    updatedAt: '2026-10-04T12:00:00.000Z',
    ...overrides,
  };
}

function chat(overrides: Record<string, unknown> = {}) {
  return {
    id: 'c1',
    title: 'Release planning',
    projectId: null,
    agentId: 'a1',
    teamId: null,
    contextSummary: null,
    createdAt: '2026-10-04T12:00:00.000Z',
    updatedAt: '2026-10-04T12:00:00.000Z',
    ...overrides,
  };
}

function page(items: unknown[]) {
  return { items, total: items.length, limit: 100, offset: 0 };
}

/**
 * Answers what the rail reads on startup: the conversations, the team and
 * project names that label them, and the model catalogue.
 *
 * The catalogue asks for a full page, which is what tells it apart from the
 * capability probe against the same URL.
 */
/** Answers the capability probes for projects, artifacts and analytics. */
function answerSurfaceProbes(httpMock: HttpTestingController) {
  const probes = [
    {
      path: '/projects',
      limit: '1',
      body: { items: [], total: 0, limit: 1, offset: 0 },
    },
    {
      path: '/artifacts',
      limit: '1',
      body: { items: [], total: 0, limit: 1, offset: 0 },
    },
    { path: '/analytics/usage', limit: null, body: {} },
  ] as const;

  for (const probe of probes) {
    httpMock
      .expectOne(
        (req) =>
          req.url === `${environment.apiBaseUrl}${probe.path}` &&
          req.params.get('limit') === probe.limit,
      )
      .flush(probe.body);
  }
}

function answerRail(
  httpMock: HttpTestingController,
  options: { chats?: unknown[]; teams?: unknown[]; projects?: unknown[] } = {},
) {
  httpMock.expectOne((req) => req.url === CHATS_URL).flush(page(options.chats ?? []));
  httpMock.expectOne((req) => req.url === TEAMS_URL).flush(page(options.teams ?? []));
  httpMock
    .expectOne((req) => req.url === PROJECTS_URL && req.params.get('limit') !== '1')
    .flush(page(options.projects ?? []));
  httpMock
    .expectOne((req) => req.url === MODELS_URL && req.params.get('limit') === '100')
    .flush(page([]));
}

describe('App shell', () => {
  let httpMock: HttpTestingController;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [App],
      providers: [
        provideRouter([
          { path: 'overview', title: 'Overview · Glassbeetle', component: TestRoute },
          { path: 'teams', title: 'Teams · Glassbeetle', component: TestRoute },
          { path: 'chats', title: 'Chats · Glassbeetle', component: TestRoute },
          { path: 'chats/:chatId', title: 'Chat · Glassbeetle', component: TestRoute },
          { path: 'agents', title: 'Agents · Glassbeetle', component: TestRoute },
        ]),
        provideLocationMocks(),
        provideHttpClient(),
        provideHttpClientTesting(),
      ],
    }).compileComponents();

    httpMock = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    httpMock.verify();
  });

  /**
   * The chords answer the modifier the overlay advertises for the platform, so
   * the specs state the platform rather than inheriting jsdom's empty one.
   * The app is macOS-first, which is what the ⌘ cases assume.
   */
  function setPlatform(platform: string): void {
    Object.defineProperty(navigator, 'platform', { configurable: true, value: platform });
  }

  function dispatchWindowKey(init: KeyboardEventInit, target: EventTarget = window): KeyboardEvent {
    const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
    target.dispatchEvent(event);
    return event;
  }

  beforeEach(() => setPlatform('MacIntel'));

  afterEach(() => {
    Reflect.deleteProperty(navigator, 'platform');
  });

  /**
   * Answers the capability probe the shell fires on startup.
   *
   * A 404 is what an API without a models endpoint answers, which is what the
   * UI has to behave correctly for.
   */
  function answerProbe(modelsAvailable = false) {
    answerSurfaceProbes(httpMock);
    const request = httpMock.expectOne(
      (req) => req.url === MODELS_URL && req.params.get('limit') === '1',
    );

    if (modelsAvailable) {
      request.flush({ items: [], total: 0, limit: 1, offset: 0 });
    } else {
      request.flush(
        { statusCode: 404, code: 'NOT_FOUND', message: 'Cannot GET /api/v1/models' },
        { status: 404, statusText: 'Not Found' },
      );
    }
  }

  /** Answers the profile and budget reads the deck fires on startup. */
  function answerProfile(
    profile: Record<string, unknown> = PROFILE,
    budget: Record<string, unknown> = BUDGET,
  ) {
    httpMock.expectOne(USER_URL).flush(profile);
    httpMock.expectOne(BUDGET_URL).flush(budget);
  }

  /** Renders the shell and answers the requests it makes on startup. */
  function render(
    options: {
      agents?: unknown[];
      chats?: unknown[];
      teams?: unknown[];
      projects?: unknown[];
      health?: unknown;
      modelsAvailable?: boolean;
      profile?: Record<string, unknown>;
      budget?: Record<string, unknown>;
    } = {},
  ) {
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();

    httpMock.expectOne(HEALTH_URL).flush(options.health ?? HEALTHY);
    answerProbe(options.modelsAvailable);

    const items = options.agents ?? [];
    httpMock
      .expectOne((request) => request.url === AGENTS_URL)
      .flush({ items, total: items.length, limit: 100, offset: 0 });
    answerRail(httpMock, options);
    answerProfile(options.profile, options.budget);

    fixture.detectChanges();
    return fixture;
  }

  it('loads the health check, the capability probe, the roster, the conversations, the profile and the budget once each', () => {
    const fixture = render();
    expect(fixture.componentInstance).toBeTruthy();
  });

  it('offers a skip link as the first focusable element', () => {
    const element = render().nativeElement as HTMLElement;
    const first = element.querySelector('a, button, input, select, textarea, [tabindex]');
    const skip = element.querySelector<HTMLAnchorElement>('a.skip-link');
    const main = element.querySelector<HTMLElement>('main');

    expect(skip).not.toBeNull();
    expect(first).toBe(skip);
    expect(skip?.getAttribute('href')).toBe('#main-content');
    expect(main?.id).toBe('main-content');
    expect(main?.getAttribute('tabindex')).toBe('-1');
  });

  it('moves focus into the content when the skip link is used', () => {
    const element = render().nativeElement as HTMLElement;
    const skip = element.querySelector<HTMLAnchorElement>('a.skip-link');
    const main = element.querySelector<HTMLElement>('main.surface');

    skip?.click();

    expect(document.activeElement).toBe(main);
  });

  it('focuses and announces the new route after the initial navigation', async () => {
    const fixture = render();
    const main = fixture.nativeElement.querySelector('main.surface') as HTMLElement;
    const focus = vi.spyOn(main, 'focus');
    const announce = vi.spyOn(TestBed.inject(LiveAnnouncer), 'announce');
    const router = TestBed.inject(Router);

    await router.navigateByUrl('/overview');
    expect(focus).not.toHaveBeenCalled();
    expect(announce).not.toHaveBeenCalled();

    await router.navigateByUrl('/teams');
    expect(focus).toHaveBeenCalledOnce();
    expect(announce).toHaveBeenCalledOnce();
    expect(announce).toHaveBeenCalledWith('Teams · Glassbeetle');
  });

  it('invites a budget from the deck when none is set, rather than hiding', () => {
    const element = render().nativeElement as HTMLElement;
    const meter = element.querySelector('app-spend-meter .meter');

    expect(meter).not.toBeNull();
    expect(meter?.textContent).toContain('Budget');
    // No figure to read: there is nothing being measured yet.
    expect(meter?.querySelector('.ring__value')).toBeNull();
  });

  it('shows what is left in the deck once a budget is set', () => {
    const element = render({
      budget: {
        ...BUDGET,
        limitUsd: 20,
        spentUsd: 4.12,
        remainingUsd: 15.88,
        usedFraction: 0.206,
        callCount: 37,
      },
    }).nativeElement as HTMLElement;

    expect(element.querySelector('app-spend-meter .meter')?.textContent).toContain('15.88');
  });

  function hrefsOf(element: HTMLElement): (string | null)[] {
    return Array.from(element.querySelectorAll('a[href]')).map((link) => link.getAttribute('href'));
  }

  it('leads with starting a chat and the four places work happens', () => {
    const element = render().nativeElement as HTMLElement;
    const rail = element.querySelector('app-conversation-rail') as HTMLElement;

    // In the order they are read: the action first, then the places.
    expect(hrefsOf(rail).slice(0, 5)).toEqual([
      '/chats/new',
      '/chats',
      '/projects',
      '/agents',
      '/artifacts',
    ]);
  });

  it('lists the configuration surfaces until they are folded away', () => {
    const fixture = render();
    const element = fixture.nativeElement as HTMLElement;

    const hrefs = hrefsOf(element);
    expect(hrefs).toContain('/teams');
    expect(hrefs).toContain('/memory');
    expect(hrefs).toContain('/prompts');
    expect(hrefs).toContain('/overview');
    expect(hrefs).toContain('/budget');

    element.querySelector<HTMLButtonElement>('.workspace__toggle')?.click();
    fixture.detectChanges();

    expect(hrefsOf(element)).not.toContain('/teams');
  });

  it('unfolds the configuration surfaces while one of them is on screen', async () => {
    const fixture = render();

    await TestBed.inject(Router).navigateByUrl('/teams');
    fixture.detectChanges();

    expect(hrefsOf(fixture.nativeElement as HTMLElement)).toContain('/memory');
  });

  it('lists the conversations, each with who it is held with', () => {
    const element = render({
      agents: [agent()],
      teams: [{ id: 't1', name: 'Release Crew', memberCount: 2 }],
      chats: [
        chat(),
        chat({ id: 'c2', title: null, agentId: null, teamId: 't1' }),
        chat({ id: 'c3', title: 'Orphan', agentId: null }),
      ],
    }).nativeElement as HTMLElement;

    const rows = Array.from(element.querySelectorAll('.chat')).map((row) =>
      row.textContent?.replace(/\s+/g, ' ').trim(),
    );

    expect(rows[0]).toContain('Release planning');
    expect(rows[0]).toContain('Research Assistant');
    // An untitled chat is named rather than left blank, and a team is named
    // from the teams the shell holds.
    expect(rows[1]).toContain('Untitled chat');
    expect(rows[1]).toContain('Release Crew');
    expect(rows[2]).toContain('Owner deleted');
    expect(hrefsOf(element)).toContain('/chats/c2');
  });

  it('groups a project’s conversations under the project', () => {
    const element = render({
      agents: [agent()],
      projects: [{ id: 'p1', name: 'Compiler rewrite' }],
      chats: [chat({ projectId: 'p1' }), chat({ id: 'c2', title: 'Unfiled' })],
    }).nativeElement as HTMLElement;

    const groups = Array.from(element.querySelectorAll('.group'));

    expect(groups[0]?.querySelector('.group__label')?.textContent).toContain('Compiler rewrite');
    expect(groups[0]?.textContent).toContain('Release planning');
    expect(groups[0]?.textContent).not.toContain('Unfiled');
    expect(hrefsOf(element)).toContain('/projects/p1');
  });

  it('says so when there are no conversations yet', () => {
    const element = render().nativeElement as HTMLElement;

    expect(element.querySelector('.chats')?.textContent).toContain('No conversations yet');
  });

  /** The settings gear carries the backend's state as a dot on its corner. */
  function stateClass(fixture: { nativeElement: unknown }): string {
    const element = fixture.nativeElement as HTMLElement;
    return element.querySelector('.trigger__state')?.className ?? '';
  }

  it('reports the API as unreachable when the health check gets no response', () => {
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();

    httpMock.expectOne(HEALTH_URL).error(new ProgressEvent('error'), { status: 0, statusText: '' });
    answerProbe();
    httpMock
      .expectOne((request) => request.url === AGENTS_URL)
      .flush({ items: [], total: 0, limit: 100, offset: 0 });
    answerRail(httpMock);
    answerProfile();
    fixture.detectChanges();

    expect(stateClass(fixture)).toContain('trigger__state--offline');
  });

  it('reports a degraded API from the 503 body rather than as a failure', () => {
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();

    httpMock.expectOne(HEALTH_URL).flush(
      {
        ...HEALTHY,
        status: 'degraded',
        checks: { database: { status: 'down', error: 'Connection failed' } },
      },
      { status: 503, statusText: 'Service Unavailable' },
    );
    answerProbe();
    httpMock
      .expectOne((request) => request.url === AGENTS_URL)
      .flush({ items: [], total: 0, limit: 100, offset: 0 });
    answerRail(httpMock);
    answerProfile();
    fixture.detectChanges();

    // A 503 that carries a usable body is a report, not a failure.
    expect(stateClass(fixture)).toContain('trigger__state--degraded');
  });

  it('re-reads the workspace once the API is reachable again', () => {
    const fixture = render();
    const status = TestBed.inject(ApiStatusService);

    // What a request failing against a dead API reports.
    status.reportRequestFailure(new HttpErrorResponse({ status: 0 }));
    fixture.detectChanges();

    status.refresh();
    httpMock.expectOne(HEALTH_URL).flush(HEALTHY);
    fixture.detectChanges();

    // The startup reads that were stale while the API was down come back
    // once, on the transition ??not on every poll.
    answerProbe();
    httpMock
      .expectOne((request) => request.url === AGENTS_URL)
      .flush({ items: [], total: 0, limit: 100, offset: 0 });
    answerRail(httpMock);
    answerProfile();
    fixture.detectChanges();

    expect(stateClass(fixture)).toContain('trigger__state--online');
  });

  it('draws no window controls in a browser tab', () => {
    // The controls close and resize a real window. Rendering them where there
    // is none would be three buttons that look live and do nothing.
    const element = render().nativeElement as HTMLElement;

    expect(element.querySelector('app-window-controls')).toBeNull();
    expect(element.querySelector('.resize')).toBeNull();
  });

  it('keeps the rail usable when the roster request fails', () => {
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();

    httpMock.expectOne(HEALTH_URL).flush(HEALTHY);
    answerProbe();
    httpMock
      .expectOne((request) => request.url === AGENTS_URL)
      .flush({ message: 'boom' }, { status: 500, statusText: 'Server Error' });
    answerRail(httpMock);
    answerProfile();
    fixture.detectChanges();

    // The rail keeps its places; the screen the user is on reports the
    // failure itself.
    const hrefs = Array.from(
      (fixture.nativeElement as HTMLElement).querySelectorAll('a[href]'),
    ).map((link) => link.getAttribute('href'));
    expect(hrefs).toContain('/agents');
  });

  describe('keyboard shortcuts overlay', () => {
    let overlay: HTMLElement;
    let originalScroll: PropertyDescriptor | undefined;

    beforeEach(() => {
      overlay = TestBed.inject(OverlayContainer).getContainerElement();
      originalScroll = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollIntoView');
      Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
        configurable: true,
        value: vi.fn(),
      });
    });

    afterEach(() => {
      if (originalScroll) {
        Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', originalScroll);
      } else {
        Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
      }
    });

    function shortcutsDialog(): HTMLElement | null {
      return overlay.querySelector('app-shortcuts-dialog');
    }

    it('opens on ?, traps focus, and closes on Escape while restoring focus', async () => {
      const fixture = render();
      const dialog = TestBed.inject(MatDialog);
      const element = fixture.nativeElement as HTMLElement;
      const searchButton = element.querySelector<HTMLButtonElement>('button.command')!;
      searchButton.focus();
      expect(document.activeElement).toBe(searchButton);

      const openEvent = dispatchWindowKey({ key: '?', shiftKey: true });
      fixture.detectChanges();
      const ref = dialog.openDialogs[0]!;
      await firstValueFrom(ref.afterOpened());
      fixture.detectChanges();
      await fixture.whenStable();

      expect(openEvent.defaultPrevented).toBe(true);
      const dialogEl = shortcutsDialog();
      expect(dialogEl).not.toBeNull();
      // Focus moves inside the trapped dialog container.
      const closeButton = dialogEl!.querySelector<HTMLButtonElement>('.shortcuts__close')!;
      expect(document.activeElement).toBe(closeButton);
      expect(overlay.querySelector('.cdk-focus-trap-anchor')).not.toBeNull();

      // Escape closes the dialog and returns focus to where it came from.
      const closed = firstValueFrom(ref.afterClosed());
      const escapeEvent = dispatchWindowKey({ key: 'Escape', keyCode: 27 }, closeButton);
      expect(escapeEvent.defaultPrevented).toBe(true);
      fixture.detectChanges();
      await closed;
      fixture.detectChanges();
      await fixture.whenStable();

      expect(shortcutsDialog()).toBeNull();
      expect(document.activeElement).toBe(searchButton);
    });

    it('toggles closed when ? is pressed while open', async () => {
      const fixture = render();
      const dialog = TestBed.inject(MatDialog);

      dispatchWindowKey({ key: '?' });
      fixture.detectChanges();
      const ref = dialog.openDialogs[0]!;
      await firstValueFrom(ref.afterOpened());
      expect(shortcutsDialog()).not.toBeNull();

      const closed = firstValueFrom(ref.afterClosed());
      const closeEvent = dispatchWindowKey({ key: '?' });
      fixture.detectChanges();
      await closed;
      fixture.detectChanges();
      expect(closeEvent.defaultPrevented).toBe(true);
      expect(shortcutsDialog()).toBeNull();
    });

    it('does nothing when ? is typed in a text input or inside the command palette', async () => {
      const fixture = render({
        chats: [
          chat({ id: 'c1' }),
          chat({ id: 'c2' }),
          chat({ id: 'c3' }),
          chat({ id: 'c4' }),
          chat({ id: 'c5' }),
          chat({ id: 'c6' }),
          chat({ id: 'c7' }),
        ],
      });
      const element = fixture.nativeElement as HTMLElement;
      const filterInput = element.querySelector<HTMLInputElement>('input.filter__input')!;
      filterInput.focus();

      const inputEvent = dispatchWindowKey({ key: '?', shiftKey: true }, filterInput);
      fixture.detectChanges();
      expect(inputEvent.defaultPrevented).toBe(false);
      expect(shortcutsDialog()).toBeNull();

      // Open the command palette and type ? into its search field.
      dispatchWindowKey({ key: 'k', metaKey: true });
      fixture.detectChanges();
      await fixture.whenStable();

      const paletteInput = overlay.querySelector<HTMLInputElement>('input.palette__input')!;
      expect(paletteInput).not.toBeNull();
      const paletteEvent = dispatchWindowKey({ key: '?', shiftKey: true }, paletteInput);
      fixture.detectChanges();

      expect(paletteEvent.defaultPrevented).toBe(false);
      expect(shortcutsDialog()).toBeNull();

      TestBed.inject(MatDialog).closeAll();
      fixture.detectChanges();
    });

    it('is reachable from the workspace menu', async () => {
      const fixture = render();
      const element = fixture.nativeElement as HTMLElement;
      const menuTrigger = element.querySelector<HTMLButtonElement>('app-workspace-menu .trigger')!;

      menuTrigger.click();
      fixture.detectChanges();

      // Opening the workspace menu requests memory & prompt counts.
      httpMock
        .expectOne((req) => req.url.endsWith('/memories'))
        .flush({ items: [], total: 0, limit: 1, offset: 0 });
      httpMock
        .expectOne((req) => req.url.endsWith('/system-prompts'))
        .flush({ items: [], total: 0, limit: 1, offset: 0 });

      const shortcutButton = Array.from(
        overlay.querySelectorAll<HTMLButtonElement>('.action'),
      ).find((btn) => btn.textContent?.includes('Keyboard shortcuts'));
      expect(shortcutButton).toBeDefined();

      shortcutButton!.click();
      fixture.detectChanges();
      const dialog = TestBed.inject(MatDialog);
      const ref = dialog.openDialogs[0]!;
      await firstValueFrom(ref.afterOpened());
      fixture.detectChanges();

      expect(shortcutsDialog()).not.toBeNull();

      // Closing returns focus to the workspace menu trigger rather than losing it.
      const closed = firstValueFrom(ref.afterClosed());
      dialog.closeAll();
      fixture.detectChanges();
      await closed;
      fixture.detectChanges();
      expect(document.activeElement).toBe(menuTrigger);
    });

    it('navigates to rail destinations using shortcuts derived from PRIMARY_LINKS and WORKSPACE_LINKS', async () => {
      const fixture = render();
      const router = TestBed.inject(Router);
      const navigate = vi.spyOn(router, 'navigate').mockResolvedValue(true);

      const firstPrimary = PRIMARY_LINKS.find((link) => link.shortcut)!;
      const firstWorkspace = WORKSPACE_LINKS.find((link) => link.shortcut)!;

      dispatchWindowKey({ key: firstPrimary.shortcut!, metaKey: true });
      expect(navigate).toHaveBeenCalledWith([firstPrimary.path]);

      dispatchWindowKey({ key: firstWorkspace.shortcut!, metaKey: true });
      expect(navigate).toHaveBeenCalledWith([firstWorkspace.path]);
      expect(fixture).toBeTruthy();
    });

    it('ignores the Control chords on an Apple platform, where the overlay advertises ⌘', () => {
      const fixture = render();
      const element = fixture.nativeElement as HTMLElement;
      const railIsOpen = () => element.querySelector('.workspace--rail-open') !== null;
      const openBefore = railIsOpen();

      // Ctrl+B is "move back one character" in a macOS text field, not the rail.
      const ctrlB = dispatchWindowKey({ key: 'b', ctrlKey: true });
      fixture.detectChanges();
      expect(ctrlB.defaultPrevented).toBe(false);
      expect(railIsOpen()).toBe(openBefore);

      // A chord wearing both modifiers is not one the overlay advertises either.
      const both = dispatchWindowKey({ key: 'k', metaKey: true, ctrlKey: true });
      fixture.detectChanges();
      expect(both.defaultPrevented).toBe(false);
      expect(overlay.querySelector('input.palette__input')).toBeNull();

      // The advertised chord still works.
      const metaB = dispatchWindowKey({ key: 'b', metaKey: true });
      fixture.detectChanges();
      expect(metaB.defaultPrevented).toBe(true);
      expect(railIsOpen()).toBe(!openBefore);
    });

    it('keeps the Control chords working away from Apple platforms', () => {
      setPlatform('Linux x86_64');
      const fixture = render();
      const element = fixture.nativeElement as HTMLElement;
      const railIsOpen = () => element.querySelector('.workspace--rail-open') !== null;
      const openBefore = railIsOpen();

      const metaB = dispatchWindowKey({ key: 'b', metaKey: true });
      fixture.detectChanges();
      expect(metaB.defaultPrevented).toBe(false);
      expect(railIsOpen()).toBe(openBefore);

      const ctrlB = dispatchWindowKey({ key: 'b', ctrlKey: true });
      fixture.detectChanges();
      expect(ctrlB.defaultPrevented).toBe(true);
      expect(railIsOpen()).toBe(!openBefore);
    });

    it('stands down chords that navigate while a text field has focus, and keeps the palette', () => {
      const fixture = render();
      const field = document.createElement('input');
      document.body.appendChild(field);
      field.focus();
      const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);

      try {
        const digit = dispatchWindowKey({ key: '2', metaKey: true }, field);
        expect(digit.defaultPrevented).toBe(false);
        expect(navigate).not.toHaveBeenCalled();

        dispatchWindowKey({ key: 'k', metaKey: true }, field);
        fixture.detectChanges();
        expect(overlay.querySelector('input.palette__input')).not.toBeNull();
      } finally {
        field.remove();
      }
    });
  });
});

describe('App shell on a platform whose controls sit on the right', () => {
  let httpMock: HttpTestingController;
  let menuActions: Subject<ShellAction>;
  let openExternal: ReturnType<typeof vi.fn<(url: string) => Promise<void>>>;

  beforeEach(async () => {
    menuActions = new Subject<ShellAction>();
    openExternal = vi.fn<(url: string) => Promise<void>>(() => Promise.resolve());

    await TestBed.configureTestingModule({
      imports: [App],
      providers: [
        provideRouter([]),
        provideHttpClient(),
        provideHttpClientTesting(),
        {
          // Stands in for Windows or Linux: a real window, drawn by the app,
          // with no frame of its own to resize from.
          provide: DesktopService,
          useValue: {
            isDesktop: true,
            isMacOs: false,
            controlsOnLeft: false,
            needsResizeEdges: true,
            menuActions: menuActions.asObservable(),
            connect: () => Promise.resolve(),
            signalReady: () => Promise.resolve(),
            version: () => Promise.resolve('0.1.0'),
            isWindowMaximised: () => Promise.resolve(false),
            minimiseWindow: () => Promise.resolve(),
            toggleMaximiseWindow: () => Promise.resolve(),
            closeWindow: () => Promise.resolve(),
            startResize: () => Promise.resolve(),
            openExternal,
          } satisfies Partial<DesktopService>,
        },
      ],
    }).compileComponents();

    httpMock = TestBed.inject(HttpTestingController);
  });

  afterEach(() => httpMock.verify());

  function bootDesktopShell() {
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();

    httpMock.expectOne(HEALTH_URL).flush(HEALTHY);
    answerSurfaceProbes(httpMock);
    httpMock
      .expectOne((request) => request.url === MODELS_URL && request.params.get('limit') === '1')
      .flush({}, { status: 404, statusText: 'Not Found' });
    httpMock
      .expectOne((request) => request.url === AGENTS_URL)
      .flush({ items: [], total: 0, limit: 100, offset: 0 });
    answerRail(httpMock);
    httpMock.expectOne(USER_URL).flush(PROFILE);
    httpMock.expectOne(BUDGET_URL).flush(BUDGET);
    fixture.detectChanges();
    return fixture;
  }

  it('puts the window controls last and supplies resize edges', () => {
    const fixture = bootDesktopShell();

    const element = fixture.nativeElement as HTMLElement;
    const children = Array.from(element.querySelector('.deck__end--right')?.children ?? []);
    const controls = children.findIndex(
      (child) => child.tagName.toLowerCase() === 'app-window-controls',
    );

    // macOS reaches for them on the left, every other platform on the right.
    // The look is the product's; the position is muscle memory.
    expect(controls).toBe(children.length - 1);
    expect(element.querySelector('.resize')).not.toBeNull();
  });

  it('opens the configured external URLs when the native Help menu emits api-docs or repository', () => {
    bootDesktopShell();

    menuActions.next('api-docs');
    menuActions.next('repository');

    expect(openExternal).toHaveBeenNthCalledWith(1, environment.apiDocsUrl);
    expect(openExternal).toHaveBeenNthCalledWith(2, environment.repositoryUrl);
  });
});
