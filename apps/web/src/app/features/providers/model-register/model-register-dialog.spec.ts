import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { vi } from 'vitest';

import { environment } from '../../../../environments/environment';
import { ModelRegisterDialog } from './model-register-dialog';

const PROVIDER_ID = 'prov-1';
const MODELS_URL = `${environment.apiBaseUrl}/providers/${PROVIDER_ID}/models`;

function setup() {
  const close = vi.fn();

  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    imports: [ModelRegisterDialog],
    providers: [
      provideHttpClient(),
      provideHttpClientTesting(),
      { provide: MatDialogRef, useValue: { close } },
      {
        provide: MAT_DIALOG_DATA,
        useValue: { providerId: PROVIDER_ID, providerName: 'Local Ollama' },
      },
    ],
  });

  const httpMock = TestBed.inject(HttpTestingController);
  const fixture = TestBed.createComponent(ModelRegisterDialog);
  fixture.detectChanges();

  const component = fixture.componentInstance as unknown as {
    register: () => void;
    form: {
      patchValue: (value: Record<string, unknown>) => void;
    };
  };

  return { fixture, component, httpMock, close };
}

describe('ModelRegisterDialog', () => {
  it('registers a model and closes the dialog with the created model', () => {
    const { component, httpMock, close } = setup();
    component.form.patchValue({
      modelIdentifier: 'qwen2.5:14b',
      displayName: 'Qwen 2.5 14B',
      contextWindow: '32768',
    });

    component.register();

    const request = httpMock.expectOne(MODELS_URL);
    expect(request.request.method).toBe('POST');
    expect(request.request.body).toEqual({
      modelIdentifier: 'qwen2.5:14b',
      displayName: 'Qwen 2.5 14B',
      contextWindow: 32768,
      enabled: true,
    });

    const created = {
      id: 'm-1',
      providerId: PROVIDER_ID,
      modelIdentifier: 'qwen2.5:14b',
      displayName: 'Qwen 2.5 14B',
      source: 'manual',
      contextWindow: 32768,
      enabled: true,
    };
    request.flush(created);

    expect(close).toHaveBeenCalledWith(created);
  });

  it('surfaces a 409 duplicate model identifier error inline without closing', () => {
    const { fixture, component, httpMock, close } = setup();
    component.form.patchValue({
      modelIdentifier: 'qwen2.5:14b',
      displayName: 'Qwen 2.5 14B',
    });

    component.register();

    httpMock.expectOne(MODELS_URL).flush(
      {
        statusCode: 409,
        error: 'Conflict',
        code: 'MODEL_CONFLICT',
        message: 'Duplicate model identifier',
      },
      { status: 409, statusText: 'Conflict' },
    );
    fixture.detectChanges();

    expect(close).not.toHaveBeenCalled();
    const alert = (fixture.nativeElement as HTMLElement).querySelector('[role="alert"]');
    expect(alert?.textContent).toContain('qwen2.5:14b');
    expect(alert?.textContent).toContain('already registered');
  });
});
