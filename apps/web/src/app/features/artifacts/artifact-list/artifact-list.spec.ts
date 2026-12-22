import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { environment } from '../../../../environments/environment';
import type { Artifact } from '../../../core/api/artifacts.models';
import { AgentRosterService } from '../../../core/workspace/agent-roster.service';
import { ConversationsService } from '../../../core/workspace/conversations.service';
import { ArtifactList } from './artifact-list';

const ARTIFACTS_URL = `${environment.apiBaseUrl}/artifacts`;

const ITEMS: Artifact[] = [
  {
    id: 'x1',
    projectId: 'p1',
    chatId: null,
    agentId: 'a1',
    title: 'Architecture Spec',
    type: 'document',
    mimeType: 'text/markdown',
    hasFile: false,
    version: 3,
    createdAt: '2026-10-01T08:00:00.000Z',
    updatedAt: '2026-10-02T08:00:00.000Z',
  },
];

describe('ArtifactList', () => {
  it('renders listed artifacts with version badge and offers a New artifact action', () => {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      imports: [ArtifactList],
      providers: [
        provideRouter([]),
        provideHttpClient(),
        provideHttpClientTesting(),
        {
          provide: AgentRosterService,
          useValue: { agents: signal([{ id: 'a1', name: 'Architect' }]) },
        },
        {
          provide: ConversationsService,
          useValue: {
            projectName: (id: string) => (id === 'p1' ? 'Core' : null),
            projects: signal([{ id: 'p1', name: 'Core' }]),
          },
        },
      ],
    });

    const httpMock = TestBed.inject(HttpTestingController);
    const fixture = TestBed.createComponent(ArtifactList);
    fixture.detectChanges();

    httpMock
      .expectOne((r) => r.url === ARTIFACTS_URL)
      .flush({ items: ITEMS, total: ITEMS.length, limit: 20, offset: 0 });
    fixture.detectChanges();

    const element = fixture.nativeElement as HTMLElement;
    expect(element.textContent).toContain('New artifact');
    expect(element.textContent).toContain('Architecture Spec');
    expect(element.textContent).toContain('v3');
    expect(element.textContent).toContain('Architect');
    expect(element.textContent).toContain('Core');
    httpMock.verify();
  });
});
