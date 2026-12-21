import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { MatDialog, MatDialogRef } from '@angular/material/dialog';
import { Router, provideRouter } from '@angular/router';
import { of } from 'rxjs';
import { vi } from 'vitest';

import { environment } from '../../../../environments/environment';
import type { Model, ModelDiscoverySummary } from '../../../core/api/models.models';
import type { Provider, ProviderCredential } from '../../../core/api/providers.models';
import { ProviderDetail } from './provider-detail';

const PROVIDER_ID = 'prov-1';
const PROVIDER_URL = `${environment.apiBaseUrl}/providers/${PROVIDER_ID}`;
const CREDENTIAL_URL = `${PROVIDER_URL}/credential`;
const MODELS_URL = `${PROVIDER_URL}/models`;
const DISCOVER_URL = `${MODELS_URL}/discover`;
const GLOBAL_MODELS_URL = `${environment.apiBaseUrl}/models`;

const PROVIDER: Provider = {
  id: PROVIDER_ID,
  name: 'Anthropic',
  kind: 'anthropic',
  isLocal: false,
  baseUrl: null,
  enabled: true,
  createdAt: '2026-10-20T09:00:00.000Z',
  updatedAt: '2026-10-20T10:00:00.000Z',
};

const CREDENTIAL: ProviderCredential = {
  providerId: PROVIDER_ID,
  configured: true,
  maskedPreview: 'sk-ant-…4f2a',
  createdAt: '2026-10-20T09:00:00.000Z',
  updatedAt: '2026-10-20T10:00:00.000Z',
};

const MODEL: Model = {
  id: 'm-1',
  providerId: PROVIDER_ID,
  modelIdentifier: 'claude-sonnet-5',
  displayName: 'Claude Sonnet 5',
  source: 'manual',
  contextWindow: 200000,
  enabled: true,
};

/** Lets the confirmation promise resolve before inspecting the HTTP request. */
function tick(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function setup(
  options: {
    provider?: Provider;
    credential?: ProviderCredential | null;
    models?: Model[];
  } = {},
) {
  const provider = options.provider ?? PROVIDER;
  const credential = options.credential === undefined ? CREDENTIAL : options.credential;
  const models = options.models ?? [MODEL];

  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    imports: [ProviderDetail],
    providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting()],
  });

  const httpMock = TestBed.inject(HttpTestingController);
  const fixture = TestBed.createComponent(ProviderDetail);
  fixture.componentRef.setInput('providerId', PROVIDER_ID);
  fixture.detectChanges();

  httpMock.expectOne(PROVIDER_URL).flush(provider);
  const credReq = httpMock.expectOne(CREDENTIAL_URL);
  if (credential) {
    credReq.flush(credential);
  } else {
    credReq.flush(
      { statusCode: 404, error: 'Not Found', code: 'NOT_FOUND', message: 'Not configured' },
      { status: 404, statusText: 'Not Found' },
    );
  }
  httpMock
    .expectOne((req) => req.url === MODELS_URL)
    .flush({ items: models, total: models.length, limit: 100, offset: 0 });
  fixture.detectChanges();

  const component = fixture.componentInstance as unknown as {
    startCredentialEdit: () => void;
    saveCredential: () => void;
    removeCredential: () => Promise<void>;
    discoverModels: () => void;
    toggleModelEnabled: (model: Model, enabled: boolean) => Promise<void>;
    removeModel: (model: Model) => Promise<void>;
    buildPatch: () => Record<string, unknown>;
    credentialControl: { setValue: (v: string) => void; value: string };
    form: {
      patchValue: (value: Record<string, unknown>) => void;
      controls: {
        kind: { setValue: (v: string) => void };
        baseUrl: { invalid: boolean; hasError: (err: string) => boolean };
        isLocal: { disabled: boolean; value: boolean };
      };
    };
  };

  return { fixture, component, httpMock };
}

describe('ProviderDetail', () => {
  it('renders provider metadata, masked credential preview, unverified note, and models', () => {
    const { fixture } = setup();
    const text = (fixture.nativeElement as HTMLElement).textContent ?? '';

    expect(text).toContain('Anthropic');
    expect(text).toContain('sk-ant-…4f2a');
    expect(text).toContain('has not been verified');
    expect(text).toContain('Claude Sonnet 5');
    expect(text).toContain('claude-sonnet-5');
  });

  describe('credentials', () => {
    it('saves a key via PUT body, shows only the masked preview, and wipes the input', () => {
      const { fixture, component, httpMock } = setup({ credential: null });
      const secret = 'sk-ant-api03-very-secret-token-9876';

      component.startCredentialEdit();
      fixture.detectChanges();
      component.credentialControl.setValue(secret);
      component.saveCredential();

      const request = httpMock.expectOne(CREDENTIAL_URL);
      expect(request.request.method).toBe('PUT');
      expect(request.request.urlWithParams).not.toContain(secret);
      expect(request.request.body).toEqual({ apiKey: secret });

      request.flush({ ...CREDENTIAL, maskedPreview: 'sk-ant-…9876' });
      fixture.detectChanges();

      expect(component.credentialControl.value).toBe('');
      const text = (fixture.nativeElement as HTMLElement).textContent ?? '';
      expect(text).toContain('sk-ant-…9876');
      expect(text).not.toContain(secret);
    });

    it('wipes the credential input even when saving fails', () => {
      const { component, httpMock } = setup({ credential: null });
      const secret = 'sk-ant-api03-fail-secret-1111';

      component.startCredentialEdit();
      component.credentialControl.setValue(secret);
      component.saveCredential();

      httpMock
        .expectOne(CREDENTIAL_URL)
        .flush(
          { statusCode: 400, error: 'Bad Request', code: 'VALIDATION_ERROR', message: 'Invalid' },
          { status: 400, statusText: 'Bad Request' },
        );

      expect(component.credentialControl.value).toBe('');
    });

    it('removes a stored credential after confirmation', async () => {
      const { fixture, component, httpMock } = setup();
      const dialog = TestBed.inject(MatDialog);
      vi.spyOn(dialog, 'open').mockReturnValue({
        afterClosed: () => of(true),
      } as MatDialogRef<unknown>);

      const pending = component.removeCredential();
      await tick();
      const request = httpMock.expectOne(CREDENTIAL_URL);
      expect(request.request.method).toBe('DELETE');
      request.flush(null);
      await pending;
      fixture.detectChanges();

      const text = (fixture.nativeElement as HTMLElement).textContent ?? '';
      expect(text).toContain('No key configured');
      expect(text).not.toContain('sk-ant-…4f2a');
    });
  });

  describe('model discovery and lifecycle', () => {
    it('discovers models and renders the reconciliation summary', () => {
      const { fixture, component, httpMock } = setup({ models: [] });
      const discovered: Model = {
        ...MODEL,
        id: 'm-2',
        source: 'discovered',
        modelIdentifier: 'claude-opus-5',
        displayName: 'Claude Opus 5',
      };
      const summary: ModelDiscoverySummary = {
        added: 1,
        updated: 0,
        unchanged: 0,
        disabled: 0,
        models: [discovered],
      };

      component.discoverModels();
      const request = httpMock.expectOne(DISCOVER_URL);
      expect(request.request.method).toBe('POST');
      request.flush(summary);

      // Catalog refresh triggered after discovery.
      httpMock
        .expectOne((req) => req.url === GLOBAL_MODELS_URL)
        .flush({ items: [discovered], total: 1, limit: 100, offset: 0 });
      fixture.detectChanges();

      const text = (fixture.nativeElement as HTMLElement).textContent ?? '';
      expect(text).toContain('1 added');
      expect(text).toContain('Claude Opus 5');
      expect(text).toContain('Discovered');
    });

    it('surfaces discovery failures inline without throwing', () => {
      const { fixture, component, httpMock } = setup();

      component.discoverModels();
      httpMock.expectOne(DISCOVER_URL).flush(
        {
          statusCode: 502,
          error: 'Bad Gateway',
          code: 'PROVIDER_AUTH_FAILED',
          message: 'Provider rejected the API key.',
        },
        { status: 502, statusText: 'Bad Gateway' },
      );
      fixture.detectChanges();

      const alert = (fixture.nativeElement as HTMLElement).querySelector('[role="alert"]');
      expect(alert?.textContent).toContain('Provider rejected the API key.');
    });

    it('toggles model enabled state via PATCH /models/:modelId', async () => {
      const { component, httpMock } = setup();

      const pending = component.toggleModelEnabled(MODEL, false);
      const patchReq = httpMock.expectOne(`${GLOBAL_MODELS_URL}/${MODEL.id}`);
      expect(patchReq.request.method).toBe('PATCH');
      expect(patchReq.request.body).toEqual({ enabled: false });
      patchReq.flush({ ...MODEL, enabled: false });
      await pending;

      httpMock
        .expectOne((req) => req.url === GLOBAL_MODELS_URL)
        .flush({ items: [{ ...MODEL, enabled: false }], total: 1, limit: 100, offset: 0 });
    });

    it('removes a model via DELETE /models/:modelId after confirmation', async () => {
      const { fixture, component, httpMock } = setup();
      const dialog = TestBed.inject(MatDialog);
      vi.spyOn(dialog, 'open').mockReturnValue({
        afterClosed: () => of(true),
      } as MatDialogRef<unknown>);

      const pending = component.removeModel(MODEL);
      await tick();
      const delReq = httpMock.expectOne(`${GLOBAL_MODELS_URL}/${MODEL.id}`);
      expect(delReq.request.method).toBe('DELETE');
      delReq.flush(null);
      await pending;

      httpMock
        .expectOne((req) => req.url === GLOBAL_MODELS_URL)
        .flush({ items: [], total: 0, limit: 100, offset: 0 });
      fixture.detectChanges();

      const text = (fixture.nativeElement as HTMLElement).textContent ?? '';
      expect(text).toContain('No models registered');
    });
  });

  describe('settings validation and patching', () => {
    it('requires baseUrl and locks isLocal when switching kind to ollama', () => {
      const { component } = setup();

      expect(component.form.controls.baseUrl.invalid).toBe(false);
      component.form.controls.kind.setValue('ollama');

      expect(component.form.controls.baseUrl.hasError('required')).toBe(true);
      expect(component.form.controls.isLocal.disabled).toBe(true);
      expect(component.form.controls.isLocal.value).toBe(true);
    });

    it('sends only changed fields and uses null when clearing baseUrl on hosted kinds', () => {
      const { component } = setup({
        provider: { ...PROVIDER, baseUrl: 'https://proxy.example.com' },
      });

      expect(component.buildPatch()).toEqual({});

      component.form.patchValue({ baseUrl: '   ', enabled: false });
      expect(component.buildPatch()).toEqual({ baseUrl: null, enabled: false });
    });

    it('warns that models and credentials are deleted when removing a provider', async () => {
      const { fixture, httpMock } = setup();
      const dialog = TestBed.inject(MatDialog);
      const router = TestBed.inject(Router);
      const navigateSpy = vi.spyOn(router, 'navigate').mockResolvedValue(true);
      const openSpy = vi.spyOn(dialog, 'open').mockReturnValue({
        afterClosed: () => of(true),
      } as MatDialogRef<unknown>);

      const removeProvider = (
        fixture.componentInstance as unknown as { removeProvider: () => Promise<void> }
      ).removeProvider.bind(fixture.componentInstance);

      const pending = removeProvider();
      await tick();

      const dialogData = openSpy.mock.calls[0]?.[1]?.data as { message?: string } | undefined;
      expect(dialogData?.message).toContain('models');
      expect(dialogData?.message).toContain('credential');

      const delReq = httpMock.expectOne(PROVIDER_URL);
      expect(delReq.request.method).toBe('DELETE');
      delReq.flush(null);
      await pending;

      httpMock
        .expectOne((req) => req.url === GLOBAL_MODELS_URL)
        .flush({ items: [], total: 0, limit: 100, offset: 0 });

      expect(navigateSpy).toHaveBeenCalledWith(['/providers']);
    });
  });
});
