import { HttpStatus } from '@nestjs/common';

/**
 * Standardised error codes for model adapter failures.
 *
 * Every provider adapter maps its specific network, status, and payload
 * failures into one of these canonical codes.
 */
export type ModelAdapterErrorCode =
  | 'AUTHENTICATION_FAILED'
  | 'AUTHORIZATION_FAILED'
  | 'RATE_LIMIT_EXCEEDED'
  | 'INVALID_REQUEST'
  | 'MODEL_NOT_FOUND'
  | 'CONTENT_FILTERED'
  | 'CONTEXT_LENGTH_EXCEEDED'
  | 'PROVIDER_UNAVAILABLE'
  | 'CONNECTION_FAILED'
  | 'REQUEST_TIMEOUT'
  | 'REQUEST_ABORTED'
  | 'UNSUPPORTED_PROVIDER_KIND'
  | 'UNSUPPORTED_CAPABILITY'
  | 'UNKNOWN_ERROR';

/**
 * Maps a normalised {@link ModelAdapterErrorCode} to its canonical HTTP status code.
 *
 * ### Justification by Error Code:
 *
 * 1. **AUTHENTICATION_FAILED -> 502 Bad Gateway**:
 *    The client sent a valid request to Glassbeetle. The failure occurred between
 *    Glassbeetle and the external upstream provider due to an invalid or expired
 *    upstream API credential. Surfacing 401 Unauthorized to the client would
 *    erroneously imply that the user's Glassbeetle session expired, prompting an
 *    unexpected logout or login redirect in the Angular UI.
 *
 * 2. **AUTHORIZATION_FAILED -> 502 Bad Gateway**:
 *    The user is authorized within Glassbeetle, but the configured upstream credential
 *    lacks permission for the specific model or feature tier. Surfacing 403 Forbidden
 *    would imply the user lacks permission for Glassbeetle itself.
 *
 * 3. **RATE_LIMIT_EXCEEDED -> 429 Too Many Requests**:
 *    Standard HTTP status signaling capacity or quota exhaustion. Allows UI and
 *    orchestration to back off or show retry countdown.
 *
 * 4. **INVALID_REQUEST -> 400 Bad Request**:
 *    A hyperparameter or parameter structure sent by the client was rejected.
 *
 * 5. **MODEL_NOT_FOUND -> 404 Not Found**:
 *    The requested model identifier does not exist on the provider or has not been
 *    pulled locally in Ollama.
 *
 * 6. **CONTENT_FILTERED -> 422 Unprocessable Entity**:
 *    The request was syntactically valid, but semantic content was blocked by
 *    provider safety, harm, or moderation filters.
 *
 * 7. **CONTEXT_LENGTH_EXCEEDED -> 413 Payload Too Large**:
 *    The prompt and conversation history exceeded the model context window.
 *    Distinguishable from 400 so chat orchestration can automatically trigger
 *    context compaction (`chats.context_summary`).
 *
 * 8. **PROVIDER_UNAVAILABLE -> 503 Service Unavailable**:
 *    Upstream returned 5xx, maintenance, or overload (e.g. Anthropic 529). Transient
 *    and retryable.
 *
 * 9. **CONNECTION_FAILED -> 502 Bad Gateway**:
 *    Network connection refused or unreachable (e.g. Ollama daemon not running at
 *    localhost:11434).
 *
 * 10. **REQUEST_TIMEOUT -> 504 Gateway Timeout**:
 *     Provider response exceeded deadline.
 *
 * 11. **REQUEST_ABORTED -> 499 Client Closed Request**:
 *     Client aborted generation (e.g. closed tab or clicked Stop). Normal user
 *     behavior; never logged as a failure.
 *
 * 12. **UNSUPPORTED_PROVIDER_KIND -> 400 Bad Request**:
 *     Unknown provider kind requested.
 *
 * 13. **UNSUPPORTED_CAPABILITY -> 400 Bad Request**:
 *     Requested operation not supported by adapter.
 *
 * 14. **UNKNOWN_ERROR -> 502 Bad Gateway**:
 *     Unclassified upstream failure.
 */
export function mapErrorCodeToHttpStatus(code: ModelAdapterErrorCode): number {
  switch (code) {
    case 'AUTHENTICATION_FAILED':
    case 'AUTHORIZATION_FAILED':
    case 'CONNECTION_FAILED':
    case 'UNKNOWN_ERROR':
      return HttpStatus.BAD_GATEWAY; // 502

    case 'RATE_LIMIT_EXCEEDED':
      return HttpStatus.TOO_MANY_REQUESTS; // 429

    case 'INVALID_REQUEST':
    case 'UNSUPPORTED_PROVIDER_KIND':
    case 'UNSUPPORTED_CAPABILITY':
      return HttpStatus.BAD_REQUEST; // 400

    case 'MODEL_NOT_FOUND':
      return HttpStatus.NOT_FOUND; // 404

    case 'CONTENT_FILTERED':
      return HttpStatus.UNPROCESSABLE_ENTITY; // 422

    case 'CONTEXT_LENGTH_EXCEEDED':
      return HttpStatus.PAYLOAD_TOO_LARGE; // 413

    case 'PROVIDER_UNAVAILABLE':
      return HttpStatus.SERVICE_UNAVAILABLE; // 503

    case 'REQUEST_TIMEOUT':
      return HttpStatus.GATEWAY_TIMEOUT; // 504

    case 'REQUEST_ABORTED':
      return 499; // Client Closed Request
  }
}

/**
 * Options for constructing a {@link ModelAdapterError}.
 */
export interface ModelAdapterErrorOptions {
  /** User-safe human-readable explanation of the error */
  readonly message: string;
  /** Normalised machine-readable error code */
  readonly code: ModelAdapterErrorCode;
  /**
   * HTTP status for the REST representation. Defaults to
   * {@link mapErrorCodeToHttpStatus} for `code`; set it only to override the
   * status of one instance.
   */
  readonly statusCode?: number;
  /** Whether the request can be safely retried */
  readonly retryable?: boolean;
  /** The provider kind encountering the error */
  readonly providerKind?: string;
  /** Model identifier involved in the failure */
  readonly modelIdentifier?: string;
  /** Suggested retry delay in seconds if provided by upstream (e.g. RateLimit) */
  readonly retryAfterSeconds?: number;
  /** Whether the error represents client cancellation (normal user behavior, not an error to log) */
  readonly isCancellation?: boolean;
  /** Root underlying error (retained for server-side logging; never serialised to client) */
  readonly cause?: unknown;
}

/**
 * Base normalised error thrown by all model adapters.
 *
 * Prevents vendor-specific exception types and raw upstream error bodies
 * from leaking into application, HTTP, and orchestration layers.
 */
export class ModelAdapterError extends Error {
  readonly code: ModelAdapterErrorCode;
  readonly statusCode: number;
  readonly retryable: boolean;
  readonly providerKind?: string;
  readonly modelIdentifier?: string;
  readonly retryAfterSeconds?: number;
  readonly isCancellation: boolean;

  /**
   * Alias for `modelIdentifier` to align with streaming and adapter naming.
   */
  get model(): string | undefined {
    return this.modelIdentifier;
  }

  constructor(options: ModelAdapterErrorOptions) {
    super(options.message);
    this.name = this.constructor.name;
    this.code = options.code;
    this.statusCode =
      options.statusCode ?? mapErrorCodeToHttpStatus(options.code);
    this.retryable = options.retryable ?? false;
    this.providerKind = options.providerKind;
    this.modelIdentifier = options.modelIdentifier;
    this.retryAfterSeconds = options.retryAfterSeconds;
    this.isCancellation = options.isCancellation ?? false;

    // Retain cause for server-side logging without serializing to client.
    // Making it non-enumerable ensures Object.keys(), { ...err }, and JSON
    // serialization will NEVER expose raw upstream errors or credentials.
    if (options.cause !== undefined) {
      Object.defineProperty(this, 'cause', {
        value: options.cause,
        writable: true,
        enumerable: false,
        configurable: true,
      });
    }
  }

  /**
   * Safe serialization format.
   *
   * Crucial guarantee: `cause`, credentials, and raw upstream bodies are NEVER
   * included in the serialized output.
   */
  toJSON(): Record<string, unknown> {
    return {
      name: this.name,
      code: this.code,
      message: this.message,
      statusCode: this.statusCode,
      retryable: this.retryable,
      ...(this.providerKind !== undefined
        ? { providerKind: this.providerKind }
        : {}),
      ...(this.modelIdentifier !== undefined
        ? { modelIdentifier: this.modelIdentifier, model: this.modelIdentifier }
        : {}),
      ...(this.retryAfterSeconds !== undefined
        ? { retryAfterSeconds: this.retryAfterSeconds }
        : {}),
      ...(this.isCancellation ? { isCancellation: true } : {}),
    };
  }
}

/**
 * Thrown when credentials fail authentication with the provider.
 */
export class AuthenticationError extends ModelAdapterError {
  constructor(
    message = 'Provider authentication failed. Check credentials.',
    providerKind?: string,
    options?: { cause?: unknown; modelIdentifier?: string },
  ) {
    super({
      message,
      code: 'AUTHENTICATION_FAILED',
      retryable: false,
      providerKind,
      cause: options?.cause,
      modelIdentifier: options?.modelIdentifier,
    });
  }
}

/**
 * Thrown when credentials are authenticated but lack permissions for the requested model or tier.
 */
export class AuthorizationError extends ModelAdapterError {
  constructor(
    message = 'Provider authorization failed. Credential lacks permission for this model or tier.',
    providerKind?: string,
    options?: { cause?: unknown; modelIdentifier?: string },
  ) {
    super({
      message,
      code: 'AUTHORIZATION_FAILED',
      retryable: false,
      providerKind,
      cause: options?.cause,
      modelIdentifier: options?.modelIdentifier,
    });
  }
}

/**
 * Thrown when provider rate limits or quota are exceeded.
 */
export class RateLimitError extends ModelAdapterError {
  constructor(
    message = 'Provider rate limit exceeded.',
    providerKind?: string,
    options?: {
      retryAfterSeconds?: number;
      cause?: unknown;
      modelIdentifier?: string;
    },
  ) {
    super({
      message,
      code: 'RATE_LIMIT_EXCEEDED',
      retryable: true,
      providerKind,
      retryAfterSeconds: options?.retryAfterSeconds,
      cause: options?.cause,
      modelIdentifier: options?.modelIdentifier,
    });
  }
}

/**
 * Thrown when the model request parameters or format are rejected by the provider.
 */
export class InvalidRequestError extends ModelAdapterError {
  constructor(
    message: string,
    providerKind?: string,
    options?: { cause?: unknown; modelIdentifier?: string },
  ) {
    super({
      message,
      code: 'INVALID_REQUEST',
      retryable: false,
      providerKind,
      cause: options?.cause,
      modelIdentifier: options?.modelIdentifier,
    });
  }
}

/**
 * Thrown when the requested model identifier is not offered or not installed.
 */
export class ModelNotFoundError extends ModelAdapterError {
  constructor(
    modelIdentifier: string,
    providerKind?: string,
    options?: { message?: string; cause?: unknown },
  ) {
    const message =
      options?.message ??
      `Model "${modelIdentifier}" was not found for provider${providerKind ? ` "${providerKind}"` : ''}.`;
    super({
      message,
      code: 'MODEL_NOT_FOUND',
      retryable: false,
      providerKind,
      modelIdentifier,
      cause: options?.cause,
    });
  }
}

/**
 * Thrown when output generation was blocked by provider safety, moderation, or harm filters.
 */
export class ContentFilteredError extends ModelAdapterError {
  constructor(
    message = 'Generation was blocked by safety or content moderation filters.',
    providerKind?: string,
    options?: { cause?: unknown; modelIdentifier?: string },
  ) {
    super({
      message,
      code: 'CONTENT_FILTERED',
      retryable: false,
      providerKind,
      cause: options?.cause,
      modelIdentifier: options?.modelIdentifier,
    });
  }
}

/**
 * Thrown when message tokens exceed the model's maximum context window.
 */
export class ContextLengthExceededError extends ModelAdapterError {
  constructor(
    message = 'Context length exceeded for the specified model.',
    providerKind?: string,
    options?: { cause?: unknown; modelIdentifier?: string },
  ) {
    super({
      message,
      code: 'CONTEXT_LENGTH_EXCEEDED',
      retryable: false,
      providerKind,
      cause: options?.cause,
      modelIdentifier: options?.modelIdentifier,
    });
  }
}

/**
 * Thrown when the provider returns a transient 5xx or capacity overload (e.g. Anthropic 529).
 */
export class ProviderUnavailableError extends ModelAdapterError {
  constructor(
    message = 'Provider service is unavailable or overloaded.',
    providerKind?: string,
    cause?: unknown,
    options?: { modelIdentifier?: string },
  ) {
    super({
      message,
      code: 'PROVIDER_UNAVAILABLE',
      retryable: true,
      providerKind,
      cause,
      modelIdentifier: options?.modelIdentifier,
    });
  }
}

/**
 * Thrown when network connection to the provider cannot be established.
 */
export class ConnectionFailedError extends ModelAdapterError {
  constructor(
    message = 'Failed to connect to provider endpoint.',
    providerKind?: string,
    cause?: unknown,
    options?: { modelIdentifier?: string },
  ) {
    super({
      message,
      code: 'CONNECTION_FAILED',
      retryable: true,
      providerKind,
      cause,
      modelIdentifier: options?.modelIdentifier,
    });
  }
}

/**
 * Thrown when the provider network request times out.
 */
export class RequestTimeoutError extends ModelAdapterError {
  constructor(
    message = 'Provider request timed out.',
    providerKind?: string,
    cause?: unknown,
    options?: { modelIdentifier?: string },
  ) {
    super({
      message,
      code: 'REQUEST_TIMEOUT',
      retryable: true,
      providerKind,
      cause,
      modelIdentifier: options?.modelIdentifier,
    });
  }
}

/**
 * Thrown when an in-flight request is cancelled/aborted via `AbortSignal`.
 */
export class RequestAbortedError extends ModelAdapterError {
  constructor(
    message = 'The model request was aborted.',
    providerKind?: string,
    options?: { cause?: unknown; modelIdentifier?: string },
  ) {
    super({
      message,
      code: 'REQUEST_ABORTED',
      retryable: false,
      providerKind,
      cause: options?.cause,
      modelIdentifier: options?.modelIdentifier,
      isCancellation: true,
    });
  }
}

/**
 * Alias for `RequestAbortedError` for terminology alignment.
 */
export class RequestCancelledError extends RequestAbortedError {
  constructor(
    message = 'The model request was cancelled.',
    providerKind?: string,
    options?: { cause?: unknown; modelIdentifier?: string },
  ) {
    super(message, providerKind, options);
  }
}

/**
 * Thrown when an unknown or unclassified provider failure occurs.
 */
export class UnknownModelAdapterError extends ModelAdapterError {
  constructor(
    message = 'An unknown provider error occurred.',
    providerKind?: string,
    cause?: unknown,
    options?: { modelIdentifier?: string },
  ) {
    super({
      message,
      code: 'UNKNOWN_ERROR',
      retryable: false,
      providerKind,
      cause,
      modelIdentifier: options?.modelIdentifier,
    });
  }
}

/**
 * Thrown when an unknown or unregistered provider kind is requested from the factory.
 */
export class UnsupportedProviderKindError extends ModelAdapterError {
  constructor(kind: string, registeredKinds: readonly string[] = []) {
    const list =
      registeredKinds.length > 0
        ? ` Registered kinds: ${registeredKinds.join(', ')}`
        : '';
    super({
      message: `Unsupported provider kind "${kind}".${list}`,
      code: 'UNSUPPORTED_PROVIDER_KIND',
      retryable: false,
      providerKind: kind,
    });
  }
}

/**
 * Thrown when an operation is attempted that the adapter does not support (e.g. streaming or discovery).
 */
export class UnsupportedCapabilityError extends ModelAdapterError {
  constructor(capability: string, providerKind?: string) {
    super({
      message: `Provider${providerKind ? ` "${providerKind}"` : ''} does not support capability: ${capability}.`,
      code: 'UNSUPPORTED_CAPABILITY',
      retryable: false,
      providerKind,
    });
  }
}
