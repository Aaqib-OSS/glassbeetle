import type { ApiErrorResponse } from '../../common/http/api-error.js';
import { titleForStatus } from '../../common/http/api-error.js';
import { nowIso } from '../../common/persistence/timestamps.js';
import type { StreamErrorPayload } from '../types/streaming.js';
import {
  AuthenticationError,
  AuthorizationError,
  ConnectionFailedError,
  ContentFilteredError,
  ContextLengthExceededError,
  InvalidRequestError,
  ModelNotFoundError,
  ModelAdapterError,
  ProviderUnavailableError,
  RateLimitError,
  RequestAbortedError,
  RequestTimeoutError,
  UnknownModelAdapterError,
} from './model-adapter-error.js';
import {
  extractSafeErrorMessage,
  redactSecrets,
  sanitizeErrorCause,
} from './redact-error.js';

/**
 * Transforms a {@link ModelAdapterError} into the standardized {@link ApiErrorResponse}
 * envelope returned by HTTP endpoints.
 *
 * @param error - The normalised model adapter error.
 * @param path - The request path where the error occurred.
 * @param timestamp - The time to report. `HttpExceptionFilter` passes the one
 * it computed for the request, so the envelope agrees with it; omitted, the
 * current time is used.
 */
export function toApiErrorResponse(
  error: ModelAdapterError,
  path: string,
  timestamp: string = nowIso(),
): ApiErrorResponse {
  return {
    statusCode: error.statusCode,
    error: titleForStatus(error.statusCode),
    code: error.code,
    message: error.message,
    path,
    timestamp,
  };
}

/**
 * Transforms any error occurring mid-stream into the wire-safe {@link StreamErrorPayload}.
 *
 * Guarantees:
 * - Credentials and raw upstream error bodies are strictly omitted.
 * - Conforms to the realtime transport SSE specification.
 *
 * @param error - The error to format for in-band streaming.
 */
export function toStreamErrorPayload(error: unknown): StreamErrorPayload {
  if (error instanceof ModelAdapterError) {
    return {
      code: error.code,
      message: error.message,
      retryable: error.retryable,
      ...(error.providerKind ? { providerKind: error.providerKind } : {}),
      ...(error.modelIdentifier ? { model: error.modelIdentifier } : {}),
      ...(error.retryAfterSeconds !== undefined
        ? { retryAfterSeconds: error.retryAfterSeconds }
        : {}),
    };
  }

  return {
    code: 'UNKNOWN_ERROR',
    message: 'An unexpected error occurred during generation.',
    retryable: false,
  };
}

/**
 * Input configuration for normalising an upstream provider error.
 */
export interface NormalizeProviderErrorInput {
  /** The provider kind encountering the failure (e.g. 'anthropic', 'openai', 'google', 'ollama') */
  readonly providerKind: string;
  /** HTTP response status code from upstream if available */
  readonly status?: number;
  /** Raw parsed or unparsed response body */
  readonly errorBody?: unknown;
  /** Raw error message if known */
  readonly rawMessage?: string;
  /** Target model identifier */
  readonly model?: string;
  /** Root cause error (e.g. Fetch error, AbortError, or Network error) */
  readonly cause?: unknown;
  /** Optional response headers or Retry-After header */
  readonly headers?: Record<string, string | string[] | undefined> | Headers;
  /** Known secrets to redact */
  readonly knownSecrets?: readonly string[];
}

/**
 * Helper function that adapters can use to normalise raw network or upstream
 * responses into typed {@link ModelAdapterError} instances.
 */
export function normalizeProviderError(
  input: NormalizeProviderErrorInput,
): ModelAdapterError {
  const { providerKind, status, errorBody, model, cause, knownSecrets } = input;
  const sanitizedCause = sanitizeErrorCause(cause, knownSecrets);

  // 1. If it's already a ModelAdapterError, return it directly
  if (cause instanceof ModelAdapterError) {
    return cause;
  }

  // 2. Client cancellation / AbortSignal
  if (
    status === 499 ||
    (cause instanceof Error && cause.name === 'AbortError') ||
    (typeof cause === 'object' &&
      cause !== null &&
      (cause as { code?: unknown }).code === 'ABORT_ERR')
  ) {
    return new RequestAbortedError(
      'The model request was aborted.',
      providerKind,
      { cause: sanitizedCause, modelIdentifier: model },
    );
  }

  // 3. Network connection failures (e.g. daemon down or network unreachable)
  const causeCode =
    typeof cause === 'object' && cause !== null
      ? (cause as { code?: unknown }).code
      : undefined;
  const causeMsg =
    cause instanceof Error
      ? cause.message
      : typeof cause === 'string'
        ? cause
        : '';

  if (
    causeCode === 'ECONNREFUSED' ||
    causeCode === 'ENOTFOUND' ||
    causeCode === 'ECONNRESET' ||
    causeCode === 'EAI_AGAIN' ||
    causeMsg.toLowerCase().includes('fetch failed') ||
    causeMsg.toLowerCase().includes('network error')
  ) {
    const isLocalOllama = providerKind === 'ollama';
    const message = isLocalOllama
      ? 'Ollama is not running at http://localhost:11434. Please ensure the Ollama daemon is started.'
      : `Failed to connect to ${providerKind} endpoint. Check network connectivity.`;

    return new ConnectionFailedError(message, providerKind, sanitizedCause, {
      modelIdentifier: model,
    });
  }

  // 4. Timeout
  if (
    status === 504 ||
    causeCode === 'ETIMEDOUT' ||
    causeMsg.toLowerCase().includes('timed out') ||
    causeMsg.toLowerCase().includes('timeout')
  ) {
    return new RequestTimeoutError(
      `Request to ${providerKind} timed out.`,
      providerKind,
      sanitizedCause,
      { modelIdentifier: model },
    );
  }

  // Extract a user-safe message from errorBody or rawMessage
  const extracted =
    input.rawMessage ??
    extractSafeErrorMessage(
      errorBody,
      'Provider request failed.',
      knownSecrets,
    );
  const safeMessage = redactSecrets(extracted, knownSecrets);
  const lowerMsg = safeMessage.toLowerCase();

  // 5. Rate limit (429 or quota / rate limit keywords)
  if (
    status === 429 ||
    lowerMsg.includes('rate limit') ||
    lowerMsg.includes('resource_exhausted') ||
    lowerMsg.includes('insufficient_quota') ||
    lowerMsg.includes('quota exceeded')
  ) {
    let retryAfterSeconds: number | undefined;

    // Try extracting from Retry-After header
    if (input.headers) {
      const headerVal =
        input.headers instanceof Headers
          ? input.headers.get('retry-after')
          : input.headers['retry-after'];
      if (typeof headerVal === 'string') {
        const parsed = parseInt(headerVal, 10);
        if (!isNaN(parsed) && parsed > 0) {
          retryAfterSeconds = parsed;
        }
      }
    }

    return new RateLimitError(
      `${providerKind} rate limit exceeded: ${safeMessage}`,
      providerKind,
      { retryAfterSeconds, cause: sanitizedCause, modelIdentifier: model },
    );
  }

  // 6. Authentication & Authorization (401 / 403)
  if (
    status === 401 ||
    status === 403 ||
    lowerMsg.includes('invalid_api_key') ||
    lowerMsg.includes('unauthenticated') ||
    lowerMsg.includes('api key not valid')
  ) {
    if (
      status === 403 ||
      lowerMsg.includes('permission_denied') ||
      lowerMsg.includes('unauthorized model') ||
      lowerMsg.includes('access not granted')
    ) {
      return new AuthorizationError(
        `${providerKind} authorization failed: ${safeMessage}`,
        providerKind,
        { cause: sanitizedCause, modelIdentifier: model },
      );
    }

    return new AuthenticationError(
      `${providerKind} authentication failed: ${safeMessage}`,
      providerKind,
      { cause: sanitizedCause, modelIdentifier: model },
    );
  }

  // 7. Model not found (404 or missing/not pulled)
  if (
    status === 404 ||
    lowerMsg.includes('not found') ||
    lowerMsg.includes('try pulling') ||
    lowerMsg.includes('does not exist')
  ) {
    let message: string;
    if (providerKind === 'ollama' && model) {
      message = `Model "${model}" is not installed in Ollama. Run 'ollama pull ${model}' to install it.`;
    } else {
      message = `Model "${model ?? 'unknown'}" was not found for provider "${providerKind}".`;
    }

    return new ModelNotFoundError(model ?? 'unknown', providerKind, {
      message,
      cause: sanitizedCause,
    });
  }

  // 8. Content / Safety filtered (422 or Gemini safety block)
  if (
    status === 422 ||
    lowerMsg.includes('safety') ||
    lowerMsg.includes('blocked by safety') ||
    lowerMsg.includes('content filter') ||
    lowerMsg.includes('harm_category')
  ) {
    return new ContentFilteredError(
      `Generation was blocked by ${providerKind} safety or moderation filters.`,
      providerKind,
      { cause: sanitizedCause, modelIdentifier: model },
    );
  }

  // 9. Context length exceeded (413 or context tokens message in 400)
  if (
    status === 413 ||
    (status === 400 &&
      (lowerMsg.includes('context length') ||
        lowerMsg.includes('prompt is too long') ||
        lowerMsg.includes('maximum token') ||
        lowerMsg.includes('too many tokens') ||
        lowerMsg.includes('input token limit')))
  ) {
    return new ContextLengthExceededError(
      `${providerKind} context length exceeded: ${safeMessage}`,
      providerKind,
      { cause: sanitizedCause, modelIdentifier: model },
    );
  }

  // 10. Invalid request (400)
  if (status === 400) {
    return new InvalidRequestError(
      `${providerKind} rejected request: ${safeMessage}`,
      providerKind,
      { cause: sanitizedCause, modelIdentifier: model },
    );
  }

  // 11. Upstream unavailable (500, 502, 503, 529)
  if (status === 529 || (status !== undefined && status >= 500)) {
    return new ProviderUnavailableError(
      `${providerKind} service unavailable (HTTP ${status}): ${safeMessage}`,
      providerKind,
      sanitizedCause,
      { modelIdentifier: model },
    );
  }

  // 12. Fallback for unknown errors
  return new UnknownModelAdapterError(
    `${providerKind} error: ${safeMessage}`,
    providerKind,
    sanitizedCause,
    { modelIdentifier: model },
  );
}
