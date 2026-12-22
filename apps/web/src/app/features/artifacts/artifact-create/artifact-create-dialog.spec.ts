import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MatDialogRef } from '@angular/material/dialog';
import { vi } from 'vitest';

import { environment } from '../../../../environments/environment';
import type { Artifact } from '../../../core/api/artifacts.models';
import { ConversationsService } from '../../../core/workspace/conversations.service';
import { ArtifactCreateDialog } from './artifact-create-dialog';

const ARTIFACTS_URL = `${environment.apiBaseUrl}/artifacts`;

function setup() {
  const close = vi.fn();

  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    imports: [ArtifactCreateDialog],
    providers: [
      provideHttpClient(),
      provideHttpClientTesting(),
      { provide: MatDialogRef, useValue: { close } },
      {
        provide: ConversationsService,
        useValue: {
          projects: signal([{ id: 'p1', name: 'Compiler rewrite' }]),
        },
      },
    ],
  });

  const httpMock = TestBed.inject(HttpTestingController);
  const fixture = TestBed.createComponent(ArtifactCreateDialog);
  fixture.detectChanges();

  const component = fixture.componentInstance as unknown as {
    create: () => void;
    form: {
      invalid: boolean;
      patchValue: (value: Record<string, unknown>) => void;
    };
  };

  return { fixture, component, httpMock, close };
}

describe('ArtifactCreateDialog', () => {
  it('posts inline content without exposing filePath and closes with the created artifact', () => {
    const { component, httpMock, close } = setup();
    component.form.patchValue({
      title: '  Architecture Notes  ',
      type: 'document',
      mimeType: '  text/markdown  ',
      projectId: 'p1',
      content: '# Architecture\n',
    });

    component.create();

    const req = httpMock.expectOne(ARTIFACTS_URL);
    expect(req.request.method).toBe('POST');
    expect(req.request.body).toEqual({
      title: 'Architecture Notes',
      type: 'document',
      mimeType: 'text/markdown',
      projectId: 'p1',
      content: '# Architecture\n',
    });
    expect('filePath' in (req.request.body as Record<string, unknown>)).toBe(false);

    const created: Artifact = {
      id: 'x1',
      projectId: 'p1',
      chatId: null,
      agentId: null,
      title: 'Architecture Notes',
      type: 'document',
      mimeType: 'text/markdown',
      content: '# Architecture\n',
      hasFile: false,
      version: 1,
      createdAt: '2026-10-01T08:00:00.000Z',
      updatedAt: '2026-10-01T08:00:00.000Z',
    };
    req.flush(created);

    expect(close).toHaveBeenCalledWith(created);
    httpMock.verify();
  });

  it('omits optional mimeType and projectId when left blank', () => {
    const { component, httpMock } = setup();
    component.form.patchValue({
      title: 'Quick snippet',
      type: 'code',
      content: 'const x = 1;',
    });

    component.create();

    const req = httpMock.expectOne(ARTIFACTS_URL);
    expect(req.request.body).toEqual({
      title: 'Quick snippet',
      type: 'code',
      content: 'const x = 1;',
    });
    req.flush({
      id: 'x2',
      projectId: null,
      chatId: null,
      agentId: null,
      title: 'Quick snippet',
      type: 'code',
      mimeType: null,
      content: 'const x = 1;',
      hasFile: false,
      version: 1,
      createdAt: '2026-10-01T08:00:00.000Z',
      updatedAt: '2026-10-01T08:00:00.000Z',
    });
    httpMock.verify();
  });

  it('does not submit when title or content is missing', () => {
    const { component, httpMock } = setup();
    component.form.patchValue({ title: '   ', content: 'hello' });

    component.create();
    httpMock.expectNone(ARTIFACTS_URL);
  });
});
