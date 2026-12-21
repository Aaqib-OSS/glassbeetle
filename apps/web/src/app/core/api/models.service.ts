import { Injectable } from '@angular/core';
import { Observable } from 'rxjs';

import { ApiClient } from './api-base';
import { toHttpParams } from './http-params';
import type { Model, ModelListQuery, UpdateModelInput } from './models.models';
import type { PaginatedResponse } from './pagination';

/** `/api/v1/models` — the models registered across every provider. */
@Injectable({ providedIn: 'root' })
export class ModelsService extends ApiClient {
  list(query: ModelListQuery = {}): Observable<PaginatedResponse<Model>> {
    return this.http.get<PaginatedResponse<Model>>(this.url('/models'), {
      params: toHttpParams({ ...query }),
    });
  }

  get(modelId: string): Observable<Model> {
    return this.http.get<Model>(this.url(`/models/${modelId}`));
  }

  update(modelId: string, input: UpdateModelInput): Observable<Model> {
    return this.http.patch<Model>(this.url(`/models/${modelId}`), input);
  }

  remove(modelId: string): Observable<void> {
    return this.http.delete<void>(this.url(`/models/${modelId}`));
  }
}
