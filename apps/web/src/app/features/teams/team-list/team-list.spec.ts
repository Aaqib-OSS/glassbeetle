import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { environment } from '../../../../environments/environment';
import type { Team } from '../../../core/api/teams.models';
import { TeamList } from './team-list';

const TEAMS_URL = `${environment.apiBaseUrl}/teams`;

const TEAMS: Team[] = [
  {
    id: 't1',
    name: 'Research Desk',
    description: 'Finds sources',
    memberCount: 2,
    strategy: 'coordinator',
    maxTurnsPerInteraction: 6,
    createdAt: '2026-10-01T08:00:00.000Z',
    updatedAt: '2026-10-01T08:00:00.000Z',
  },
  {
    id: 't2',
    name: 'Broadcast Crew',
    description: null,
    memberCount: 3,
    strategy: 'broadcast',
    maxTurnsPerInteraction: 5,
    createdAt: '2026-10-01T08:00:00.000Z',
    updatedAt: '2026-10-01T08:00:00.000Z',
  },
];

describe('TeamList', () => {
  it('displays each team strategy pill alongside its member count', () => {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      imports: [TeamList],
      providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting()],
    });

    const httpMock = TestBed.inject(HttpTestingController);
    const fixture = TestBed.createComponent(TeamList);
    fixture.detectChanges();

    httpMock
      .expectOne((request) => request.url === TEAMS_URL)
      .flush({ items: TEAMS, total: TEAMS.length, limit: 20, offset: 0 });
    fixture.detectChanges();

    const pills = Array.from(
      (fixture.nativeElement as HTMLElement).querySelectorAll('.row__strategy'),
    ).map((element) => element.textContent?.trim());

    expect(pills).toEqual(['Coordinator', 'Broadcast']);
    httpMock.verify();
  });
});
