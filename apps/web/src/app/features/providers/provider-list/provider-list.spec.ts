import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { environment } from '../../../../environments/environment';
import type { Provider, ProviderCredential } from '../../../core/api/providers.models';
import { ProviderList } from './provider-list';

const PROVIDERS_URL = `${environment.apiBaseUrl}/providers`;

const ANTHROPIC: Provider = {
  id: 'p-anthropic',
  name: 'Anthropic',
  kind: 'anthropic',
  isLocal: false,
  baseUrl: null,
  enabled: true,
  createdAt: '2026-10-20T09:00:00.000Z',
  updatedAt: '2026-10-20T10:00:00.000Z',
};

const OLLAMA: Provider = {
  id: 'p-ollama',
  name: 'Local Ollama',
  kind: 'ollama',
  isLocal: true,
  baseUrl: 'http://localhost:11434',
  enabled: false,
  createdAt: '2026-10-20T09:00:00.000Z',
  updatedAt: '2026-10-20T10:00:00.000Z',
};

const ANTHROPIC_CREDENTIAL: ProviderCredential = {
  providerId: 'p-anthropic',
  configured: true,
  maskedPreview: 'sk-ant-…4f2a',
  createdAt: '2026-10-20T09:00:00.000Z',
  updatedAt: '2026-10-20T10:00:00.000Z',
};

function setup() {
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    imports: [ProviderList],
    providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting()],
  });

  const httpMock = TestBed.inject(HttpTestingController);
  const fixture = TestBed.createComponent(ProviderList);
  fixture.detectChanges();

  return { fixture, httpMock };
}

describe('ProviderList', () => {
  it('lists configured providers with kind, enabled status, and credential state', () => {
    const { fixture, httpMock } = setup();

    httpMock
      .expectOne((req) => req.url === PROVIDERS_URL)
      .flush({ items: [ANTHROPIC, OLLAMA], total: 2, limit: 25, offset: 0 });
    fixture.detectChanges();

    httpMock.expectOne(`${PROVIDERS_URL}/p-anthropic/credential`).flush(ANTHROPIC_CREDENTIAL);
    httpMock
      .expectOne(`${PROVIDERS_URL}/p-ollama/credential`)
      .flush(
        { statusCode: 404, error: 'Not Found', code: 'NOT_FOUND', message: 'Not configured' },
        { status: 404, statusText: 'Not Found' },
      );
    fixture.detectChanges();

    const text = (fixture.nativeElement as HTMLElement).textContent ?? '';
    expect(text).toContain('Anthropic');
    expect(text).toContain('Local Ollama');
    expect(text).toContain('http://localhost:11434');
    expect(text).toContain('Enabled');
    expect(text).toContain('Disabled');
    expect(text).toContain('sk-ant-…4f2a');
    expect(text).toContain('No key');
  });

  it('shows an empty state when no providers are configured', () => {
    const { fixture, httpMock } = setup();

    httpMock
      .expectOne((req) => req.url === PROVIDERS_URL)
      .flush({ items: [], total: 0, limit: 25, offset: 0 });
    fixture.detectChanges();

    const text = (fixture.nativeElement as HTMLElement).textContent ?? '';
    expect(text).toContain('No providers configured');
  });

  it('shows a load failure state when the API fails', () => {
    const { fixture, httpMock } = setup();

    httpMock
      .expectOne((req) => req.url === PROVIDERS_URL)
      .flush(
        { statusCode: 500, error: 'Internal Server Error', code: 'INTERNAL', message: 'DB down' },
        { status: 500, statusText: 'Server Error' },
      );
    fixture.detectChanges();

    const text = (fixture.nativeElement as HTMLElement).textContent ?? '';
    expect(text).toContain('Could not load providers');
    expect(text).toContain('DB down');
  });

  it('passes kind and enabled filters to GET /providers', () => {
    const { fixture, httpMock } = setup();

    httpMock
      .expectOne((req) => req.url === PROVIDERS_URL)
      .flush({ items: [], total: 0, limit: 25, offset: 0 });
    fixture.detectChanges();

    const component = fixture.componentInstance as unknown as {
      setKindFilter: (kind: string) => void;
      setEnabledFilter: (enabled: string) => void;
    };

    component.setKindFilter('ollama');
    fixture.detectChanges();
    const kindReq = httpMock.expectOne((req) => req.url === PROVIDERS_URL);
    expect(kindReq.request.params.get('kind')).toBe('ollama');
    kindReq.flush({ items: [], total: 0, limit: 25, offset: 0 });

    component.setEnabledFilter('enabled');
    fixture.detectChanges();
    const enabledReq = httpMock.expectOne((req) => req.url === PROVIDERS_URL);
    expect(enabledReq.request.params.get('kind')).toBe('ollama');
    expect(enabledReq.request.params.get('enabled')).toBe('true');
    enabledReq.flush({ items: [], total: 0, limit: 25, offset: 0 });
  });
});
