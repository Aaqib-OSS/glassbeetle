import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { MatDialogRef } from '@angular/material/dialog';
import { vi } from 'vitest';

import { environment } from '../../../../environments/environment';
import { ProviderCreateDialog } from './provider-create-dialog';

const PROVIDERS_URL = `${environment.apiBaseUrl}/providers`;

function setup() {
  const close = vi.fn();

  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    imports: [ProviderCreateDialog],
    providers: [
      provideHttpClient(),
      provideHttpClientTesting(),
      { provide: MatDialogRef, useValue: { close } },
    ],
  });

  const httpMock = TestBed.inject(HttpTestingController);
  const fixture = TestBed.createComponent(ProviderCreateDialog);
  fixture.detectChanges();

  const component = fixture.componentInstance as unknown as {
    create: () => void;
    form: {
      invalid: boolean;
      patchValue: (value: Record<string, unknown>) => void;
      controls: {
        kind: { setValue: (v: string) => void };
        baseUrl: { invalid: boolean; hasError: (err: string) => boolean };
        isLocal: { disabled: boolean; value: boolean };
      };
    };
  };

  return { fixture, component, httpMock, close };
}

describe('ProviderCreateDialog', () => {
  it('requires baseUrl for ollama, lmstudio, and openai_compatible before submit', () => {
    const { component } = setup();
    component.form.patchValue({ name: 'Test' });

    // Default kind is anthropic: baseUrl optional.
    expect(component.form.invalid).toBe(false);

    for (const kind of ['ollama', 'lmstudio', 'openai_compatible'] as const) {
      component.form.controls.kind.setValue(kind);
      expect(component.form.controls.baseUrl.hasError('required')).toBe(true);
      expect(component.form.invalid).toBe(true);
    }

    // Switching back to openai clears requiredness.
    component.form.controls.kind.setValue('openai');
    expect(component.form.controls.baseUrl.invalid).toBe(false);
    expect(component.form.invalid).toBe(false);
  });

  it('rejects non-http(s) base URLs', () => {
    const { component } = setup();
    component.form.patchValue({ name: 'Ollama', kind: 'ollama', baseUrl: 'ftp://localhost:11434' });

    expect(component.form.controls.baseUrl.hasError('httpUrl')).toBe(true);
    expect(component.form.invalid).toBe(true);
  });

  it('creates an ollama provider with a loopback URL and closes with the result', () => {
    const { component, httpMock, close } = setup();
    component.form.controls.kind.setValue('ollama');
    component.form.patchValue({
      name: 'Local Ollama',
      baseUrl: 'http://localhost:11434',
    });

    expect(component.form.controls.isLocal.disabled).toBe(true);
    expect(component.form.invalid).toBe(false);

    component.create();

    const request = httpMock.expectOne(PROVIDERS_URL);
    expect(request.request.method).toBe('POST');
    expect(request.request.body).toEqual({
      name: 'Local Ollama',
      kind: 'ollama',
      baseUrl: 'http://localhost:11434',
      enabled: true,
    });

    const created = {
      id: 'p-1',
      name: 'Local Ollama',
      kind: 'ollama',
      isLocal: true,
      baseUrl: 'http://localhost:11434',
      enabled: true,
      createdAt: '2026-10-20T09:00:00.000Z',
      updatedAt: '2026-10-20T09:00:00.000Z',
    };
    request.flush(created);

    expect(close).toHaveBeenCalledWith(created);
  });
});
