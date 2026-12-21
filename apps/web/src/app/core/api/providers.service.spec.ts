import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';

import { environment } from '../../../environments/environment';
import type { Model, ModelDiscoverySummary } from './models.models';
import type { Provider, ProviderCredential } from './providers.models';
import { ProvidersService } from './providers.service';

const PROVIDERS_URL = `${environment.apiBaseUrl}/providers`;

const PROVIDER: Provider = {
  id: 'prov-1',
  name: 'Local Ollama',
  kind: 'ollama',
  isLocal: true,
  baseUrl: 'http://localhost:11434',
  enabled: true,
  createdAt: '2026-10-20T10:00:00.000Z',
  updatedAt: '2026-10-20T10:00:00.000Z',
};

const CREDENTIAL: ProviderCredential = {
  providerId: 'prov-1',
  configured: true,
  maskedPreview: 'sk-ant-…4f2a',
  createdAt: '2026-10-20T10:00:00.000Z',
  updatedAt: '2026-10-20T10:00:00.000Z',
};

const MODEL: Model = {
  id: 'mod-1',
  providerId: 'prov-1',
  modelIdentifier: 'qwen2.5:14b',
  displayName: 'Qwen 2.5 14B',
  source: 'manual',
  contextWindow: 32768,
  defaultTemperature: 0.7,
  defaultMaxTokens: 4096,
  enabled: true,
  createdAt: '2026-10-20T10:00:00.000Z',
  updatedAt: '2026-10-20T10:00:00.000Z',
};

function setup() {
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    providers: [provideHttpClient(), provideHttpClientTesting()],
  });

  return {
    providers: TestBed.inject(ProvidersService),
    httpMock: TestBed.inject(HttpTestingController),
  };
}

describe('ProvidersService', () => {
  it('lists providers with filters and pagination params', () => {
    const { providers, httpMock } = setup();
    let result: Provider[] = [];

    providers.list({ kind: 'ollama', enabled: true, limit: 20, offset: 0 }).subscribe((page) => {
      result = [...page.items];
    });

    const request = httpMock.expectOne((req) => req.url === PROVIDERS_URL);
    expect(request.request.method).toBe('GET');
    expect(request.request.params.get('kind')).toBe('ollama');
    expect(request.request.params.get('enabled')).toBe('true');
    expect(request.request.params.get('limit')).toBe('20');
    expect(request.request.params.get('offset')).toBe('0');

    request.flush({ items: [PROVIDER], total: 1, limit: 20, offset: 0 });
    expect(result).toEqual([PROVIDER]);
  });

  it('retrieves, creates, updates, and deletes a provider', () => {
    const { providers, httpMock } = setup();

    providers.get('prov-1').subscribe();
    const getReq = httpMock.expectOne(`${PROVIDERS_URL}/prov-1`);
    expect(getReq.request.method).toBe('GET');
    getReq.flush(PROVIDER);

    providers
      .create({ name: 'Local Ollama', kind: 'ollama', baseUrl: 'http://localhost:11434' })
      .subscribe();
    const createReq = httpMock.expectOne(PROVIDERS_URL);
    expect(createReq.request.method).toBe('POST');
    expect(createReq.request.body).toEqual({
      name: 'Local Ollama',
      kind: 'ollama',
      baseUrl: 'http://localhost:11434',
    });
    createReq.flush(PROVIDER);

    providers.update('prov-1', { enabled: false, baseUrl: null }).subscribe();
    const patchReq = httpMock.expectOne(`${PROVIDERS_URL}/prov-1`);
    expect(patchReq.request.method).toBe('PATCH');
    expect(patchReq.request.body).toEqual({ enabled: false, baseUrl: null });
    patchReq.flush({ ...PROVIDER, enabled: false });

    providers.remove('prov-1').subscribe();
    const delReq = httpMock.expectOne(`${PROVIDERS_URL}/prov-1`);
    expect(delReq.request.method).toBe('DELETE');
    delReq.flush(null);
  });

  describe('credentials', () => {
    it('returns credential metadata when configured', () => {
      const { providers, httpMock } = setup();
      let received: ProviderCredential | null | undefined;

      providers.getCredential('prov-1').subscribe((cred) => {
        received = cred;
      });

      const request = httpMock.expectOne(`${PROVIDERS_URL}/prov-1/credential`);
      expect(request.request.method).toBe('GET');
      request.flush(CREDENTIAL);

      expect(received).toEqual(CREDENTIAL);
    });

    it('turns a 404 into null when no credential is configured', () => {
      const { providers, httpMock } = setup();
      let received: ProviderCredential | null | undefined;

      providers.getCredential('prov-1').subscribe((cred) => {
        received = cred;
      });

      const request = httpMock.expectOne(`${PROVIDERS_URL}/prov-1/credential`);
      request.flush(
        { statusCode: 404, error: 'Not Found', code: 'NOT_FOUND', message: 'No credential' },
        { status: 404, statusText: 'Not Found' },
      );

      expect(received).toBeNull();
    });

    it('propagates non-404 errors when checking credential metadata', () => {
      const { providers, httpMock } = setup();
      let failedStatus: number | undefined;

      providers.getCredential('prov-1').subscribe({
        error: (err: { status?: number }) => {
          failedStatus = err.status;
        },
      });

      const request = httpMock.expectOne(`${PROVIDERS_URL}/prov-1/credential`);
      request.flush(
        { statusCode: 500, error: 'Internal Server Error', code: 'INTERNAL', message: 'boom' },
        { status: 500, statusText: 'Server Error' },
      );

      expect(failedStatus).toBe(500);
    });

    it('sends the credential secret in the PUT body and never in the URL', () => {
      const { providers, httpMock } = setup();
      const secret = 'sk-ant-api03-super-secret-value-4f2a';
      let received: ProviderCredential | undefined;

      providers.setCredential('prov-1', secret).subscribe((cred) => {
        received = cred;
      });

      const request = httpMock.expectOne(`${PROVIDERS_URL}/prov-1/credential`);
      expect(request.request.method).toBe('PUT');
      expect(request.request.urlWithParams).not.toContain(secret);
      expect(request.request.body).toEqual({ apiKey: secret });

      request.flush(CREDENTIAL);
      expect(received).toEqual(CREDENTIAL);
    });

    it('removes a credential with DELETE', () => {
      const { providers, httpMock } = setup();

      providers.removeCredential('prov-1').subscribe();

      const request = httpMock.expectOne(`${PROVIDERS_URL}/prov-1/credential`);
      expect(request.request.method).toBe('DELETE');
      request.flush(null);
    });
  });

  describe('provider models', () => {
    it('lists models for a provider with optional filters', () => {
      const { providers, httpMock } = setup();
      let items: readonly Model[] = [];

      providers.listModels('prov-1', { limit: 100, source: 'manual' }).subscribe((page) => {
        items = page.items;
      });

      const request = httpMock.expectOne((req) => req.url === `${PROVIDERS_URL}/prov-1/models`);
      expect(request.request.method).toBe('GET');
      expect(request.request.params.get('limit')).toBe('100');
      expect(request.request.params.get('source')).toBe('manual');
      request.flush({ items: [MODEL], total: 1, limit: 100, offset: 0 });

      expect(items).toEqual([MODEL]);
    });

    it('registers a manual model under a provider', () => {
      const { providers, httpMock } = setup();
      let created: Model | undefined;

      providers
        .registerModel('prov-1', {
          modelIdentifier: 'qwen2.5:14b',
          displayName: 'Qwen 2.5 14B',
          contextWindow: 32768,
        })
        .subscribe((model) => {
          created = model;
        });

      const request = httpMock.expectOne(`${PROVIDERS_URL}/prov-1/models`);
      expect(request.request.method).toBe('POST');
      expect(request.request.body).toEqual({
        modelIdentifier: 'qwen2.5:14b',
        displayName: 'Qwen 2.5 14B',
        contextWindow: 32768,
      });
      request.flush(MODEL);

      expect(created).toEqual(MODEL);
    });

    it('triggers model discovery for a provider', () => {
      const { providers, httpMock } = setup();
      const summary: ModelDiscoverySummary = {
        added: 2,
        updated: 0,
        unchanged: 1,
        disabled: 0,
        models: [MODEL],
      };
      let received: ModelDiscoverySummary | undefined;

      providers.discoverModels('prov-1').subscribe((result) => {
        received = result;
      });

      const request = httpMock.expectOne(`${PROVIDERS_URL}/prov-1/models/discover`);
      expect(request.request.method).toBe('POST');
      expect(request.request.body).toEqual({});
      request.flush(summary);

      expect(received).toEqual(summary);
    });
  });
});
