import {
  ArgumentsHost,
  BadRequestException,
  HttpException,
  HttpStatus,
  NotFoundException,
  PayloadTooLargeException,
} from '@nestjs/common';
import { titleForStatus, type ApiErrorResponse } from '../../http/api-error.js';
import { nowIso } from '../../persistence/timestamps.js';
import { HttpExceptionFilter } from './http-exception.filter.js';
import {
  AuthenticationError,
  AuthorizationError,
  ConnectionFailedError,
  ContentFilteredError,
  ContextLengthExceededError,
  InvalidRequestError,
  ModelNotFoundError,
  ProviderUnavailableError,
  RateLimitError,
  RequestAbortedError,
  RequestTimeoutError,
  UnknownModelAdapterError,
  UnsupportedCapabilityError,
  UnsupportedProviderKindError,
  mapErrorCodeToHttpStatus,
} from '../../../model-adapters/errors/model-adapter-error.js';

// The real clock, wrapped so a test can count how often the filter reads it.
vi.mock('../../persistence/timestamps.js', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../../persistence/timestamps.js')>();

  return { ...actual, nowIso: vi.fn(actual.nowIso) };
});

interface Captured {
  status: number;
  body: ApiErrorResponse;
}

function createHost(options: { headersSent?: boolean; type?: string } = {}) {
  const captured: Partial<Captured> = {};
  const headers: Record<string, string> = {};
  const destroy = vi.fn();
  const setHeader = vi.fn((key: string, val: string) => {
    headers[key.toLowerCase()] = val;
  });

  const response = {
    headersSent: options.headersSent ?? false,
    destroy,
    setHeader,
    status(code: number) {
      captured.status = code;

      return this;
    },
    json(body: ApiErrorResponse) {
      captured.body = body;

      return this;
    },
  };

  const host = {
    getType: () => options.type ?? 'http',
    switchToHttp: () => ({
      getResponse: () => response,
      getRequest: () => ({ url: '/api/v1/agents/abc', method: 'GET' }),
    }),
  } as unknown as ArgumentsHost;

  return { host, captured: captured as Captured, destroy, headers, setHeader };
}

describe('HttpExceptionFilter', () => {
  let filter: HttpExceptionFilter;

  beforeEach(() => {
    filter = new HttpExceptionFilter();
    // The filter logs unexpected errors; keep the test output readable.
    vi.spyOn(filter['logger'], 'error').mockImplementation(() => undefined);
    vi.spyOn(filter['logger'], 'warn').mockImplementation(() => undefined);
  });

  it('passes an HttpException through with its status and message', () => {
    const { host, captured } = createHost();

    filter.catch(new NotFoundException('Agent not found'), host);

    expect(captured.status).toBe(HttpStatus.NOT_FOUND);
    expect(captured.body).toMatchObject({
      statusCode: 404,
      error: 'Not Found',
      code: 'NOT_FOUND',
      message: 'Agent not found',
      path: '/api/v1/agents/abc',
    });
    expect(captured.body.timestamp).toMatch(/^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/);
  });

  it('preserves per-field detail from a validation failure', () => {
    const { host, captured } = createHost();

    filter.catch(
      new BadRequestException({
        statusCode: 400,
        error: 'Bad Request',
        message: ['name should not be empty', 'temperature must be a number'],
      }),
      host,
    );

    expect(captured.status).toBe(HttpStatus.BAD_REQUEST);
    expect(captured.body.code).toBe('BAD_REQUEST');
    expect(captured.body.message).toBe('Request validation failed');
    expect(captured.body.details).toEqual([
      'name should not be empty',
      'temperature must be a number',
    ]);
  });

  it('omits details for errors that have none', () => {
    const { host, captured } = createHost();

    filter.catch(new NotFoundException('nope'), host);

    expect(captured.body.details).toBeUndefined();
  });

  it('honours a custom machine-readable code supplied by the exception', () => {
    const { host, captured } = createHost();

    filter.catch(
      new HttpException(
        { code: 'AGENT_HAS_NO_MODEL', message: 'Agent has no model' },
        409,
      ),
      host,
    );

    expect(captured.body.code).toBe('AGENT_HAS_NO_MODEL');
    expect(captured.body.message).toBe('Agent has no model');
  });

  it('turns an unexpected error into a sanitised 500', () => {
    const { host, captured } = createHost();

    filter.catch(
      new Error(
        'SQLITE_ERROR: no such table: agents (/home/ada/.local/share/glassbeetle.db)',
      ),
      host,
    );

    expect(captured.status).toBe(HttpStatus.INTERNAL_SERVER_ERROR);
    expect(captured.body.message).toBe('Internal server error');
    expect(captured.body.code).toBe('INTERNAL_SERVER_ERROR');
  });

  it('never leaks database or filesystem detail from an unexpected error', () => {
    const { host, captured } = createHost();

    filter.catch(
      new Error('SQLITE_ERROR: no such table: agents at /home/ada/secret.db'),
      host,
    );

    const serialised = JSON.stringify(captured.body);
    expect(serialised).not.toContain('SQLITE_ERROR');
    expect(serialised).not.toContain('/home/ada');
  });

  it('logs the real error server-side while sanitising the response', () => {
    const { host } = createHost();
    const logger = vi.spyOn(filter['logger'], 'error');
    const original = new Error('SQLITE_ERROR: disk I/O error');

    filter.catch(original, host);

    expect(logger).toHaveBeenCalled();
    expect(String(logger.mock.calls[0]?.[0])).toContain(
      'SQLITE_ERROR: disk I/O error',
    );
  });

  it("maps body-parser's oversized-body error to a 413 logged as a warning", () => {
    const { host, captured } = createHost();
    const error = vi.spyOn(filter['logger'], 'error');
    const warn = vi.spyOn(filter['logger'], 'warn');
    // The shape body-parser throws: an `http-errors` error, not a Nest one.
    const tooLarge = Object.assign(new Error('request entity too large'), {
      status: 413,
      statusCode: 413,
      type: 'entity.too.large',
      expose: true,
      length: 600_000,
      limit: 524_288,
    });

    filter.catch(tooLarge, host);

    expect(captured.status).toBe(HttpStatus.PAYLOAD_TOO_LARGE);
    expect(captured.body).toMatchObject({
      statusCode: 413,
      error: 'Payload Too Large',
      code: 'PAYLOAD_TOO_LARGE',
      message: 'Request body is too large',
      path: '/api/v1/agents/abc',
    });
    expect(error).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('maps NestJS 12.5+ PayloadTooLargeException wrapping body-parser to a 413 logged as a warning', () => {
    const { host, captured } = createHost();
    const error = vi.spyOn(filter['logger'], 'error');
    const warn = vi.spyOn(filter['logger'], 'warn');

    const nestPayloadTooLarge = new PayloadTooLargeException(
      'request entity too large',
    );

    filter.catch(nestPayloadTooLarge, host);

    expect(captured.status).toBe(HttpStatus.PAYLOAD_TOO_LARGE);
    expect(captured.body).toMatchObject({
      statusCode: 413,
      error: 'Payload Too Large',
      code: 'PAYLOAD_TOO_LARGE',
      message: 'Request body is too large',
      path: '/api/v1/agents/abc',
    });
    expect(error).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('preserves custom PayloadTooLargeException messages for domain-specific 413 errors', () => {
    const { host, captured } = createHost();
    const customTooLarge = new PayloadTooLargeException(
      'Picture exceeds maximum allowed size of 2 MB',
    );

    filter.catch(customTooLarge, host);

    expect(captured.status).toBe(HttpStatus.PAYLOAD_TOO_LARGE);
    expect(captured.body).toMatchObject({
      statusCode: 413,
      error: 'Payload Too Large',
      code: 'PAYLOAD_TOO_LARGE',
      message: 'Picture exceeds maximum allowed size of 2 MB',
      path: '/api/v1/agents/abc',
    });
  });

  it.each([
    ['a thrown string', 'something went wrong'],
    ['a thrown object', { unexpected: true }],
    ['a thrown null', null],
    ['a thrown undefined', undefined],
  ])('responds safely to %s', (_label, thrown) => {
    const { host, captured } = createHost();

    expect(() => filter.catch(thrown, host)).not.toThrow();
    expect(captured.status).toBe(HttpStatus.INTERNAL_SERVER_ERROR);
    expect(captured.body.message).toBe('Internal server error');
  });

  it('always produces a response, so no request can hang', () => {
    const { host, captured } = createHost();

    filter.catch(new Error('boom'), host);

    expect(captured.status).toBeDefined();
    expect(captured.body).toBeDefined();
  });

  it('destroys the connection instead of appending an envelope mid-response', () => {
    // Streaming completions send headers before the body is complete; rewriting
    // the response at that point would corrupt what the client already has.
    const { host, captured, destroy } = createHost({ headersSent: true });

    filter.catch(new Error('failed mid-stream'), host);

    expect(destroy).toHaveBeenCalled();
    expect(captured.status).toBeUndefined();
  });

  it('does not assume an HTTP context', () => {
    const { host, captured } = createHost({ type: 'ws' });

    expect(() => filter.catch(new Error('boom'), host)).not.toThrow();
    expect(captured.status).toBeUndefined();
  });

  it('maps ModelAdapterError with its normalized statusCode and code', () => {
    const { host, captured } = createHost();

    filter.catch(
      new AuthenticationError(
        'Provider authentication failed: bad key',
        'anthropic',
      ),
      host,
    );

    expect(captured.status).toBe(502);
    expect(captured.body).toMatchObject({
      statusCode: 502,
      error: 'Bad Gateway',
      code: 'AUTHENTICATION_FAILED',
      message: 'Provider authentication failed: bad key',
      path: '/api/v1/agents/abc',
    });
  });

  it('answers every adapter error code with its mapped status and one timestamp', () => {
    const errors = [
      new AuthenticationError(),
      new AuthorizationError(),
      new RateLimitError(),
      new InvalidRequestError('Bad parameter'),
      new ModelNotFoundError('missing-model'),
      new ContentFilteredError(),
      new ContextLengthExceededError(),
      new ProviderUnavailableError(),
      new ConnectionFailedError(),
      new RequestTimeoutError(),
      new RequestAbortedError(),
      new UnsupportedProviderKindError('acme'),
      new UnsupportedCapabilityError('discovery'),
      new UnknownModelAdapterError(),
    ];
    vi.spyOn(filter['logger'], 'debug').mockImplementation(() => undefined);

    for (const err of errors) {
      const { host, captured } = createHost();
      const status = mapErrorCodeToHttpStatus(err.code);
      vi.mocked(nowIso).mockClear();

      filter.catch(err, host);

      // Read once per request: the envelope carries the filter's own timestamp.
      expect(nowIso, err.code).toHaveBeenCalledTimes(1);
      expect(captured.status, err.code).toBe(status);
      expect(captured.body).toEqual({
        statusCode: status,
        error: titleForStatus(status),
        code: err.code,
        message: err.message,
        path: '/api/v1/agents/abc',
        timestamp: vi.mocked(nowIso).mock.results[0]?.value,
      });
    }
  });

  it('sets Retry-After header when ModelAdapterError has retryAfterSeconds', () => {
    const { host, captured, headers } = createHost();

    filter.catch(
      new RateLimitError('Rate limit exceeded', 'openai', {
        retryAfterSeconds: 60,
      }),
      host,
    );

    expect(captured.status).toBe(429);
    expect(captured.body.code).toBe('RATE_LIMIT_EXCEEDED');
    expect(headers['retry-after']).toBe('60');
  });

  it('handles client cancellation without logging as error or warning', () => {
    const { host, captured } = createHost();
    const errorSpy = vi.spyOn(filter['logger'], 'error');
    const warnSpy = vi.spyOn(filter['logger'], 'warn');
    const debugSpy = vi
      .spyOn(filter['logger'], 'debug')
      .mockImplementation(() => undefined);

    filter.catch(
      new RequestAbortedError('The model request was aborted.', 'ollama'),
      host,
    );

    expect(captured.status).toBe(499);
    expect(captured.body.code).toBe('REQUEST_ABORTED');
    expect(errorSpy).not.toHaveBeenCalled();
    expect(warnSpy).not.toHaveBeenCalled();
    expect(debugSpy).toHaveBeenCalledTimes(1);
    expect(String(debugSpy.mock.calls[0]?.[0])).toContain('cancelled');
  });
});
