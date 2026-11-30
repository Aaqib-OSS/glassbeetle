import { HttpErrorResponse } from '@angular/common/http';
import { Injectable, signal } from '@angular/core';

import { ApiClient } from '../api/api-base';

/**
 * Which parts of the platform the running API actually serves.
 *
 * Every module under `apps/api/src/modules` serves routes today, but the UI is
 * built and shipped separately from the API and can be pointed at one that
 * does not serve a surface, which then answers 404. That matters beyond hiding
 * a nav entry: `agents.model_id` is a foreign
 * key into `models`, and the agents endpoint rejects any value that is not a
 * real model row with a 422 `MODEL_NOT_FOUND`. With no models endpoint there
 * is no way to create a model, so *no agent can be given one*.
 *
 * Without probing for this the UI would show every agent as misconfigured and
 * offer a field that can only ever fail — blaming the user for a capability
 * the backend has not shipped. The probe lets the UI say the true thing
 * instead.
 */
/** API surfaces besides the model catalogue that the Overview reports on. */
export type ProbedSurface = 'projects' | 'artifacts' | 'analytics';

/** `unknown` covers "not probed yet" and any failure that is not a definitive 404. */
export type SurfaceState = 'unknown' | 'available' | 'missing';

const SURFACE_PROBES: Record<ProbedSurface, { path: string; params?: Record<string, string> }> = {
  projects: { path: '/projects', params: { limit: '1' } },
  artifacts: { path: '/artifacts', params: { limit: '1' } },
  analytics: { path: '/analytics/usage' },
};

@Injectable({ providedIn: 'root' })
export class CapabilitiesService extends ApiClient {
  private readonly _modelsAvailable = signal(false);
  private readonly _probed = signal(false);

  /** True once a models endpoint answers, so agents can be given a model. */
  readonly modelsAvailable = this._modelsAvailable.asReadonly();
  readonly probed = this._probed.asReadonly();

  private readonly _surfaces = signal<Record<ProbedSurface, SurfaceState>>({
    projects: 'unknown',
    artifacts: 'unknown',
    analytics: 'unknown',
  });

  /** Probed state of each surface: only a 2xx is `available`, only a 404 is `missing`. */
  readonly surfaces = this._surfaces.asReadonly();

  /**
   * Probes once at startup.
   *
   * A 404 means the module is not wired up yet. Any other failure — the API
   * being down, a network error — says nothing about the capability, so it is
   * treated as "unknown" and left unavailable rather than being reported as a
   * missing feature.
   */
  probe(): void {
    for (const surface of Object.keys(SURFACE_PROBES) as ProbedSurface[]) {
      this.probeSurface(surface);
    }

    this.http.get(this.url('/models'), { params: { limit: 1 } }).subscribe({
      next: () => {
        this._modelsAvailable.set(true);
        this._probed.set(true);
      },
      error: (error: unknown) => {
        const status = error instanceof HttpErrorResponse ? error.status : undefined;

        this._modelsAvailable.set(false);
        // Only a definitive 404 counts as a completed probe; anything else may
        // simply mean the API was not reachable at that moment.
        this._probed.set(status === 404);
      },
    });
  }

  private probeSurface(surface: ProbedSurface): void {
    const probe = SURFACE_PROBES[surface];
    const options = probe.params ? { params: probe.params } : {};
    this.http.get(this.url(probe.path), options).subscribe({
      next: () => this.setSurface(surface, 'available'),
      error: (error: unknown) => {
        const status = error instanceof HttpErrorResponse ? error.status : undefined;
        // Same rule as the model probe: a network failure or a 5xx says nothing
        // about whether the module exists, so only a 404 counts as missing.
        this.setSurface(surface, status === 404 ? 'missing' : 'unknown');
      },
    });
  }

  private setSurface(surface: ProbedSurface, state: SurfaceState): void {
    this._surfaces.update((current) => ({ ...current, [surface]: state }));
  }
}
