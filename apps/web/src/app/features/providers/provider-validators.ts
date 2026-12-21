import type { AbstractControl, ValidationErrors, ValidatorFn } from '@angular/forms';

/**
 * Accepts empty values (leaving requiredness to `Validators.required`) and
 * otherwise requires a valid `http://` or `https://` URL.
 *
 * Mirrors `CreateProviderDto` / `UpdateProviderDto` on the API, which allow
 * loopback hosts without a TLD (e.g. `http://localhost:11434`).
 */
export function httpUrlValidator(): ValidatorFn {
  return (control: AbstractControl): ValidationErrors | null => {
    const raw = typeof control.value === 'string' ? control.value.trim() : '';
    if (!raw) {
      return null;
    }

    try {
      const parsed = new URL(raw);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        return null;
      }
    } catch {
      // Fall through to validation error.
    }

    return { httpUrl: true };
  };
}

/**
 * Rejects whitespace-only strings while allowing `Validators.required` to own
 * the empty state consistently.
 */
export function nonBlankValidator(): ValidatorFn {
  return (control: AbstractControl): ValidationErrors | null => {
    if (typeof control.value !== 'string') {
      return null;
    }

    return control.value.trim().length > 0 ? null : { required: true };
  };
}

/**
 * Validates optional integer fields (`contextWindow`, `defaultMaxTokens`).
 * Empty strings and `null` are valid; numeric values must be integers `>= min`.
 */
export function optionalIntMinValidator(min: number): ValidatorFn {
  return (control: AbstractControl): ValidationErrors | null => {
    const raw = control.value;
    if (raw === null || raw === undefined || String(raw).trim() === '') {
      return null;
    }

    const parsed = Number(raw);
    if (!Number.isInteger(parsed) || parsed < min) {
      return { intMin: { min } };
    }

    return null;
  };
}

/**
 * Validates optional non-negative floating-point fields (`defaultTemperature`).
 */
export function optionalNumberMinValidator(min: number): ValidatorFn {
  return (control: AbstractControl): ValidationErrors | null => {
    const raw = control.value;
    if (raw === null || raw === undefined || String(raw).trim() === '') {
      return null;
    }

    const parsed = Number(raw);
    if (!Number.isFinite(parsed) || parsed < min) {
      return { numberMin: { min } };
    }

    return null;
  };
}
