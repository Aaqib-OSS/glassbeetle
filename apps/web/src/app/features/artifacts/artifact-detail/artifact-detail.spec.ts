import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { provideRouter } from '@angular/router';
import { of } from 'rxjs';
import { vi } from 'vitest';

import { environment } from '../../../../environments/environment';
import type { Artifact, ArtifactVersion } from '../../../core/api/artifacts.models';
import { AgentRosterService } from '../../../core/workspace/agent-roster.service';
import { ConversationsService } from '../../../core/workspace/conversations.service';
import { ArtifactDetail } from './artifact-detail';

const ARTIFACT_URL = `${environment.apiBaseUrl}/artifacts/x1`;
const VERSIONS_URL = `${ARTIFACT_URL}/versions`;
const CONTENT_URL = `${ARTIFACT_URL}/content`;

function artifact(overrides: Partial<Artifact> = {}): Artifact {
  return {
    id: 'x1',
    projectId: 'p1',
    chatId: 'c1',
    agentId: 'a1',
    title: 'clamp.ts',
    type: 'code',
    mimeType: 'text/typescript',
    content: 'export const clamp = 1;\n',
    hasFile: false,
    version: 2,
    createdAt: '2026-10-01T08:00:00.000Z',
    updatedAt: '2026-10-02T08:00:00.000Z',
    ...overrides,
  };
}

function version(num: number, overrides: Partial<ArtifactVersion> = {}): ArtifactVersion {
  return {
    id: `v-${num}`,
    artifactId: 'x1',
    version: num,
    title: `clamp-v${num}.ts`,
    type: 'code',
    mimeType: 'text/typescript',
    hasFile: false,
    createdAt: '2026-10-01T08:00:00.000Z',
    ...overrides,
  };
}

function setup(
  current: Artifact | null = artifact(),
  options: {
    versions?: ArtifactVersion[];
    fetchedText?: string | null;
    confirmResult?: boolean;
  } = {},
) {
  const dialogOpen = vi.fn().mockReturnValue({
    afterClosed: () => of(options.confirmResult ?? true),
  });

  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    imports: [ArtifactDetail],
    providers: [
      provideRouter([]),
      provideHttpClient(),
      provideHttpClientTesting(),
      { provide: MatDialog, useValue: { open: dialogOpen } },
      {
        provide: AgentRosterService,
        useValue: { agents: signal([{ id: 'a1', name: 'Code Reviewer' }]) },
      },
      {
        provide: ConversationsService,
        useValue: {
          projectName: (id: string) => (id === 'p1' ? 'Compiler rewrite' : null),
          projects: signal([
            { id: 'p1', name: 'Compiler rewrite' },
            { id: 'p2', name: 'Docs overhaul' },
          ]),
        },
      },
    ],
  });

  const httpMock = TestBed.inject(HttpTestingController);
  const fixture = TestBed.createComponent(ArtifactDetail);
  fixture.componentRef.setInput('artifactId', 'x1');
  fixture.detectChanges();

  const request = httpMock.expectOne(ARTIFACT_URL);
  if (current) {
    request.flush(current);
    const items = options.versions ?? [version(1)];
    httpMock
      .expectOne((r) => r.url === VERSIONS_URL)
      .flush({ items, total: items.length, limit: 20, offset: 0 });
    if (options.fetchedText !== undefined) {
      httpMock.expectOne(CONTENT_URL).flush(options.fetchedText ?? '');
    }
  } else {
    request.flush(
      { statusCode: 404, error: 'Not Found', code: 'ARTIFACT_NOT_FOUND', message: 'Gone.' },
      { status: 404, statusText: 'Not Found' },
    );
  }
  fixture.detectChanges();

  const component = fixture.componentInstance as unknown as {
    save: () => void;
    buildPatch: () => Record<string, unknown>;
    uploadFile: (file: File) => Promise<void>;
    restore: (entry: ArtifactVersion) => Promise<void>;
    form: {
      patchValue: (value: Record<string, unknown>) => void;
    };
  };

  return {
    element: fixture.nativeElement as HTMLElement,
    fixture,
    component,
    httpMock,
    dialogOpen,
  };
}

function tick(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

describe('ArtifactDetail', () => {
  it('shows the content as text and where the artifact came from', () => {
    const { element, httpMock } = setup();

    expect(element.querySelector('.content')?.textContent).toBe('export const clamp = 1;\n');

    const links = Array.from(element.querySelectorAll('.origin__link'));
    expect(links.map((link) => link.getAttribute('href'))).toEqual([
      '/chats/c1',
      '/agents/a1',
      '/projects/p1',
    ]);
    expect(links[1]?.textContent).toContain('Code Reviewer');
    expect(links[2]?.textContent).toContain('Compiler rewrite');
    httpMock.verify();
  });

  it('says so, rather than linking nowhere, once its chat, agent and project are gone', () => {
    const { element, httpMock } = setup(artifact({ chatId: null, agentId: null, projectId: null }));

    expect(element.querySelectorAll('.origin__link')).toHaveLength(0);
    expect(element.querySelector('.origin')?.textContent).toContain('No longer linked');
    expect(element.querySelector('.origin')?.textContent).toContain('Unfiled');
    httpMock.verify();
  });

  it('links to a stored file instead of trying to draw non-allowlisted types', () => {
    const { element, httpMock } = setup(artifact({ content: null, hasFile: true }));

    expect(element.querySelector('.content')).toBeNull();
    expect(element.querySelector('.content-media__img')).toBeNull();
    expect(element.textContent).toContain('Stored as a file');
    expect(element.querySelector('a[target="_blank"]')?.getAttribute('href')).toBe(CONTENT_URL);
    httpMock.verify();
  });

  it('renders an image preview for safe raster images, but never for SVG', () => {
    const png = setup(
      artifact({ content: null, hasFile: true, type: 'file', mimeType: 'image/png', version: 3 }),
    );
    const img = png.element.querySelector('.content-media__img') as HTMLImageElement | null;
    expect(img).not.toBeNull();
    expect(img?.getAttribute('src')).toBe(`${CONTENT_URL}?v=3`);
    png.httpMock.verify();

    const svg = setup(
      artifact({ content: null, hasFile: true, type: 'file', mimeType: 'image/svg+xml' }),
    );
    expect(svg.element.querySelector('.content-media__img')).toBeNull();
    expect(svg.element.textContent).toContain('Stored as a file');
    svg.httpMock.verify();
  });

  it('fetches and displays text content for file-backed safe textual MIME types', () => {
    const { element, httpMock } = setup(
      artifact({ content: null, hasFile: true, type: 'document', mimeType: 'text/markdown' }),
      { fetchedText: '# From stored markdown file' },
    );

    expect(element.querySelector('.content')?.textContent).toBe('# From stored markdown file');
    httpMock.verify();
  });

  it('reports an artifact that is not there as missing', () => {
    const { element, httpMock } = setup(null);

    expect(element.textContent).toContain('Artifact not found');
    expect(element.textContent).not.toContain('Try again');
    httpMock.verify();
  });

  it('lists historical versions with links to each version content URL', () => {
    const { element, httpMock } = setup(artifact(), {
      versions: [version(2, { hasFile: true }), version(1)],
    });

    const rows = Array.from(element.querySelectorAll('.version-row'));
    expect(rows).toHaveLength(2);
    expect(rows[0]?.textContent).toContain('v2');
    expect(rows[0]?.textContent).toContain('Stored file');
    expect(rows[0]?.querySelector('a')?.getAttribute('href')).toBe(`${VERSIONS_URL}/2/content`);
    expect(rows[1]?.textContent).toContain('v1');
    expect(rows[1]?.textContent).toContain('Inline text');
    expect(rows[1]?.querySelector('a')?.getAttribute('href')).toBe(`${VERSIONS_URL}/1/content`);
    httpMock.verify();
  });

  it('PATCHes only changed metadata/content fields and refreshes versions', async () => {
    const { component, httpMock, fixture } = setup();
    component.form.patchValue({
      title: 'clamp-next.ts',
      mimeType: '   ',
      projectId: 'p2',
      content: 'export const clamp = 2;\n',
    });

    expect(component.buildPatch()).toEqual({
      title: 'clamp-next.ts',
      mimeType: null,
      projectId: 'p2',
      content: 'export const clamp = 2;\n',
    });

    component.save();

    const patchReq = httpMock.expectOne(ARTIFACT_URL);
    expect(patchReq.request.method).toBe('PATCH');
    expect(patchReq.request.body).toEqual({
      title: 'clamp-next.ts',
      mimeType: null,
      projectId: 'p2',
      content: 'export const clamp = 2;\n',
    });

    patchReq.flush(
      artifact({
        title: 'clamp-next.ts',
        mimeType: null,
        projectId: 'p2',
        content: 'export const clamp = 2;\n',
        version: 3,
      }),
    );

    await tick();
    httpMock
      .expectOne((r) => r.url === VERSIONS_URL)
      .flush({ items: [version(2), version(1)], total: 2, limit: 20, offset: 0 });
    fixture.detectChanges();

    expect((fixture.nativeElement as HTMLElement).textContent).toContain('v3');
    httpMock.verify();
  });

  it('uploads a file via PUT /content and refreshes the version list', async () => {
    const { component, httpMock, fixture } = setup();
    const file = new File(['binary-payload'], 'diagram.png', { type: 'image/png' });

    const pending = component.uploadFile(file);

    const putReq = httpMock.expectOne(CONTENT_URL);
    expect(putReq.request.method).toBe('PUT');
    expect(putReq.request.body).toBeInstanceOf(FormData);
    putReq.flush(
      artifact({
        content: null,
        hasFile: true,
        mimeType: 'image/png',
        version: 3,
      }),
    );

    await tick();
    httpMock
      .expectOne((r) => r.url === VERSIONS_URL)
      .flush({ items: [version(2), version(1)], total: 2, limit: 20, offset: 0 });
    await pending;
    fixture.detectChanges();

    expect((fixture.nativeElement as HTMLElement).textContent).toContain('v3');
    expect(
      (fixture.nativeElement as HTMLElement)
        .querySelector('.content-media__img')
        ?.getAttribute('src'),
    ).toBe(`${CONTENT_URL}?v=3`);
    httpMock.verify();
  });

  it('restores an older version forward as a new version after confirmation', async () => {
    const v1 = version(1, { title: 'original.ts' });
    const { component, httpMock, fixture, dialogOpen } = setup(artifact({ version: 2 }), {
      versions: [v1],
    });

    const pending = component.restore(v1);

    expect(dialogOpen).toHaveBeenCalled();
    const dialogData = dialogOpen.mock.calls[0]?.[1]?.data as { message?: string } | undefined;
    expect(dialogData?.message).toContain('copies its content and metadata forward as v3');

    await tick();
    const restoreReq = httpMock.expectOne(`${VERSIONS_URL}/1/restore`);
    expect(restoreReq.request.method).toBe('POST');
    restoreReq.flush(artifact({ title: 'original.ts', version: 3 }));

    await tick();
    httpMock
      .expectOne((r) => r.url === VERSIONS_URL)
      .flush({ items: [version(2), v1], total: 2, limit: 20, offset: 0 });
    await pending;
    fixture.detectChanges();

    expect((fixture.nativeElement as HTMLElement).textContent).toContain('original.ts');
    expect((fixture.nativeElement as HTMLElement).textContent).toContain('v3');
    httpMock.verify();
  });
});
