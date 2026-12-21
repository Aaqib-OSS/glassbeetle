import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';

import { environment } from '../../../environments/environment';
import type { Model } from './models.models';
import { ModelsService } from './models.service';

const MODELS_URL = `${environment.apiBaseUrl}/models`;

const MODEL: Model = {
  id: 'm1',
  providerId: 'p1',
  modelIdentifier: 'claude-sonnet-5',
  displayName: 'Claude Sonnet 5',
  source: 'manual',
  contextWindow: 200000,
  enabled: true,
};

function setup() {
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    providers: [provideHttpClient(), provideHttpClientTesting()],
  });

  return {
    models: TestBed.inject(ModelsService),
    httpMock: TestBed.inject(HttpTestingController),
  };
}

describe('ModelsService', () => {
  it('lists models with query parameters', () => {
    const { models, httpMock } = setup();
    let result: readonly Model[] = [];

    models.list({ providerId: 'p1', enabled: true, limit: 50 }).subscribe((page) => {
      result = page.items;
    });

    const request = httpMock.expectOne((req) => req.url === MODELS_URL);
    expect(request.request.method).toBe('GET');
    expect(request.request.params.get('providerId')).toBe('p1');
    expect(request.request.params.get('enabled')).toBe('true');
    expect(request.request.params.get('limit')).toBe('50');
    request.flush({ items: [MODEL], total: 1, limit: 50, offset: 0 });

    expect(result).toEqual([MODEL]);
  });

  it('retrieves a single model by id', () => {
    const { models, httpMock } = setup();

    models.get('m1').subscribe();

    const request = httpMock.expectOne(`${MODELS_URL}/m1`);
    expect(request.request.method).toBe('GET');
    request.flush(MODEL);
  });

  it('updates a model with PATCH', () => {
    const { models, httpMock } = setup();

    models.update('m1', { enabled: false }).subscribe();

    const request = httpMock.expectOne(`${MODELS_URL}/m1`);
    expect(request.request.method).toBe('PATCH');
    expect(request.request.body).toEqual({ enabled: false });
    request.flush({ ...MODEL, enabled: false });
  });

  it('removes a model with DELETE', () => {
    const { models, httpMock } = setup();

    models.remove('m1').subscribe();

    const request = httpMock.expectOne(`${MODELS_URL}/m1`);
    expect(request.request.method).toBe('DELETE');
    request.flush(null);
  });
});
