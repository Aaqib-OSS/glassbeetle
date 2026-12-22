import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { MatDialogRef } from '@angular/material/dialog';
import { vi } from 'vitest';

import { environment } from '../../../../environments/environment';
import type { Team } from '../../../core/api/teams.models';
import { TeamCreateDialog } from './team-create-dialog';

const TEAMS_URL = `${environment.apiBaseUrl}/teams`;

function setup() {
  const close = vi.fn();

  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    imports: [TeamCreateDialog],
    providers: [
      provideHttpClient(),
      provideHttpClientTesting(),
      { provide: MatDialogRef, useValue: { close } },
    ],
  });

  const httpMock = TestBed.inject(HttpTestingController);
  const fixture = TestBed.createComponent(TeamCreateDialog);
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

describe('TeamCreateDialog', () => {
  it('defaults to sequential strategy and 5 max turns', () => {
    const { component, httpMock, close } = setup();
    component.form.patchValue({ name: '  Research Desk  ' });

    component.create();

    const request = httpMock.expectOne(TEAMS_URL);
    expect(request.request.method).toBe('POST');
    expect(request.request.body).toEqual({
      name: 'Research Desk',
      strategy: 'sequential',
      maxTurnsPerInteraction: 5,
    });

    const created: Team = {
      id: 't1',
      name: 'Research Desk',
      description: null,
      memberCount: 0,
      strategy: 'sequential',
      maxTurnsPerInteraction: 5,
      createdAt: '2026-10-01T08:00:00.000Z',
      updatedAt: '2026-10-01T08:00:00.000Z',
    };
    request.flush(created);

    expect(close).toHaveBeenCalledWith(created);
    httpMock.verify();
  });

  it('sends the selected orchestration strategy and turn cap on create', () => {
    const { component, httpMock, close } = setup();
    component.form.patchValue({
      name: 'Triage Squad',
      strategy: 'coordinator',
      maxTurnsPerInteraction: 8,
    });

    component.create();

    const request = httpMock.expectOne(TEAMS_URL);
    expect(request.request.body).toEqual({
      name: 'Triage Squad',
      strategy: 'coordinator',
      maxTurnsPerInteraction: 8,
    });

    const created: Team = {
      id: 't2',
      name: 'Triage Squad',
      description: null,
      memberCount: 0,
      strategy: 'coordinator',
      maxTurnsPerInteraction: 8,
      createdAt: '2026-10-01T08:00:00.000Z',
      updatedAt: '2026-10-01T08:00:00.000Z',
    };
    request.flush(created);

    expect(close).toHaveBeenCalledWith(created);
    httpMock.verify();
  });

  it('refuses invalid turn caps without issuing a request', () => {
    const { component, httpMock } = setup();
    component.form.patchValue({ name: 'Valid Name', maxTurnsPerInteraction: 12 });

    expect(component.form.invalid).toBe(true);
    component.create();

    httpMock.expectNone(TEAMS_URL);
  });
});
