import { HttpErrorResponse } from '@angular/common/http';
import { Injectable } from '@angular/core';
import { Observable, catchError, of, throwError } from 'rxjs';

import { ApiClient } from './api-base';
import { toHttpParams } from './http-params';
import type {
  DiscoverModelsInput,
  Model,
  ModelDiscoverySummary,
  ProviderModelListQuery,
  RegisterModelInput,
} from './models.models';
import type { PaginatedResponse } from './pagination';
import type {
  CreateProviderInput,
  Provider,
  ProviderCredential,
  ProviderListQuery,
  UpdateProviderInput,
} from './providers.models';

/**
 * `/api/v1/providers`, `/api/v1/providers/:providerId/credential`, and
 * `/api/v1/providers/:providerId/models`.
 */
@Injectable({ providedIn: 'root' })
export class ProvidersService extends ApiClient {
  list(query: ProviderListQuery = {}): Observable<PaginatedResponse<Provider>> {
    return this.http.get<PaginatedResponse<Provider>>(this.url('/providers'), {
      params: toHttpParams({ ...query }),
    });
  }

  get(id: string): Observable<Provider> {
    return this.http.get<Provider>(this.url(`/providers/${id}`));
  }

  create(input: CreateProviderInput): Observable<Provider> {
    return this.http.post<Provider>(this.url('/providers'), input);
  }

  update(id: string, input: UpdateProviderInput): Observable<Provider> {
    return this.http.patch<Provider>(this.url(`/providers/${id}`), input);
  }

  remove(id: string): Observable<void> {
    return this.http.delete<void>(this.url(`/providers/${id}`));
  }

  /**
   * Reads credential metadata for a provider.
   *
   * The API answers 404 when no credential is stored yet; this turns that
   * expected absence into `null` while propagating transport or server errors.
   */
  getCredential(providerId: string): Observable<ProviderCredential | null> {
    return this.http.get<ProviderCredential>(this.url(`/providers/${providerId}/credential`)).pipe(
      catchError((error: unknown) => {
        if (error instanceof HttpErrorResponse && error.status === 404) {
          return of(null);
        }

        return throwError(() => error);
      }),
    );
  }

  /**
   * Stores or replaces a provider's encrypted API key.
   *
   * The secret is sent only in the JSON request body and is never returned;
   * the response contains only metadata and the masked preview.
   */
  setCredential(providerId: string, apiKey: string): Observable<ProviderCredential> {
    return this.http.put<ProviderCredential>(this.url(`/providers/${providerId}/credential`), {
      apiKey,
    });
  }

  removeCredential(providerId: string): Observable<void> {
    return this.http.delete<void>(this.url(`/providers/${providerId}/credential`));
  }

  listModels(
    providerId: string,
    query: ProviderModelListQuery = {},
  ): Observable<PaginatedResponse<Model>> {
    return this.http.get<PaginatedResponse<Model>>(this.url(`/providers/${providerId}/models`), {
      params: toHttpParams({ ...query }),
    });
  }

  registerModel(providerId: string, input: RegisterModelInput): Observable<Model> {
    return this.http.post<Model>(this.url(`/providers/${providerId}/models`), input);
  }

  discoverModels(
    providerId: string,
    input: DiscoverModelsInput = {},
  ): Observable<ModelDiscoverySummary> {
    return this.http.post<ModelDiscoverySummary>(
      this.url(`/providers/${providerId}/models/discover`),
      input,
    );
  }
}
