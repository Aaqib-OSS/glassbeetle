import {
  BadRequestException,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
  Optional,
  UnprocessableEntityException,
} from '@nestjs/common';
import { newId } from '../../common/persistence/identifiers.js';
import { nowIso } from '../../common/persistence/timestamps.js';
import { DatabaseService } from '../../database/database.service.js';
import { AdapterFactoryService } from '../../model-adapters/adapter-factory/adapter-factory.service.js';
import type { ModelAdapter } from '../../model-adapters/model-adapter.interface.js';
import {
  ModelAdapterError,
  RequestAbortedError,
  normalizeProviderError,
  redactSecrets,
  sanitizeErrorCause,
  toStreamErrorPayload,
} from '../../model-adapters/errors/index.js';
import type {
  AdapterMessage,
  CompletionRequest,
  CompletionResponse,
  TokenUsage,
} from '../../model-adapters/types/index.js';
import { AnalyticsService } from '../analytics/analytics.service.js';
import { CredentialsService } from '../providers/credentials/credentials.service.js';
import {
  RunLifecycleService,
  extractSafeRunFailure,
  isAbortLikeRunError,
} from '../runs/run-lifecycle.service.js';
import { RunEventsService } from '../runs/run-events.service.js';
import type { RunEventType } from '../runs/run-events.types.js';
import { RunStepsService } from '../runs/run-steps.service.js';
import type {
  CompleteRunStepParams,
  RunStepType,
} from '../runs/run-steps.types.js';
import type { RunInput, RunTarget } from '../runs/runs.types.js';
import type {
  ProviderKind,
  ProviderRow,
} from '../providers/dto/provider.dto.js';
import type { ModelRow } from '../providers/models/dto/model.dto.js';
import type { AgentRow } from '../agents/dto/agent.mapper.js';
import type { ChatRow } from '../chats/dto/chat.mapper.js';
import type { TeamRow } from '../teams/dto/team.mapper.js';
import type { MessageRow } from '../chats/messages/dto/index.js';
import type {
  CompactChatDto,
  CompactChatResponseDto,
  CompletionResponseDto,
  CreateCompletionDto,
  SseCompletionEvent,
} from '../chats/completions/dto/index.js';
import {
  COMPACTION_SYSTEM_PROMPT,
  buildCompactionUserPrompt,
} from './compaction-prompts.js';
import { ContextConstructionService } from './context-construction.service.js';
import type {
  ContextBuildingOptions,
  InspectedContext,
} from './context-construction.types.js';

const DELEGATE_MARKER = /\[DELEGATE:\s*([^\]]+)\]/i;
const NEXT_MARKER = /\[NEXT:\s*@?([^\]]+)\]/i;

function stripTeamControlMarkers(content: string): string {
  let cleaned = content;
  for (const marker of [DELEGATE_MARKER, NEXT_MARKER]) {
    cleaned = cleaned.replace(new RegExp(marker.source, 'gi'), '');
  }
  cleaned = cleaned
    .replaceAll('[DONE]', '')
    .replaceAll('<!-- GB_TEAM_FINISH -->', '');
  return cleaned === content ? content : cleaned.trim();
}

/**
 * Options for executing a chat completion.
 */
export interface CompleteChatOptions {
  /**
   * Cancellation signal propagated from the client request (e.g. `req.signal`).
   * When aborted, cancels the in-flight provider request immediately.
   */
  readonly signal?: AbortSignal;

  /**
   * Optional pre-existing run identifier when invoked through `POST /runs`.
   *
   * When supplied, `InferenceService` adopts this run for `usage_events.run_id`
   * and response payloads instead of opening a second run row, leaving terminal
   * state ownership with the caller (`RunsService`).
   */
  readonly runId?: string;
}

/**
 * Orchestrates non-streaming model execution for chat completions.
 *
 * Responsibilities:
 * 1. Resolves the execution chain: Chat → Owning Agent → Model → Provider → Credential.
 * 2. Assembles request context from message history, system prompt, agent instructions,
 *    and chat context summary.
 * 3. Applies override precedence: Request Body > Agent Configuration > Model Defaults.
 * 4. Invokes the provider model via {@link AdapterFactoryService} and {@link ModelAdapter}.
 * 5. Persists the generated assistant reply with atomic sequence assignment.
 * 6. Advances the chat's `updated_at` timestamp and records token metrics in `usage_events`.
 *
 * ## Architectural Design Decisions:
 * - **Unrunnable Configurations (422 Unprocessable Entity)**:
 *   Missing links in the execution chain (unassigned agent, agent missing model, disabled
 *   model/provider, or unconfigured credentials for hosted providers) represent semantic
 *   configuration problems. Each yields a distinct, actionable error code and message.
 * - **Team-Owned Chats**:
 *   Multi-agent team chats require turn-taking orchestration and are not yet supported for
 *   direct completion; rejected cleanly with `TEAM_CHAT_NOT_SUPPORTED`.
 * - **Provider Success vs. Persistence Failure**:
 *   Non-streaming execution invokes the model before persisting the message. If the provider
 *   succeeds but the subsequent SQLite write fails (e.g. disk full or database lock), the
 *   incident is logged at `ERROR` level with token metrics (never credentials!) and a 500
 *   `PERSISTENCE_FAILED` exception is raised. In non-streaming mode, this avoids writing
 *   dangling `pending` messages if the node process crashes during long local model calls.
 * - **Security and Credential Boundaries**:
 *   Decrypted API keys are held in memory solely for the duration of the provider call.
 *   They are never logged, attached to exceptions, or returned to clients.
 */
@Injectable()
export class InferenceService {
  private readonly logger = new Logger(InferenceService.name);
  private readonly analytics: AnalyticsService;
  private readonly runLifecycle: RunLifecycleService;
  private readonly runEvents: RunEventsService;
  private readonly runSteps: RunStepsService;

  constructor(
    private readonly db: DatabaseService,
    private readonly adapterFactory: AdapterFactoryService,
    private readonly credentialsService: CredentialsService,
    private readonly contextConstructionService: ContextConstructionService = new ContextConstructionService(
      db,
    ),
    @Optional() private readonly analyticsService?: AnalyticsService,
    @Optional() private readonly runLifecycleService?: RunLifecycleService,
    @Optional() private readonly runEventsService?: RunEventsService,
    @Optional() private readonly runStepsService?: RunStepsService,
  ) {
    this.analytics = analyticsService ?? new AnalyticsService(db);
    this.runEvents = runEventsService ?? new RunEventsService(db);
    this.runSteps = runStepsService ?? new RunStepsService(db);
    this.runLifecycle =
      runLifecycleService ?? new RunLifecycleService(db, this.runEvents);
  }

  /**
   * Non-fatal wrapper for opening a structured run step outside any outer
   * transaction (#486).
   */
  private startRunStep(
    runId: string | undefined,
    params: {
      readonly type: RunStepType;
      readonly parentStepId?: string | null;
      readonly agentId?: string | null;
      readonly modelId?: string | null;
      readonly summary?: Record<string, unknown> | null;
    },
  ): string | null {
    if (!runId) {
      return null;
    }
    try {
      return (
        this.runSteps.startStep({
          runId,
          type: params.type,
          parentStepId: params.parentStepId,
          agentId: params.agentId,
          modelId: params.modelId,
          summary: params.summary,
        })?.id ?? null
      );
    } catch (error) {
      this.logger.warn(
        `Non-fatal failure starting run step for run ${runId}: ${error instanceof Error ? error.message : String(error)}`,
      );
      return null;
    }
  }

  /**
   * Non-fatal wrapper for completing a structured run step (#486).
   */
  private finishRunStep(
    stepId: string | null | undefined,
    params: CompleteRunStepParams,
  ): void {
    if (!stepId) {
      return;
    }
    try {
      this.runSteps.completeStep(stepId, params);
    } catch (error) {
      this.logger.warn(
        `Non-fatal failure completing run step ${stepId}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /**
   * Non-fatal wrapper for appending a run event outside any outer transaction.
   * Ensures a failing event write can never fail or roll back the run (#249, #485).
   */
  private emitRunEvent(
    runId: string | undefined,
    type: RunEventType,
    payload: Record<string, unknown>,
  ): void {
    if (!runId) {
      return;
    }
    try {
      this.runEvents.append(runId, type, payload);
    } catch (error) {
      this.logger.warn(
        `Non-fatal failure emitting run event "${type}" for run ${runId}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  private resolveChatRunTarget(chat: ChatRow): RunTarget {
    if (chat.team_id !== null) {
      return { type: 'team', id: chat.team_id };
    }
    return { type: 'agent', id: chat.agent_id! };
  }

  private deriveChatCompletionInstruction(chatId: string): string {
    const latestUser = this.db.get<{ content: string }>(
      `SELECT content
       FROM messages
       WHERE chat_id = ? AND role = 'user'
       ORDER BY sequence DESC
       LIMIT 1`,
      [chatId],
    );
    const trimmed = latestUser?.content?.trim();
    return trimmed && trimmed.length > 0 ? trimmed : 'Chat completion';
  }

  /**
   * Single non-streaming run lifecycle wrapper shared by completions and
   * compactions: opens a `running` run when the caller did not supply an
   * existing `runId` (as `POST /runs` does) and guarantees a single terminal
   * transition (`succeeded`, `failed`, or `cancelled`) on exit.
   */
  private async executeWithRun<T>(
    chat: ChatRow,
    input: RunInput,
    options: CompleteChatOptions | undefined,
    work: (runId: string) => Promise<T>,
  ): Promise<T> {
    const owned = !options?.runId;
    const runId = owned
      ? this.runLifecycle.openRunning({
          target: this.resolveChatRunTarget(chat),
          projectId: chat.project_id,
          chatId: chat.id,
          input,
        }).id
      : options.runId!;

    try {
      const result = await work(runId);
      if (owned) {
        if (options?.signal?.aborted) {
          this.runLifecycle.cancelRun(runId);
        } else {
          this.runLifecycle.completeRun(runId);
        }
      }
      return result;
    } catch (error) {
      if (owned) {
        if (options?.signal?.aborted || isAbortLikeRunError(error)) {
          this.runLifecycle.cancelRun(runId);
        } else {
          this.runLifecycle.failRun(runId, error);
        }
      }
      throw error;
    }
  }

  /**
   * Single streaming run lifecycle wrapper shared by single-agent and team SSE
   * streams. Closes the run right before yielding `done` (so clients polling
   * `GET /runs/:runId` upon `done` immediately observe the terminal state) and
   * guarantees a terminal transition in `finally` even if the client
   * disconnects mid-stream.
   */
  private async *streamWithRun(
    chat: ChatRow,
    input: RunInput,
    options: CompleteChatOptions | undefined,
    streamFactory: (
      runId: string,
    ) => AsyncGenerator<SseCompletionEvent, void, unknown>,
  ): AsyncGenerator<SseCompletionEvent, void, unknown> {
    const owned = !options?.runId;
    const runId = owned
      ? this.runLifecycle.openRunning({
          target: this.resolveChatRunTarget(chat),
          projectId: chat.project_id,
          chatId: chat.id,
          input,
        }).id
      : options.runId!;

    let finalized = false;
    let sawErrorEvent = false;
    let lastErrorPayload: { code?: string; message?: string } | null = null;

    try {
      for await (const event of streamFactory(runId)) {
        if (event.type === 'error') {
          sawErrorEvent = true;
          lastErrorPayload = event.data;
          yield event;
          continue;
        }

        if (event.type === 'done') {
          if (owned && !finalized) {
            finalized = true;
            if (sawErrorEvent) {
              this.runLifecycle.failRunWithCode(
                runId,
                lastErrorPayload?.code ?? 'STREAM_ERROR',
                lastErrorPayload?.message ?? 'Streaming completion failed',
              );
            } else if (options?.signal?.aborted) {
              this.runLifecycle.cancelRun(runId);
            } else {
              this.runLifecycle.completeRun(runId);
            }
          }
          yield {
            type: 'done',
            data: { runId },
          };
          continue;
        }

        yield event;
      }
    } catch (error) {
      if (owned && !finalized) {
        finalized = true;
        if (options?.signal?.aborted || isAbortLikeRunError(error)) {
          this.runLifecycle.cancelRun(runId);
        } else {
          this.runLifecycle.failRun(runId, error);
        }
      }
      throw error;
    } finally {
      if (owned && !finalized) {
        finalized = true;
        if (sawErrorEvent) {
          this.runLifecycle.failRunWithCode(
            runId,
            lastErrorPayload?.code ?? 'STREAM_ERROR',
            lastErrorPayload?.message ?? 'Streaming completion failed',
          );
        } else {
          // Exiting without reaching `done` means the client disconnected or
          // the stream was aborted mid-flight.
          this.runLifecycle.cancelRun(runId);
        }
      }
    }
  }

  /**
   * Executes a non-streaming completion for a chat.
   *
   * @param chatId - Identifier of the chat to run.
   * @param dto - Optional overrides for model, temperature, and maxTokens.
   * @param options - Execution options including cancellation signal.
   * @returns Persisted assistant message and token usage.
   *
   * @throws NotFoundException (404) if the chat does not exist.
   * @throws UnprocessableEntityException (422) if the chat configuration is unrunnable.
   * @throws ModelAdapterError (mapped to 400/413/422/429/499/502/503/504) on provider failure.
   * @throws InternalServerErrorException (500) if message persistence fails after provider success.
   */
  async completeChat(
    chatId: string,
    dto?: CreateCompletionDto,
    options?: CompleteChatOptions,
  ): Promise<CompletionResponseDto> {
    const chat = this.db.get<ChatRow>('SELECT * FROM chats WHERE id = ?', [
      chatId,
    ]);
    if (!chat) {
      throw new NotFoundException({
        code: 'CHAT_NOT_FOUND',
        message: `Chat with ID "${chatId}" not found`,
      });
    }

    if (chat.team_id !== null) {
      return this.completeTeamChat(chat, dto, options);
    }

    // -----------------------------------------------------------------------
    // 1. Resolve execution chain & validate runnability
    // -----------------------------------------------------------------------
    const { agent, model, provider, apiKey } = this.resolveExecutionChain(
      chatId,
      dto?.modelId,
    );

    // -----------------------------------------------------------------------
    // 2. Resolve parameter precedence: Request Body > Agent Config > Model Defaults
    // -----------------------------------------------------------------------
    const effectiveTemperature =
      dto?.temperature !== undefined && dto.temperature !== null
        ? dto.temperature
        : agent.temperature !== null
          ? agent.temperature
          : (model.default_temperature ?? undefined);

    const effectiveMaxTokens =
      dto?.maxTokens !== undefined && dto.maxTokens !== null
        ? dto.maxTokens
        : agent.max_tokens !== null
          ? agent.max_tokens
          : (model.default_max_tokens ?? undefined);

    let effectiveModelParams: Record<string, unknown> | undefined;
    if (agent.model_params) {
      try {
        effectiveModelParams = JSON.parse(agent.model_params);
      } catch {
        effectiveModelParams = undefined;
      }
    }

    // -----------------------------------------------------------------------
    // 3. Assemble prompt context (delegated to ContextConstructionService)
    // -----------------------------------------------------------------------
    const { systemPrompt, messages } = this.buildContext(chat, agent, model);

    const completionRequest: CompletionRequest = {
      model: model.model_identifier,
      systemPrompt,
      messages,
      temperature: effectiveTemperature,
      maxTokens: effectiveMaxTokens,
      modelParams: effectiveModelParams,
    };

    // -----------------------------------------------------------------------
    // 4. Resolve adapter and execute inside a persisted run
    // -----------------------------------------------------------------------
    const adapter: ModelAdapter = this.adapterFactory.create({
      providerId: provider.id,
      providerKind: provider.kind as ProviderKind,
      baseUrl: provider.base_url,
      apiKey,
      modelIdentifier: model.model_identifier,
    });

    return this.executeWithRun(
      chat,
      {
        instruction: this.deriveChatCompletionInstruction(chat.id),
        operation: 'completion',
      },
      options,
      async (runId) => {
        const stepId = this.startRunStep(runId, {
          type: 'completion',
          agentId: agent.id,
          modelId: model.id,
          summary: {
            chatId: chat.id,
            providerId: provider.id,
            modelIdentifier: model.model_identifier,
            operation: 'completion',
          },
        });

        this.emitRunEvent(runId, 'agent.started', {
          agentId: agent.id,
          agentName: agent.name,
          modelId: model.id,
          providerId: provider.id,
          chatId: chat.id,
        });

        let completionResponse: CompletionResponse;
        try {
          completionResponse = await adapter.complete(completionRequest, {
            signal: options?.signal,
          });
        } catch (error: unknown) {
          // Re-throw ModelAdapterError directly, ensuring any decrypted API key is redacted
          let normalized: unknown;
          if (error instanceof ModelAdapterError) {
            if (apiKey) {
              error.message = redactSecrets(error.message, [apiKey]);
              if (error.cause) {
                (error as { cause: unknown }).cause = sanitizeErrorCause(
                  error.cause,
                  [apiKey],
                );
              }
            }
            normalized = error;
          } else {
            // Normalise unexpected errors, redacting any API key present in cause/message
            normalized = normalizeProviderError({
              providerKind: provider.kind,
              model: model.model_identifier,
              cause: error,
              knownSecrets: apiKey ? [apiKey] : undefined,
            });
          }

          if (options?.signal?.aborted || isAbortLikeRunError(normalized)) {
            this.finishRunStep(stepId, {
              status: 'cancelled',
              summary: {
                chatId: chat.id,
                providerId: provider.id,
                modelIdentifier: model.model_identifier,
                operation: 'completion',
              },
            });
          } else {
            const { errorCode, errorMessage } =
              extractSafeRunFailure(normalized);
            this.finishRunStep(stepId, {
              status: 'failed',
              summary: {
                chatId: chat.id,
                providerId: provider.id,
                modelIdentifier: model.model_identifier,
                operation: 'completion',
                errorCode,
                errorMessage,
              },
            });
            this.emitRunEvent(runId, 'error', {
              code: errorCode,
              message: errorMessage,
              agentId: agent.id,
              chatId: chat.id,
            });
          }

          throw normalized;
        }

        // -----------------------------------------------------------------------
        // 5. Persist assistant reply with atomic sequence assignment
        // -----------------------------------------------------------------------
        const reply = this.persistAssistantReply(
          chat,
          agent,
          provider,
          model,
          completionResponse,
          runId,
        );

        this.finishRunStep(stepId, {
          status: 'succeeded',
          inputTokens: completionResponse.usage?.inputTokens ?? null,
          outputTokens: completionResponse.usage?.outputTokens ?? null,
          costUsd: null,
          summary: {
            chatId: chat.id,
            messageId: reply.id,
            sequence: reply.sequence,
            providerId: provider.id,
            modelIdentifier: model.model_identifier,
            finishReason: completionResponse.finishReason ?? null,
            operation: 'completion',
          },
        });

        this.emitRunEvent(runId, 'agent.completed', {
          agentId: agent.id,
          agentName: agent.name,
          modelId: model.id,
          providerId: provider.id,
          chatId: chat.id,
          messageId: reply.id,
          usage: reply.usage ?? null,
        });

        return reply;
      },
    );
  }

  /**
   * Executes a streaming chat completion, yielding progressive Server-Sent Events.
   *
   * Responsibilities:
   * 1. Resolves execution chain (Chat → Agent → Model → Provider → Credential).
   *    Fails synchronously with standard 404/422 HTTP exceptions before sending SSE headers.
   * 2. Atomically allocates the next sequence number and creates a message row with status='pending'.
   * 3. Yields `message_start` event with message and sequence details.
   * 4. Invokes `adapter.stream()`, transitioning to status='streaming' upon receiving first content chunk.
   * 5. Periodically checkpoints partial content to SQLite (every 500ms or 200 characters).
   * 6. On normal completion: updates row to status='complete', writes full content and token count,
   *    records `usage_events`, emits `usage`, `message_complete`, and `done`.
   * 7. On mid-stream failure: updates row to status='error' (preserving partial content), records a
   *    `usage_events` row with outcome 'error', emits in-band `error` event with wire-safe payload
   *    and `done`.
   * 8. On client disconnect (signal.aborted): aborts upstream adapter, and finalizes the row:
   *    retains partial content with status='complete' if content was received, or status='error' if not,
   *    and records a `usage_events` row with outcome 'cancelled'.
   *
   * @param chatId - Identifier of the chat to run.
   * @param dto - Optional overrides for model, temperature, maxTokens, and stream.
   * @param options - Execution options including cancellation signal.
   * @returns Async generator yielding structured {@link SseCompletionEvent}s.
   */
  async *streamChat(
    chatId: string,
    dto?: CreateCompletionDto,
    options?: CompleteChatOptions,
  ): AsyncGenerator<SseCompletionEvent, void, unknown> {
    const chat = this.db.get<ChatRow>('SELECT * FROM chats WHERE id = ?', [
      chatId,
    ]);
    if (!chat) {
      throw new NotFoundException({
        code: 'CHAT_NOT_FOUND',
        message: `Chat with ID "${chatId}" not found`,
      });
    }

    if (chat.team_id !== null) {
      yield* this.streamTeamChat(chat, dto, options);
      return;
    }

    // -----------------------------------------------------------------------
    // 1. Resolve execution chain & validate runnability
    // -----------------------------------------------------------------------
    const { agent, model, provider, apiKey } = this.resolveExecutionChain(
      chatId,
      dto?.modelId,
    );

    // Fail immediately if pre-aborted before execution began
    if (options?.signal?.aborted) {
      throw new RequestAbortedError(
        'Request was aborted before execution',
        provider.kind,
      );
    }

    const adapter: ModelAdapter = this.adapterFactory.create({
      providerId: provider.id,
      providerKind: provider.kind as ProviderKind,
      baseUrl: provider.base_url,
      apiKey,
      modelIdentifier: model.model_identifier,
    });

    if (!adapter.capabilities.supportsStreaming) {
      throw new UnprocessableEntityException({
        code: 'STREAMING_NOT_SUPPORTED',
        message: `Model "${model.display_name}" does not support streaming completions`,
      });
    }

    // -----------------------------------------------------------------------
    // 2. Resolve parameter precedence
    // -----------------------------------------------------------------------
    const effectiveTemperature =
      dto?.temperature !== undefined && dto.temperature !== null
        ? dto.temperature
        : agent.temperature !== null
          ? agent.temperature
          : (model.default_temperature ?? undefined);

    const effectiveMaxTokens =
      dto?.maxTokens !== undefined && dto.maxTokens !== null
        ? dto.maxTokens
        : agent.max_tokens !== null
          ? agent.max_tokens
          : (model.default_max_tokens ?? undefined);

    let effectiveModelParams: Record<string, unknown> | undefined;
    if (agent.model_params) {
      try {
        effectiveModelParams = JSON.parse(agent.model_params);
      } catch {
        effectiveModelParams = undefined;
      }
    }

    // -----------------------------------------------------------------------
    // 3. Assemble prompt context (delegated to ContextConstructionService)
    // -----------------------------------------------------------------------
    const { systemPrompt, messages } = this.buildContext(chat, agent, model);

    const completionRequest: CompletionRequest = {
      model: model.model_identifier,
      systemPrompt,
      messages,
      temperature: effectiveTemperature,
      maxTokens: effectiveMaxTokens,
      modelParams: effectiveModelParams,
    };

    // -----------------------------------------------------------------------
    // 4. Execute streaming inside a single persisted run lifecycle
    // -----------------------------------------------------------------------
    yield* this.streamWithRun(
      chat,
      {
        instruction: this.deriveChatCompletionInstruction(chat.id),
        operation: 'completion',
      },
      options,
      (runId) =>
        this.streamSingleAgentChat(
          chat,
          agent,
          model,
          provider,
          apiKey,
          adapter,
          completionRequest,
          { ...options, runId },
        ),
    );
  }

  private async *streamSingleAgentChat(
    chat: ChatRow,
    agent: AgentRow,
    model: ModelRow,
    provider: ProviderRow,
    apiKey: string | undefined,
    adapter: ModelAdapter,
    completionRequest: CompletionRequest,
    options?: CompleteChatOptions,
  ): AsyncGenerator<SseCompletionEvent, void, unknown> {
    const runId = options?.runId ?? '';

    // -----------------------------------------------------------------------
    // 4. Atomically allocate sequence and insert pending row in SQLite
    // -----------------------------------------------------------------------
    const pendingRow = this.createPendingMessageRow(chat.id, agent.id);

    // -----------------------------------------------------------------------
    // 5. Emit message_start event
    // -----------------------------------------------------------------------
    yield {
      type: 'message_start',
      data: {
        messageId: pendingRow.id,
        chatId: chat.id,
        sequence: pendingRow.sequence,
        agentId: agent.id,
        agentName: agent.name,
        role: 'assistant',
      },
    };

    // -----------------------------------------------------------------------
    // 6. State tracking and checkpoint helper
    // -----------------------------------------------------------------------
    let accumulatedContent = '';
    let lastFlushedContent = '';
    let lastFlushTime = Date.now();
    let currentStatus: 'pending' | 'streaming' | 'complete' | 'error' =
      'pending';
    let reportedUsage: TokenUsage | undefined;

    const flushPartial = (
      newStatus: 'streaming' | 'complete' | 'error',
      finalOutputTokens?: number | null,
    ) => {
      const now = nowIso();
      this.db.run(
        `UPDATE messages
         SET status = ?,
             content = ?,
             token_count = ?
         WHERE id = ?`,
        [
          newStatus,
          accumulatedContent,
          finalOutputTokens !== undefined
            ? finalOutputTokens
            : (reportedUsage?.outputTokens ?? null),
          pendingRow!.id,
        ],
      );
      this.db.run('UPDATE chats SET updated_at = ? WHERE id = ?', [
        now,
        chat.id,
      ]);
      lastFlushedContent = accumulatedContent;
      lastFlushTime = Date.now();
      currentStatus = newStatus;
    };

    // -----------------------------------------------------------------------
    // 7. Execute streaming generator
    // -----------------------------------------------------------------------
    const stepId = this.startRunStep(runId, {
      type: 'completion',
      agentId: agent.id,
      modelId: model.id,
      summary: {
        chatId: chat.id,
        messageId: pendingRow.id,
        sequence: pendingRow.sequence,
        providerId: provider.id,
        modelIdentifier: model.model_identifier,
        operation: 'completion',
      },
    });

    this.emitRunEvent(runId, 'agent.started', {
      agentId: agent.id,
      agentName: agent.name,
      modelId: model.id,
      providerId: provider.id,
      chatId: chat.id,
    });

    try {
      const stream = adapter.stream(completionRequest, {
        signal: options?.signal,
      });

      for await (const event of stream) {
        if (options?.signal?.aborted) {
          break;
        }

        switch (event.type) {
          case 'text-delta': {
            accumulatedContent += event.delta;

            if (currentStatus === 'pending') {
              flushPartial('streaming');
            } else {
              const charsSinceFlush =
                accumulatedContent.length - lastFlushedContent.length;
              const timeSinceFlush = Date.now() - lastFlushTime;
              if (charsSinceFlush >= 200 || timeSinceFlush >= 500) {
                flushPartial('streaming');
              }
            }

            yield {
              type: 'token',
              data: {
                messageId: pendingRow.id,
                text: event.delta,
              },
            };
            break;
          }

          case 'thought-delta': {
            yield {
              type: 'thought',
              data: {
                messageId: pendingRow.id,
                thought: event.delta,
              },
            };
            break;
          }

          case 'usage': {
            reportedUsage = event.usage;
            break;
          }

          case 'complete': {
            if (event.usage) {
              reportedUsage = event.usage;
            }
            break;
          }

          case 'error': {
            throw event.error;
          }
        }
      }

      // Check if client aborted while stream was ending
      if (options?.signal?.aborted) {
        if (accumulatedContent.length > 0) {
          flushPartial('complete', reportedUsage?.outputTokens ?? null);
        } else {
          accumulatedContent = 'Generation interrupted';
          flushPartial('error', null);
        }
        this.finishRunStep(stepId, {
          status: 'cancelled',
          inputTokens: reportedUsage?.inputTokens ?? null,
          outputTokens: reportedUsage?.outputTokens ?? null,
          costUsd: null,
          summary: {
            chatId: chat.id,
            messageId: pendingRow.id,
            sequence: pendingRow.sequence,
            providerId: provider.id,
            modelIdentifier: model.model_identifier,
            operation: 'completion',
          },
        });
        // Record usage for the aborted generation (#302)
        this.recordIncompleteChatCompletion({
          occurredAt: pendingRow!.created_at,
          agentId: agent.id,
          providerId: provider.id,
          modelId: model.id,
          chatId: chat.id,
          runId,
          usage: reportedUsage,
          outcome: 'cancelled',
          logLabel: 'streaming abort',
        });
        return;
      }

      // Normal completion
      flushPartial('complete', reportedUsage?.outputTokens ?? null);

      this.finishRunStep(stepId, {
        status: 'succeeded',
        inputTokens: reportedUsage?.inputTokens ?? null,
        outputTokens: reportedUsage?.outputTokens ?? null,
        costUsd: null,
        summary: {
          chatId: chat.id,
          messageId: pendingRow.id,
          sequence: pendingRow.sequence,
          providerId: provider.id,
          modelIdentifier: model.model_identifier,
          operation: 'completion',
        },
      });

      this.emitRunEvent(runId, 'message.created', {
        messageId: pendingRow.id,
        chatId: chat.id,
        sequence: pendingRow.sequence,
        role: 'assistant',
        agentId: agent.id,
      });

      this.emitRunEvent(runId, 'agent.completed', {
        agentId: agent.id,
        agentName: agent.name,
        modelId: model.id,
        providerId: provider.id,
        chatId: chat.id,
        messageId: pendingRow.id,
        usage: reportedUsage ?? null,
      });

      // Record usage event
      const finalInputTokens = reportedUsage?.inputTokens ?? null;
      const finalOutputTokens = reportedUsage?.outputTokens ?? null;

      // Record usage event (#74)
      try {
        this.analytics.recordChatCompletion({
          occurredAt: pendingRow.created_at,
          agentId: agent.id,
          providerId: provider.id,
          modelId: model.id,
          chatId: chat.id,
          runId,
          inputTokens: finalInputTokens,
          outputTokens: finalOutputTokens,
        });
      } catch (analyticsError) {
        this.logger.warn(
          `Failed to record streaming usage event: ${analyticsError instanceof Error ? analyticsError.message : String(analyticsError)}`,
        );
      }

      // Emit terminal usage event
      if (reportedUsage) {
        yield {
          type: 'usage',
          data: {
            inputTokens: reportedUsage.inputTokens,
            outputTokens: reportedUsage.outputTokens,
            totalTokens: reportedUsage.totalTokens,
            ...(reportedUsage.reasoningTokens !== undefined
              ? { reasoningTokens: reportedUsage.reasoningTokens }
              : {}),
          },
        };
      }

      // Emit message_complete event
      yield {
        type: 'message_complete',
        data: {
          messageId: pendingRow.id,
          status: 'complete',
          tokenCount: reportedUsage?.outputTokens ?? null,
          usage: reportedUsage
            ? {
                inputTokens: reportedUsage.inputTokens,
                outputTokens: reportedUsage.outputTokens,
                totalTokens: reportedUsage.totalTokens,
                reasoningTokens: reportedUsage.reasoningTokens,
              }
            : null,
        },
      };

      // Emit done event
      yield {
        type: 'done',
        data: { runId },
      };
    } catch (error: unknown) {
      const isAborted =
        options?.signal?.aborted ||
        (error instanceof ModelAdapterError &&
          error.code === 'REQUEST_ABORTED') ||
        (error instanceof Error &&
          (error.name === 'AbortError' ||
            error.message.toLowerCase().includes('abort')));

      if (isAborted) {
        if (accumulatedContent.length > 0) {
          flushPartial('complete', reportedUsage?.outputTokens ?? null);
        } else {
          accumulatedContent = 'Generation interrupted';
          flushPartial('error', null);
        }
        this.finishRunStep(stepId, {
          status: 'cancelled',
          inputTokens: reportedUsage?.inputTokens ?? null,
          outputTokens: reportedUsage?.outputTokens ?? null,
          costUsd: null,
          summary: {
            chatId: chat.id,
            messageId: pendingRow.id,
            sequence: pendingRow.sequence,
            providerId: provider.id,
            modelIdentifier: model.model_identifier,
            operation: 'completion',
          },
        });
        // Record usage for the aborted generation (#302)
        this.recordIncompleteChatCompletion({
          occurredAt: pendingRow!.created_at,
          agentId: agent.id,
          providerId: provider.id,
          modelId: model.id,
          chatId: chat.id,
          runId,
          usage: reportedUsage,
          outcome: 'cancelled',
          logLabel: 'streaming abort',
        });
        return;
      }

      let normalizedError: unknown = error;
      if (apiKey) {
        if (normalizedError instanceof ModelAdapterError) {
          normalizedError.message = redactSecrets(normalizedError.message, [
            apiKey,
          ]);
          if (normalizedError.cause) {
            (normalizedError as { cause: unknown }).cause = sanitizeErrorCause(
              normalizedError.cause,
              [apiKey],
            );
          }
        } else {
          normalizedError = normalizeProviderError({
            providerKind: provider.kind,
            model: model.model_identifier,
            cause: error,
            knownSecrets: [apiKey],
          });
        }
      } else if (!(normalizedError instanceof ModelAdapterError)) {
        normalizedError = normalizeProviderError({
          providerKind: provider.kind,
          model: model.model_identifier,
          cause: error,
        });
      }

      flushPartial('error', reportedUsage?.outputTokens ?? null);

      // Record usage for the failed generation (#302)
      this.recordIncompleteChatCompletion({
        occurredAt: pendingRow!.created_at,
        agentId: agent.id,
        providerId: provider.id,
        modelId: model.id,
        chatId: chat.id,
        runId,
        usage: reportedUsage,
        outcome: 'error',
        logLabel: 'streaming error',
      });

      const streamErrorPayload = toStreamErrorPayload(normalizedError);
      this.finishRunStep(stepId, {
        status: 'failed',
        inputTokens: reportedUsage?.inputTokens ?? null,
        outputTokens: reportedUsage?.outputTokens ?? null,
        costUsd: null,
        summary: {
          chatId: chat.id,
          messageId: pendingRow.id,
          sequence: pendingRow.sequence,
          providerId: provider.id,
          modelIdentifier: model.model_identifier,
          operation: 'completion',
          errorCode: streamErrorPayload.code,
          errorMessage: streamErrorPayload.message,
        },
      });
      this.emitRunEvent(runId, 'error', {
        code: streamErrorPayload.code,
        message: streamErrorPayload.message,
        agentId: agent.id,
        chatId: chat.id,
      });

      yield {
        type: 'error',
        data: streamErrorPayload,
      };

      yield {
        type: 'done',
        data: { runId },
      };
    }
  }

  /**
   * Records a `chat_completion` usage event for a generation that stopped
   * early — provider error or client abort (#302).
   *
   * A generation that already produced output leaves an assistant message in
   * the database; without this row the usage log under-counts exactly the
   * requests that went wrong. Token counts come from whatever the provider
   * reported before the stop (often nothing, written as null per #74's
   * null-vs-zero rule), and `metadata.outcome` marks the row so a future
   * `GET /analytics/usage` can separate it from clean completions.
   *
   * Analytics stays non-fatal: a recording failure is logged, never thrown —
   * an error path is the last place that should be able to throw a second time.
   */
  private recordIncompleteChatCompletion(params: {
    occurredAt: string;
    agentId: string;
    providerId: string;
    modelId: string;
    chatId: string;
    runId?: string | null;
    usage: TokenUsage | undefined;
    outcome: 'error' | 'cancelled';
    logLabel: string;
  }): void {
    try {
      this.analytics.recordChatCompletion({
        occurredAt: params.occurredAt,
        agentId: params.agentId,
        providerId: params.providerId,
        modelId: params.modelId,
        chatId: params.chatId,
        runId: params.runId ?? null,
        inputTokens: params.usage?.inputTokens ?? null,
        outputTokens: params.usage?.outputTokens ?? null,
        metadata: { outcome: params.outcome },
      });
    } catch (analyticsError) {
      this.logger.warn(
        `Failed to record ${params.logLabel} usage event: ${analyticsError instanceof Error ? analyticsError.message : String(analyticsError)}`,
      );
    }
  }

  /**
   * Retrieves active team members in deterministic execution order.
   *
   * Ordered per RFC 67:
   * 1. Position ascending (NULLS LAST)
   * 2. Membership creation timestamp ascending
   * 3. Agent ID ascending
   */
  private getActiveTeamMembers(teamId: string): Array<{
    agent_id: string;
    role: string | null;
    position: number | null;
    agent_name: string;
    is_coordinator: number;
  }> {
    return this.db.all(
      `SELECT
         tm.agent_id,
         tm.role,
         tm.position,
         a.name AS agent_name,
         COALESCE(tm.is_coordinator, 0) AS is_coordinator
       FROM team_members tm
       JOIN agents a ON a.id = tm.agent_id
       WHERE tm.team_id = ?
       ORDER BY
         tm.position ASC NULLS LAST,
         tm.created_at ASC,
         tm.agent_id ASC`,
      [teamId],
    );
  }

  /**
   * Resolves model, provider, and decrypted API key for an agent.
   */
  private resolveAgentExecution(
    agent: AgentRow,
    overrideModelId?: string,
  ): {
    model: ModelRow;
    provider: ProviderRow;
    apiKey?: string;
  } {
    // 1. Model resolution & existence check (422)
    const effectiveModelId = overrideModelId ?? agent.model_id;
    if (!effectiveModelId) {
      throw new UnprocessableEntityException({
        code: 'AGENT_HAS_NO_MODEL',
        message: `Agent "${agent.name}" has no model configured`,
      });
    }

    const model = this.db.get<ModelRow>('SELECT * FROM models WHERE id = ?', [
      effectiveModelId,
    ]);
    if (!model) {
      throw new UnprocessableEntityException({
        code: 'MODEL_NOT_FOUND',
        message: `Model with ID "${effectiveModelId}" was not found`,
      });
    }

    if (model.enabled === 0) {
      throw new UnprocessableEntityException({
        code: 'MODEL_DISABLED',
        message: `Model "${model.display_name}" is disabled`,
      });
    }

    // 2. Provider existence & enabled check (422)
    const provider = this.db.get<ProviderRow>(
      'SELECT * FROM providers WHERE id = ?',
      [model.provider_id],
    );
    if (!provider) {
      throw new UnprocessableEntityException({
        code: 'PROVIDER_NOT_FOUND',
        message: `Provider with ID "${model.provider_id}" was not found`,
      });
    }

    if (provider.enabled === 0) {
      throw new UnprocessableEntityException({
        code: 'PROVIDER_DISABLED',
        message: `Provider "${provider.name}" is disabled`,
      });
    }

    // 3. Credential check (422)
    const isLocal =
      provider.is_local === 1 ||
      provider.kind === 'ollama' ||
      provider.kind === 'lmstudio';

    let apiKey: string | undefined;
    try {
      apiKey = this.credentialsService.getDecryptedCredential(provider.id);
    } catch (error) {
      if (error instanceof NotFoundException) {
        apiKey = undefined;
      } else {
        throw error;
      }
    }

    if (!isLocal && (!apiKey || apiKey.trim() === '')) {
      throw new UnprocessableEntityException({
        code: 'CREDENTIAL_MISSING',
        message: `Provider "${provider.name}" requires an API credential that is not configured`,
      });
    }

    return { model, provider, apiKey };
  }

  /**
   * Atomically allocates sequence and inserts a pending message row in SQLite.
   */
  private createPendingMessageRow(chatId: string, agentId: string): MessageRow {
    const maxRetries = 3;
    let attempts = 0;
    const messageId = newId();
    const createdAt = nowIso();

    while (attempts < maxRetries) {
      attempts++;
      try {
        const pendingRow = this.db.transaction(() => {
          const insertSql = `
            INSERT INTO messages (
              id,
              chat_id,
              sequence,
              role,
              agent_id,
              content,
              status,
              token_count,
              created_at
            ) VALUES (
              ?,
              ?,
              (SELECT COALESCE(MAX(sequence), 0) + 1 FROM messages WHERE chat_id = ?),
              'assistant',
              ?,
              '',
              'pending',
              NULL,
              ?
            )
            RETURNING *
          `;
          const row = this.db.get<MessageRow>(insertSql, [
            messageId,
            chatId,
            chatId,
            agentId,
            createdAt,
          ]);

          this.db.run('UPDATE chats SET updated_at = ? WHERE id = ?', [
            createdAt,
            chatId,
          ]);

          return row ?? null;
        });

        if (pendingRow) {
          return pendingRow;
        }
      } catch (error: any) {
        const isUniqueConstraint =
          error?.code === 'SQLITE_CONSTRAINT_UNIQUE' ||
          (typeof error?.message === 'string' &&
            error.message.includes(
              'UNIQUE constraint failed: messages.chat_id, messages.sequence',
            ));

        if (isUniqueConstraint && attempts < maxRetries) {
          continue;
        }

        this.logger.error(
          `Failed to allocate sequence for streaming message in chat "${chatId}": ${error?.message}`,
        );
        throw new InternalServerErrorException({
          code: 'SEQUENCE_ALLOCATION_FAILED',
          message: 'Failed to allocate sequence for chat message',
        });
      }
    }

    throw new InternalServerErrorException({
      code: 'SEQUENCE_ALLOCATION_FAILED',
      message: 'Failed to allocate sequence for chat message',
    });
  }

  /**
   * Pre-validates that all active team members exist and their execution chains are runnable.
   * For streaming, also verifies that all member models support streaming.
   */
  private preValidateTeamMembers(
    members: Array<{ agent_id: string }>,
    modelIdOverride?: string,
    requireStreaming: boolean = false,
  ): void {
    for (const member of members) {
      const agent = this.db.get<AgentRow>('SELECT * FROM agents WHERE id = ?', [
        member.agent_id,
      ]);
      if (!agent) {
        throw new UnprocessableEntityException({
          code: 'AGENT_NOT_FOUND',
          message: `Agent with ID "${member.agent_id}" was not found`,
        });
      }
      const { model, provider, apiKey } = this.resolveAgentExecution(
        agent,
        modelIdOverride,
      );
      if (requireStreaming) {
        const adapter: ModelAdapter = this.adapterFactory.create({
          providerId: provider.id,
          providerKind: provider.kind as ProviderKind,
          baseUrl: provider.base_url,
          apiKey,
          modelIdentifier: model.model_identifier,
        });
        if (!adapter.capabilities.supportsStreaming) {
          throw new UnprocessableEntityException({
            code: 'STREAMING_NOT_SUPPORTED',
            message: `Model "${model.display_name}" does not support streaming completions`,
          });
        }
      }
    }
  }

  /**
   * Records a failed message turn row in SQLite to preserve transcript resilience on mid-team failures.
   */
  private recordTurnErrorRow(chatId: string, agentId: string): void {
    try {
      this.db.run(
        `INSERT INTO messages (
          id, chat_id, sequence, role, agent_id, content, status, token_count, created_at
        ) VALUES (
          ?, ?, (SELECT COALESCE(MAX(sequence), 0) + 1 FROM messages WHERE chat_id = ?),
          'assistant', ?, 'Generation failed mid-team turn', 'error', NULL, ?
        )`,
        [newId(), chatId, chatId, agentId, nowIso()],
      );
    } catch {
      // Ignore failure when recording error row
    }
  }

  /**
   * Emits final aggregated usage event and done event in SSE stream.
   */
  private *emitFinalStreamUsageAndDone(totals: {
    totalInputTokens: number;
    totalOutputTokens: number;
    totalTokens: number;
    totalReasoningTokens: number;
  }): Generator<SseCompletionEvent, void, unknown> {
    if (totals.totalInputTokens > 0 || totals.totalOutputTokens > 0) {
      yield {
        type: 'usage',
        data: {
          inputTokens: totals.totalInputTokens,
          outputTokens: totals.totalOutputTokens,
          totalTokens: totals.totalTokens,
          ...(totals.totalReasoningTokens > 0
            ? { reasoningTokens: totals.totalReasoningTokens }
            : {}),
        },
      };
    }

    yield {
      type: 'done',
      data: { runId: '' },
    };
  }

  /**
   * Executes a single agent member turn in non-streaming mode.
   */
  private async executeMemberTurn(
    chat: ChatRow,
    member: {
      agent_id: string;
      role: string | null;
      position: number | null;
      agent_name: string;
      is_coordinator?: number;
    },
    dto?: CreateCompletionDto,
    options?: CompleteChatOptions,
    contextOptions?: ContextBuildingOptions,
    extraInstructions?: string,
  ): Promise<{ reply: CompletionResponseDto; rawContent: string }> {
    const agent = this.db.get<AgentRow>('SELECT * FROM agents WHERE id = ?', [
      member.agent_id,
    ])!;
    const { model, provider, apiKey } = this.resolveAgentExecution(
      agent,
      dto?.modelId,
    );

    const effectiveTemperature =
      dto?.temperature !== undefined && dto.temperature !== null
        ? dto.temperature
        : agent.temperature !== null
          ? agent.temperature
          : (model.default_temperature ?? undefined);

    const effectiveMaxTokens =
      dto?.maxTokens !== undefined && dto.maxTokens !== null
        ? dto.maxTokens
        : agent.max_tokens !== null
          ? agent.max_tokens
          : (model.default_max_tokens ?? undefined);

    let effectiveModelParams: Record<string, unknown> | undefined;
    if (agent.model_params) {
      try {
        effectiveModelParams = JSON.parse(agent.model_params);
      } catch {
        effectiveModelParams = undefined;
      }
    }

    const effectiveAgent: AgentRow = extraInstructions
      ? {
          ...agent,
          instructions: agent.instructions
            ? `${agent.instructions}\n\n${extraInstructions}`
            : extraInstructions,
        }
      : agent;

    const { systemPrompt, messages } = this.buildContext(
      chat,
      effectiveAgent,
      model,
      contextOptions,
    );

    const completionRequest: CompletionRequest = {
      model: model.model_identifier,
      systemPrompt,
      messages,
      temperature: effectiveTemperature,
      maxTokens: effectiveMaxTokens,
      modelParams: effectiveModelParams,
    };

    const adapter: ModelAdapter = this.adapterFactory.create({
      providerId: provider.id,
      providerKind: provider.kind as ProviderKind,
      baseUrl: provider.base_url,
      apiKey,
      modelIdentifier: model.model_identifier,
    });

    const stepId = this.startRunStep(options?.runId, {
      type: 'completion',
      agentId: agent.id,
      modelId: model.id,
      summary: {
        chatId: chat.id,
        providerId: provider.id,
        modelIdentifier: model.model_identifier,
        role: member.role ?? null,
        position: member.position ?? null,
        operation: 'completion',
      },
    });

    this.emitRunEvent(options?.runId, 'agent.started', {
      agentId: agent.id,
      agentName: agent.name,
      modelId: model.id,
      providerId: provider.id,
      chatId: chat.id,
    });

    let completionResponse: CompletionResponse;
    try {
      completionResponse = await adapter.complete(completionRequest, {
        signal: options?.signal,
      });
    } catch (error: unknown) {
      let normalized: unknown;
      if (error instanceof ModelAdapterError) {
        if (apiKey) {
          error.message = redactSecrets(error.message, [apiKey]);
          if (error.cause) {
            (error as { cause: unknown }).cause = sanitizeErrorCause(
              error.cause,
              [apiKey],
            );
          }
        }
        normalized = error;
      } else {
        normalized = normalizeProviderError({
          providerKind: provider.kind,
          model: model.model_identifier,
          cause: error,
          knownSecrets: apiKey ? [apiKey] : undefined,
        });
      }

      if (options?.signal?.aborted || isAbortLikeRunError(normalized)) {
        this.finishRunStep(stepId, {
          status: 'cancelled',
          summary: {
            chatId: chat.id,
            providerId: provider.id,
            modelIdentifier: model.model_identifier,
            role: member.role ?? null,
            position: member.position ?? null,
            operation: 'completion',
          },
        });
      } else {
        const { errorCode, errorMessage } = extractSafeRunFailure(normalized);
        this.finishRunStep(stepId, {
          status: 'failed',
          summary: {
            chatId: chat.id,
            providerId: provider.id,
            modelIdentifier: model.model_identifier,
            role: member.role ?? null,
            position: member.position ?? null,
            operation: 'completion',
            errorCode,
            errorMessage,
          },
        });
        this.emitRunEvent(options?.runId, 'error', {
          code: errorCode,
          message: errorMessage,
          agentId: agent.id,
          chatId: chat.id,
        });
      }

      throw normalized;
    }

    const reply = this.persistAssistantReply(
      chat,
      agent,
      provider,
      model,
      {
        ...completionResponse,
        content: stripTeamControlMarkers(completionResponse.content),
      },
      options?.runId,
    );

    this.finishRunStep(stepId, {
      status: 'succeeded',
      inputTokens: completionResponse.usage?.inputTokens ?? null,
      outputTokens: completionResponse.usage?.outputTokens ?? null,
      costUsd: null,
      summary: {
        chatId: chat.id,
        messageId: reply.id,
        sequence: reply.sequence,
        providerId: provider.id,
        modelIdentifier: model.model_identifier,
        role: member.role ?? null,
        position: member.position ?? null,
        finishReason: completionResponse.finishReason ?? null,
        operation: 'completion',
      },
    });

    this.emitRunEvent(options?.runId, 'agent.completed', {
      agentId: agent.id,
      agentName: agent.name,
      modelId: model.id,
      providerId: provider.id,
      chatId: chat.id,
      messageId: reply.id,
      usage: reply.usage ?? null,
    });

    return {
      rawContent: completionResponse.content,
      reply,
    };
  }

  /**
   * Dispatches non-streaming completion for a multi-agent team chat (RFC 67).
   */
  private async completeTeamChat(
    chat: ChatRow,
    dto?: CreateCompletionDto,
    options?: CompleteChatOptions,
  ): Promise<CompletionResponseDto> {
    const team =
      this.db.get<TeamRow>('SELECT * FROM teams WHERE id = ?', [
        chat.team_id,
      ]) ?? undefined;

    const members = this.getActiveTeamMembers(chat.team_id!);
    if (members.length === 0) {
      throw new UnprocessableEntityException({
        code: 'TEAM_HAS_NO_MEMBERS',
        message: 'Team has no active members to execute completions',
      });
    }

    this.preValidateTeamMembers(members, dto?.modelId, false);

    const strategy = dto?.strategy ?? team?.strategy ?? 'sequential';
    const configuredMaxTurns =
      dto?.maxTurns ?? team?.max_turns_per_interaction ?? 5;
    const boundedMaxTurns = Math.min(Math.max(1, configuredMaxTurns), 10);

    return this.executeWithRun(
      chat,
      {
        instruction: this.deriveChatCompletionInstruction(chat.id),
        operation: 'completion',
      },
      options,
      async (runId) => {
        const runOptions: CompleteChatOptions = { ...options, runId };
        switch (strategy) {
          case 'coordinator':
            return this.completeCoordinatorTeamChat(
              chat,
              team,
              members,
              boundedMaxTurns,
              dto,
              runOptions,
            );
          case 'broadcast':
            return this.completeBroadcastTeamChat(
              chat,
              members,
              boundedMaxTurns,
              dto,
              runOptions,
            );
          case 'autonomous':
            return this.completeAutonomousTeamChat(
              chat,
              team,
              members,
              boundedMaxTurns,
              dto,
              runOptions,
            );
          case 'sequential':
          default:
            return this.completeSequentialTeamChat(
              chat,
              members,
              boundedMaxTurns,
              dto,
              runOptions,
            );
        }
      },
    );
  }

  /**
   * Phase 1: Sequential position pipeline completion.
   */
  private async completeSequentialTeamChat(
    chat: ChatRow,
    members: Array<{
      agent_id: string;
      role: string | null;
      position: number | null;
      agent_name: string;
    }>,
    boundedMaxTurns: number,
    dto?: CreateCompletionDto,
    options?: CompleteChatOptions,
  ): Promise<CompletionResponseDto> {
    const maxTurns = Math.min(members.length, boundedMaxTurns);
    const completedMessages: CompletionResponseDto[] = [];

    for (let i = 0; i < maxTurns; i++) {
      if (options?.signal?.aborted) {
        if (completedMessages.length === 0) {
          throw new RequestAbortedError('Request was aborted', 'generic');
        }
        break;
      }

      const member = members[i];
      let turn: { reply: CompletionResponseDto; rawContent: string };
      try {
        turn = await this.executeMemberTurn(chat, member, dto, options);
      } catch (err) {
        if (completedMessages.length > 0) {
          this.recordTurnErrorRow(chat.id, member.agent_id);
        }
        throw err;
      }

      completedMessages.push(turn.reply);

      if (turn.rawContent.includes('<!-- GB_TEAM_FINISH -->')) {
        break;
      }
    }

    const lastMessage = completedMessages[completedMessages.length - 1];
    return Object.assign({}, lastMessage, {
      messages: completedMessages,
    });
  }

  /**
   * Phase 2: Designated Coordinator (Router Agent) completion.
   */
  private async completeCoordinatorTeamChat(
    chat: ChatRow,
    team: TeamRow | undefined,
    members: Array<{
      agent_id: string;
      role: string | null;
      position: number | null;
      agent_name: string;
      is_coordinator: number;
    }>,
    boundedMaxTurns: number,
    dto?: CreateCompletionDto,
    options?: CompleteChatOptions,
  ): Promise<CompletionResponseDto> {
    const coordinatorMember =
      members.find((m) => m.is_coordinator === 1) ??
      members.find(
        (m) =>
          m.role?.toLowerCase().includes('coordinator') ||
          m.role?.toLowerCase().includes('router'),
      ) ??
      members[0];

    const specialists = members.filter(
      (m) => m.agent_id !== coordinatorMember.agent_id,
    );

    const specialistRoster = specialists
      .map(
        (s) =>
          `- ${s.agent_name}${s.role ? ` (Role: ${s.role})` : ''} [ID: ${s.agent_id}]`,
      )
      .join('\n');

    const coordinatorDirective =
      specialists.length > 0
        ? `You are the designated Coordinator for team "${team?.name ?? 'Team'}".
Available team specialists:
${specialistRoster}

If a specialist should handle or answer the request, output:
[DELEGATE: <Specialist Name or ID>] <instructions for the specialist>
If you can answer directly without delegation, provide your response directly.`
        : undefined;

    const completedMessages: CompletionResponseDto[] = [];

    const coordReply = await this.executeMemberTurn(
      chat,
      coordinatorMember,
      dto,
      options,
      undefined,
      coordinatorDirective,
    );
    completedMessages.push(coordReply.reply);

    if (boundedMaxTurns >= 2 && specialists.length > 0) {
      const delegateMatch = coordReply.rawContent.match(DELEGATE_MARKER);
      if (delegateMatch) {
        const targetQuery = delegateMatch[1].trim().toLowerCase();
        const specialist =
          specialists.find((s) => s.agent_id.toLowerCase() === targetQuery) ??
          specialists.find((s) => s.agent_name.toLowerCase() === targetQuery) ??
          specialists.find(
            (s) =>
              s.agent_name.toLowerCase().includes(targetQuery) ||
              targetQuery.includes(s.agent_name.toLowerCase()),
          );

        if (specialist) {
          try {
            const specReply = await this.executeMemberTurn(
              chat,
              specialist,
              dto,
              options,
            );
            completedMessages.push(specReply.reply);
          } catch (err) {
            this.recordTurnErrorRow(chat.id, specialist.agent_id);
            throw err;
          }
        }
      }
    }

    const lastMessage = completedMessages[completedMessages.length - 1];
    return Object.assign({}, lastMessage, {
      messages: completedMessages,
    });
  }

  /**
   * Phase 3: Broadcast (Parallel / Independent Context) completion.
   */
  private async completeBroadcastTeamChat(
    chat: ChatRow,
    members: Array<{
      agent_id: string;
      role: string | null;
      position: number | null;
      agent_name: string;
    }>,
    boundedMaxTurns: number,
    dto?: CreateCompletionDto,
    options?: CompleteChatOptions,
  ): Promise<CompletionResponseDto> {
    const boundaryRow = this.db.get<{ maxSeq: number }>(
      'SELECT COALESCE(MAX(sequence), 0) AS maxSeq FROM messages WHERE chat_id = ?',
      [chat.id],
    );
    const preBroadcastMaxSequence = boundaryRow?.maxSeq ?? 0;
    const contextOptions: ContextBuildingOptions = {
      maxSequence: preBroadcastMaxSequence,
    };

    const maxTurns = Math.min(members.length, boundedMaxTurns);
    const completedMessages: CompletionResponseDto[] = [];

    for (let i = 0; i < maxTurns; i++) {
      if (options?.signal?.aborted) {
        if (completedMessages.length === 0) {
          throw new RequestAbortedError('Request was aborted', 'generic');
        }
        break;
      }

      const member = members[i];
      let turn: { reply: CompletionResponseDto; rawContent: string };
      try {
        turn = await this.executeMemberTurn(
          chat,
          member,
          dto,
          options,
          contextOptions,
        );
      } catch (err) {
        if (completedMessages.length > 0) {
          this.recordTurnErrorRow(chat.id, member.agent_id);
        }
        throw err;
      }

      completedMessages.push(turn.reply);
    }

    const lastMessage = completedMessages[completedMessages.length - 1];
    return Object.assign({}, lastMessage, {
      messages: completedMessages,
    });
  }

  /**
   * Phase 4: Autonomous Dynamic Handoff completion.
   */
  private async completeAutonomousTeamChat(
    chat: ChatRow,
    team: TeamRow | undefined,
    members: Array<{
      agent_id: string;
      role: string | null;
      position: number | null;
      agent_name: string;
      is_coordinator: number;
    }>,
    boundedMaxTurns: number,
    dto?: CreateCompletionDto,
    options?: CompleteChatOptions,
  ): Promise<CompletionResponseDto> {
    let currentMember =
      members.find((m) => m.is_coordinator === 1) ??
      members.find(
        (m) =>
          m.role?.toLowerCase().includes('coordinator') ||
          m.role?.toLowerCase().includes('router'),
      ) ??
      members[0];

    const completedMessages: CompletionResponseDto[] = [];

    for (let turn = 0; turn < boundedMaxTurns; turn++) {
      if (options?.signal?.aborted) {
        if (completedMessages.length === 0) {
          throw new RequestAbortedError('Request was aborted', 'generic');
        }
        break;
      }

      const colleagues = members.filter(
        (m) => m.agent_id !== currentMember.agent_id,
      );
      const colleagueRoster = colleagues
        .map(
          (m) =>
            `- @${m.agent_name}${m.role ? ` (${m.role})` : ''} [ID: ${m.agent_id}]`,
        )
        .join('\n');

      const autonomousDirective =
        colleagues.length > 0
          ? `You are collaborating dynamically in an autonomous multi-agent team "${team?.name ?? 'Team'}".
Available colleagues:
${colleagueRoster}

If another colleague should continue the discussion, hand off by including:
[NEXT: @ColleagueName]
When the task is complete and no further response is needed, end with:
[DONE] or <!-- GB_TEAM_FINISH -->.`
          : undefined;

      let turnResult: { reply: CompletionResponseDto; rawContent: string };
      try {
        turnResult = await this.executeMemberTurn(
          chat,
          currentMember,
          dto,
          options,
          undefined,
          autonomousDirective,
        );
      } catch (err) {
        if (completedMessages.length > 0) {
          this.recordTurnErrorRow(chat.id, currentMember.agent_id);
        }
        throw err;
      }

      completedMessages.push(turnResult.reply);

      if (
        turnResult.rawContent.includes('[DONE]') ||
        turnResult.rawContent.includes('<!-- GB_TEAM_FINISH -->')
      ) {
        break;
      }

      const nextMatch = turnResult.rawContent.match(NEXT_MARKER);
      if (!nextMatch) {
        break;
      }

      const targetQuery = nextMatch[1].trim().toLowerCase();
      const nextMember =
        colleagues.find((c) => c.agent_id.toLowerCase() === targetQuery) ??
        colleagues.find((c) => c.agent_name.toLowerCase() === targetQuery) ??
        colleagues.find(
          (c) =>
            c.agent_name.toLowerCase().includes(targetQuery) ||
            targetQuery.includes(c.agent_name.toLowerCase()),
        );

      if (!nextMember) {
        break;
      }

      currentMember = nextMember;
    }

    const lastMessage = completedMessages[completedMessages.length - 1];
    return Object.assign({}, lastMessage, {
      messages: completedMessages,
    });
  }

  /**
   * Dispatches streaming completion for a multi-agent team chat (RFC 67).
   */
  private async *streamTeamChat(
    chat: ChatRow,
    dto?: CreateCompletionDto,
    options?: CompleteChatOptions,
  ): AsyncGenerator<SseCompletionEvent, void, unknown> {
    const team =
      this.db.get<TeamRow>('SELECT * FROM teams WHERE id = ?', [
        chat.team_id,
      ]) ?? undefined;

    const members = this.getActiveTeamMembers(chat.team_id!);
    if (members.length === 0) {
      throw new UnprocessableEntityException({
        code: 'TEAM_HAS_NO_MEMBERS',
        message: 'Team has no active members to execute completions',
      });
    }

    if (options?.signal?.aborted) {
      throw new RequestAbortedError(
        'Request was aborted before execution',
        'generic',
      );
    }

    this.preValidateTeamMembers(members, dto?.modelId, true);

    const strategy = dto?.strategy ?? team?.strategy ?? 'sequential';
    const configuredMaxTurns =
      dto?.maxTurns ?? team?.max_turns_per_interaction ?? 5;
    const boundedMaxTurns = Math.min(Math.max(1, configuredMaxTurns), 10);

    yield* this.streamWithRun(
      chat,
      {
        instruction: this.deriveChatCompletionInstruction(chat.id),
        operation: 'completion',
      },
      options,
      (runId) =>
        this.dispatchStreamTeamChat(
          chat,
          team,
          members,
          boundedMaxTurns,
          strategy,
          dto,
          { ...options, runId },
        ),
    );
  }

  private async *dispatchStreamTeamChat(
    chat: ChatRow,
    team: TeamRow | undefined,
    members: ReturnType<InferenceService['getActiveTeamMembers']>,
    boundedMaxTurns: number,
    strategy: string,
    dto?: CreateCompletionDto,
    options?: CompleteChatOptions,
  ): AsyncGenerator<SseCompletionEvent, void, unknown> {
    switch (strategy) {
      case 'coordinator':
        yield* this.streamCoordinatorTeamChat(
          chat,
          team,
          members,
          boundedMaxTurns,
          dto,
          options,
        );
        break;
      case 'broadcast':
        yield* this.streamBroadcastTeamChat(
          chat,
          members,
          boundedMaxTurns,
          dto,
          options,
        );
        break;
      case 'autonomous':
        yield* this.streamAutonomousTeamChat(
          chat,
          team,
          members,
          boundedMaxTurns,
          dto,
          options,
        );
        break;
      case 'sequential':
      default:
        yield* this.streamSequentialTeamChat(
          chat,
          members,
          boundedMaxTurns,
          dto,
          options,
        );
        break;
    }
  }

  /**
   * Streams a single agent member turn over SSE events.
   */
  private async *streamMemberTurn(
    chat: ChatRow,
    member: {
      agent_id: string;
      role: string | null;
      position: number | null;
      agent_name: string;
      is_coordinator?: number;
    },
    dto?: CreateCompletionDto,
    options?: CompleteChatOptions,
    contextOptions?: ContextBuildingOptions,
    extraInstructions?: string,
  ): AsyncGenerator<
    SseCompletionEvent,
    {
      content: string;
      rawContent: string;
      usage?: TokenUsage;
      error?: unknown;
    },
    unknown
  > {
    const agent = this.db.get<AgentRow>('SELECT * FROM agents WHERE id = ?', [
      member.agent_id,
    ])!;
    const { model, provider, apiKey } = this.resolveAgentExecution(
      agent,
      dto?.modelId,
    );

    const effectiveTemperature =
      dto?.temperature !== undefined && dto.temperature !== null
        ? dto.temperature
        : agent.temperature !== null
          ? agent.temperature
          : (model.default_temperature ?? undefined);

    const effectiveMaxTokens =
      dto?.maxTokens !== undefined && dto.maxTokens !== null
        ? dto.maxTokens
        : agent.max_tokens !== null
          ? agent.max_tokens
          : (model.default_max_tokens ?? undefined);

    let effectiveModelParams: Record<string, unknown> | undefined;
    if (agent.model_params) {
      try {
        effectiveModelParams = JSON.parse(agent.model_params);
      } catch {
        effectiveModelParams = undefined;
      }
    }

    const effectiveAgent: AgentRow = extraInstructions
      ? {
          ...agent,
          instructions: agent.instructions
            ? `${agent.instructions}\n\n${extraInstructions}`
            : extraInstructions,
        }
      : agent;

    const { systemPrompt, messages } = this.buildContext(
      chat,
      effectiveAgent,
      model,
      contextOptions,
    );

    const completionRequest: CompletionRequest = {
      model: model.model_identifier,
      systemPrompt,
      messages,
      temperature: effectiveTemperature,
      maxTokens: effectiveMaxTokens,
      modelParams: effectiveModelParams,
    };

    const pendingRow = this.createPendingMessageRow(chat.id, agent.id);

    yield {
      type: 'message_start',
      data: {
        messageId: pendingRow.id,
        chatId: chat.id,
        sequence: pendingRow.sequence,
        agentId: agent.id,
        agentName: member.role
          ? `${member.agent_name} (${member.role})`
          : member.agent_name,
        role: 'assistant',
      },
    };

    let accumulatedContent = '';
    let lastFlushedContent = '';
    let lastFlushTime = Date.now();
    let currentStatus: 'pending' | 'streaming' | 'complete' | 'error' =
      'pending';
    let reportedUsage: TokenUsage | undefined;

    const flushPartial = (
      newStatus: 'streaming' | 'complete' | 'error',
      finalOutputTokens?: number | null,
    ) => {
      const now = nowIso();
      this.db.run(
        `UPDATE messages
         SET status = ?,
             content = ?,
             token_count = ?
         WHERE id = ?`,
        [
          newStatus,
          stripTeamControlMarkers(accumulatedContent),
          finalOutputTokens !== undefined
            ? finalOutputTokens
            : (reportedUsage?.outputTokens ?? null),
          pendingRow.id,
        ],
      );
      this.db.run('UPDATE chats SET updated_at = ? WHERE id = ?', [
        now,
        chat.id,
      ]);
      lastFlushedContent = accumulatedContent;
      lastFlushTime = Date.now();
      currentStatus = newStatus;
    };

    const adapter: ModelAdapter = this.adapterFactory.create({
      providerId: provider.id,
      providerKind: provider.kind as ProviderKind,
      baseUrl: provider.base_url,
      apiKey,
      modelIdentifier: model.model_identifier,
    });

    const stepId = this.startRunStep(options?.runId, {
      type: 'completion',
      agentId: agent.id,
      modelId: model.id,
      summary: {
        chatId: chat.id,
        messageId: pendingRow.id,
        sequence: pendingRow.sequence,
        providerId: provider.id,
        modelIdentifier: model.model_identifier,
        role: member.role ?? null,
        position: member.position ?? null,
        operation: 'completion',
      },
    });

    this.emitRunEvent(options?.runId, 'agent.started', {
      agentId: agent.id,
      agentName: agent.name,
      modelId: model.id,
      providerId: provider.id,
      chatId: chat.id,
    });

    let turnError: unknown;
    try {
      const stream = adapter.stream(completionRequest, {
        signal: options?.signal,
      });

      for await (const event of stream) {
        if (options?.signal?.aborted) {
          break;
        }

        switch (event.type) {
          case 'text-delta': {
            accumulatedContent += event.delta;
            if (currentStatus === 'pending') {
              flushPartial('streaming');
            } else {
              const charsSinceFlush =
                accumulatedContent.length - lastFlushedContent.length;
              const timeSinceFlush = Date.now() - lastFlushTime;
              if (charsSinceFlush >= 200 || timeSinceFlush >= 500) {
                flushPartial('streaming');
              }
            }

            yield {
              type: 'token',
              data: {
                messageId: pendingRow.id,
                text: event.delta,
              },
            };
            break;
          }

          case 'thought-delta': {
            yield {
              type: 'thought',
              data: {
                messageId: pendingRow.id,
                thought: event.delta,
              },
            };
            break;
          }

          case 'usage': {
            reportedUsage = event.usage;
            break;
          }

          case 'complete': {
            if (event.usage) {
              reportedUsage = event.usage;
            }
            break;
          }

          case 'error': {
            throw event.error;
          }
        }
      }
    } catch (err: unknown) {
      turnError = err;
    }

    if (options?.signal?.aborted) {
      if (accumulatedContent.length > 0) {
        flushPartial('complete', reportedUsage?.outputTokens ?? null);
      } else {
        accumulatedContent = 'Generation interrupted';
        flushPartial('error', null);
      }
      this.finishRunStep(stepId, {
        status: 'cancelled',
        inputTokens: reportedUsage?.inputTokens ?? null,
        outputTokens: reportedUsage?.outputTokens ?? null,
        costUsd: null,
        summary: {
          chatId: chat.id,
          messageId: pendingRow.id,
          sequence: pendingRow.sequence,
          providerId: provider.id,
          modelIdentifier: model.model_identifier,
          role: member.role ?? null,
          position: member.position ?? null,
          operation: 'completion',
        },
      });
      // Record usage for the aborted generation (#302)
      this.recordIncompleteChatCompletion({
        occurredAt: pendingRow.created_at,
        agentId: agent.id,
        providerId: provider.id,
        modelId: model.id,
        chatId: chat.id,
        runId: options?.runId ?? null,
        usage: reportedUsage,
        outcome: 'cancelled',
        logLabel: 'team turn abort',
      });
      return {
        content: stripTeamControlMarkers(accumulatedContent),
        rawContent: accumulatedContent,
        usage: reportedUsage,
        error: new RequestAbortedError('Aborted', 'generic'),
      };
    }

    if (turnError) {
      let normalizedError: unknown = turnError;
      if (apiKey) {
        if (normalizedError instanceof ModelAdapterError) {
          normalizedError.message = redactSecrets(normalizedError.message, [
            apiKey,
          ]);
          if (normalizedError.cause) {
            (normalizedError as { cause: unknown }).cause = sanitizeErrorCause(
              normalizedError.cause,
              [apiKey],
            );
          }
        } else {
          normalizedError = normalizeProviderError({
            providerKind: provider.kind,
            model: model.model_identifier,
            cause: turnError,
            knownSecrets: [apiKey],
          });
        }
      } else if (!(normalizedError instanceof ModelAdapterError)) {
        normalizedError = normalizeProviderError({
          providerKind: provider.kind,
          model: model.model_identifier,
          cause: turnError,
        });
      }

      flushPartial('error', reportedUsage?.outputTokens ?? null);

      // Record usage for the failed generation (#302)
      this.recordIncompleteChatCompletion({
        occurredAt: pendingRow.created_at,
        agentId: agent.id,
        providerId: provider.id,
        modelId: model.id,
        chatId: chat.id,
        runId: options?.runId ?? null,
        usage: reportedUsage,
        outcome: 'error',
        logLabel: 'team turn error',
      });

      const streamErrorPayload = toStreamErrorPayload(normalizedError);
      this.finishRunStep(stepId, {
        status: 'failed',
        inputTokens: reportedUsage?.inputTokens ?? null,
        outputTokens: reportedUsage?.outputTokens ?? null,
        costUsd: null,
        summary: {
          chatId: chat.id,
          messageId: pendingRow.id,
          sequence: pendingRow.sequence,
          providerId: provider.id,
          modelIdentifier: model.model_identifier,
          role: member.role ?? null,
          position: member.position ?? null,
          operation: 'completion',
          errorCode: streamErrorPayload.code,
          errorMessage: streamErrorPayload.message,
        },
      });
      this.emitRunEvent(options?.runId, 'error', {
        code: streamErrorPayload.code,
        message: streamErrorPayload.message,
        agentId: agent.id,
        chatId: chat.id,
      });

      yield {
        type: 'error',
        data: streamErrorPayload,
      };

      yield {
        type: 'done',
        data: { runId: options?.runId ?? '' },
      };

      return {
        content: stripTeamControlMarkers(accumulatedContent),
        rawContent: accumulatedContent,
        usage: reportedUsage,
        error: normalizedError,
      };
    }

    flushPartial('complete', reportedUsage?.outputTokens ?? null);

    this.finishRunStep(stepId, {
      status: 'succeeded',
      inputTokens: reportedUsage?.inputTokens ?? null,
      outputTokens: reportedUsage?.outputTokens ?? null,
      costUsd: null,
      summary: {
        chatId: chat.id,
        messageId: pendingRow.id,
        sequence: pendingRow.sequence,
        providerId: provider.id,
        modelIdentifier: model.model_identifier,
        role: member.role ?? null,
        position: member.position ?? null,
        operation: 'completion',
      },
    });

    this.emitRunEvent(options?.runId, 'message.created', {
      messageId: pendingRow.id,
      chatId: chat.id,
      sequence: pendingRow.sequence,
      role: 'assistant',
      agentId: agent.id,
    });

    this.emitRunEvent(options?.runId, 'agent.completed', {
      agentId: agent.id,
      agentName: agent.name,
      modelId: model.id,
      providerId: provider.id,
      chatId: chat.id,
      messageId: pendingRow.id,
      usage: reportedUsage ?? null,
    });

    const finalInputTokens = reportedUsage?.inputTokens ?? null;
    const finalOutputTokens = reportedUsage?.outputTokens ?? null;

    // Record usage event (#74)
    try {
      this.analytics.recordChatCompletion({
        occurredAt: pendingRow.created_at,
        agentId: agent.id,
        providerId: provider.id,
        modelId: model.id,
        chatId: chat.id,
        runId: options?.runId ?? null,
        inputTokens: finalInputTokens,
        outputTokens: finalOutputTokens,
      });
    } catch (analyticsError) {
      this.logger.warn(
        `Failed to record team turn usage event: ${analyticsError instanceof Error ? analyticsError.message : String(analyticsError)}`,
      );
    }

    yield {
      type: 'message_complete',
      data: {
        messageId: pendingRow.id,
        status: 'complete',
        tokenCount: reportedUsage?.outputTokens ?? null,
        usage: reportedUsage
          ? {
              inputTokens: reportedUsage.inputTokens,
              outputTokens: reportedUsage.outputTokens,
              totalTokens: reportedUsage.totalTokens,
              reasoningTokens: reportedUsage.reasoningTokens,
            }
          : null,
      },
    };

    return {
      content: stripTeamControlMarkers(accumulatedContent),
      rawContent: accumulatedContent,
      usage: reportedUsage,
    };
  }

  /**
   * Phase 1: Sequential position pipeline streaming.
   */
  private async *streamSequentialTeamChat(
    chat: ChatRow,
    members: Array<{
      agent_id: string;
      role: string | null;
      position: number | null;
      agent_name: string;
    }>,
    boundedMaxTurns: number,
    dto?: CreateCompletionDto,
    options?: CompleteChatOptions,
  ): AsyncGenerator<SseCompletionEvent, void, unknown> {
    const maxTurns = Math.min(members.length, boundedMaxTurns);
    const totals = {
      totalInputTokens: 0,
      totalOutputTokens: 0,
      totalTokens: 0,
      totalReasoningTokens: 0,
    };

    for (let i = 0; i < maxTurns; i++) {
      if (options?.signal?.aborted) return;

      const member = members[i];
      const res = yield* this.streamMemberTurn(chat, member, dto, options);
      if (res.error) return;

      if (res.usage) {
        totals.totalInputTokens += res.usage.inputTokens ?? 0;
        totals.totalOutputTokens += res.usage.outputTokens ?? 0;
        totals.totalTokens += res.usage.totalTokens ?? 0;
        totals.totalReasoningTokens += res.usage.reasoningTokens ?? 0;
      }

      if (res.rawContent.includes('<!-- GB_TEAM_FINISH -->')) {
        break;
      }
    }

    yield* this.emitFinalStreamUsageAndDone(totals);
  }

  /**
   * Phase 2: Designated Coordinator (Router Agent) streaming.
   */
  private async *streamCoordinatorTeamChat(
    chat: ChatRow,
    team: TeamRow | undefined,
    members: Array<{
      agent_id: string;
      role: string | null;
      position: number | null;
      agent_name: string;
      is_coordinator: number;
    }>,
    boundedMaxTurns: number,
    dto?: CreateCompletionDto,
    options?: CompleteChatOptions,
  ): AsyncGenerator<SseCompletionEvent, void, unknown> {
    const coordinatorMember =
      members.find((m) => m.is_coordinator === 1) ??
      members.find(
        (m) =>
          m.role?.toLowerCase().includes('coordinator') ||
          m.role?.toLowerCase().includes('router'),
      ) ??
      members[0];

    const specialists = members.filter(
      (m) => m.agent_id !== coordinatorMember.agent_id,
    );

    const specialistRoster = specialists
      .map(
        (s) =>
          `- ${s.agent_name}${s.role ? ` (Role: ${s.role})` : ''} [ID: ${s.agent_id}]`,
      )
      .join('\n');

    const coordinatorDirective =
      specialists.length > 0
        ? `You are the designated Coordinator for team "${team?.name ?? 'Team'}".
Available team specialists:
${specialistRoster}

If a specialist should handle or answer the request, output:
[DELEGATE: <Specialist Name or ID>] <instructions for the specialist>
If you can answer directly without delegation, provide your response directly.`
        : undefined;

    const totals = {
      totalInputTokens: 0,
      totalOutputTokens: 0,
      totalTokens: 0,
      totalReasoningTokens: 0,
    };

    const coordRes = yield* this.streamMemberTurn(
      chat,
      coordinatorMember,
      dto,
      options,
      undefined,
      coordinatorDirective,
    );
    if (coordRes.error) return;

    if (coordRes.usage) {
      totals.totalInputTokens += coordRes.usage.inputTokens ?? 0;
      totals.totalOutputTokens += coordRes.usage.outputTokens ?? 0;
      totals.totalTokens += coordRes.usage.totalTokens ?? 0;
      totals.totalReasoningTokens += coordRes.usage.reasoningTokens ?? 0;
    }

    if (boundedMaxTurns >= 2 && specialists.length > 0) {
      const delegateMatch = coordRes.rawContent.match(DELEGATE_MARKER);
      if (delegateMatch) {
        const targetQuery = delegateMatch[1].trim().toLowerCase();
        const specialist =
          specialists.find((s) => s.agent_id.toLowerCase() === targetQuery) ??
          specialists.find((s) => s.agent_name.toLowerCase() === targetQuery) ??
          specialists.find(
            (s) =>
              s.agent_name.toLowerCase().includes(targetQuery) ||
              targetQuery.includes(s.agent_name.toLowerCase()),
          );

        if (specialist) {
          const specRes = yield* this.streamMemberTurn(
            chat,
            specialist,
            dto,
            options,
          );
          if (specRes.error) return;

          if (specRes.usage) {
            totals.totalInputTokens += specRes.usage.inputTokens ?? 0;
            totals.totalOutputTokens += specRes.usage.outputTokens ?? 0;
            totals.totalTokens += specRes.usage.totalTokens ?? 0;
            totals.totalReasoningTokens += specRes.usage.reasoningTokens ?? 0;
          }
        }
      }
    }

    yield* this.emitFinalStreamUsageAndDone(totals);
  }

  /**
   * Phase 3: Broadcast (Parallel / Independent Context) streaming.
   */
  private async *streamBroadcastTeamChat(
    chat: ChatRow,
    members: Array<{
      agent_id: string;
      role: string | null;
      position: number | null;
      agent_name: string;
    }>,
    boundedMaxTurns: number,
    dto?: CreateCompletionDto,
    options?: CompleteChatOptions,
  ): AsyncGenerator<SseCompletionEvent, void, unknown> {
    const boundaryRow = this.db.get<{ maxSeq: number }>(
      'SELECT COALESCE(MAX(sequence), 0) AS maxSeq FROM messages WHERE chat_id = ?',
      [chat.id],
    );
    const preBroadcastMaxSequence = boundaryRow?.maxSeq ?? 0;
    const contextOptions: ContextBuildingOptions = {
      maxSequence: preBroadcastMaxSequence,
    };

    const maxTurns = Math.min(members.length, boundedMaxTurns);
    const totals = {
      totalInputTokens: 0,
      totalOutputTokens: 0,
      totalTokens: 0,
      totalReasoningTokens: 0,
    };

    for (let i = 0; i < maxTurns; i++) {
      if (options?.signal?.aborted) return;

      const member = members[i];
      const res = yield* this.streamMemberTurn(
        chat,
        member,
        dto,
        options,
        contextOptions,
      );
      if (res.error) return;

      if (res.usage) {
        totals.totalInputTokens += res.usage.inputTokens ?? 0;
        totals.totalOutputTokens += res.usage.outputTokens ?? 0;
        totals.totalTokens += res.usage.totalTokens ?? 0;
        totals.totalReasoningTokens += res.usage.reasoningTokens ?? 0;
      }
    }

    yield* this.emitFinalStreamUsageAndDone(totals);
  }

  /**
   * Phase 4: Autonomous Dynamic Handoff streaming.
   */
  private async *streamAutonomousTeamChat(
    chat: ChatRow,
    team: TeamRow | undefined,
    members: Array<{
      agent_id: string;
      role: string | null;
      position: number | null;
      agent_name: string;
      is_coordinator: number;
    }>,
    boundedMaxTurns: number,
    dto?: CreateCompletionDto,
    options?: CompleteChatOptions,
  ): AsyncGenerator<SseCompletionEvent, void, unknown> {
    let currentMember =
      members.find((m) => m.is_coordinator === 1) ??
      members.find(
        (m) =>
          m.role?.toLowerCase().includes('coordinator') ||
          m.role?.toLowerCase().includes('router'),
      ) ??
      members[0];

    const totals = {
      totalInputTokens: 0,
      totalOutputTokens: 0,
      totalTokens: 0,
      totalReasoningTokens: 0,
    };

    for (let turn = 0; turn < boundedMaxTurns; turn++) {
      if (options?.signal?.aborted) return;

      const colleagues = members.filter(
        (m) => m.agent_id !== currentMember.agent_id,
      );
      const colleagueRoster = colleagues
        .map(
          (m) =>
            `- @${m.agent_name}${m.role ? ` (${m.role})` : ''} [ID: ${m.agent_id}]`,
        )
        .join('\n');

      const autonomousDirective =
        colleagues.length > 0
          ? `You are collaborating dynamically in an autonomous multi-agent team "${team?.name ?? 'Team'}".
Available colleagues:
${colleagueRoster}

If another colleague should continue the discussion, hand off by including:
[NEXT: @ColleagueName]
When the task is complete and no further response is needed, end with:
[DONE] or <!-- GB_TEAM_FINISH -->.`
          : undefined;

      const res = yield* this.streamMemberTurn(
        chat,
        currentMember,
        dto,
        options,
        undefined,
        autonomousDirective,
      );
      if (res.error) return;

      if (res.usage) {
        totals.totalInputTokens += res.usage.inputTokens ?? 0;
        totals.totalOutputTokens += res.usage.outputTokens ?? 0;
        totals.totalTokens += res.usage.totalTokens ?? 0;
        totals.totalReasoningTokens += res.usage.reasoningTokens ?? 0;
      }

      if (
        res.rawContent.includes('[DONE]') ||
        res.rawContent.includes('<!-- GB_TEAM_FINISH -->')
      ) {
        break;
      }

      const nextMatch = res.rawContent.match(NEXT_MARKER);
      if (!nextMatch) {
        break;
      }

      const targetQuery = nextMatch[1].trim().toLowerCase();
      const nextMember =
        colleagues.find((c) => c.agent_id.toLowerCase() === targetQuery) ??
        colleagues.find((c) => c.agent_name.toLowerCase() === targetQuery) ??
        colleagues.find(
          (c) =>
            c.agent_name.toLowerCase().includes(targetQuery) ||
            targetQuery.includes(c.agent_name.toLowerCase()),
        );

      if (!nextMember) {
        break;
      }

      currentMember = nextMember;
    }

    yield* this.emitFinalStreamUsageAndDone(totals);
  }

  /**
   * Resolves the full execution chain from chat to provider credentials.
   *
   * Fails with distinct, actionable 422 errors at whichever link is invalid.
   */
  private resolveExecutionChain(
    chatId: string,
    overrideModelId?: string,
  ): {
    chat: ChatRow;
    agent: AgentRow;
    model: ModelRow;
    provider: ProviderRow;
    apiKey?: string;
  } {
    // 1. Chat existence check (404)
    const chat = this.db.get<ChatRow>('SELECT * FROM chats WHERE id = ?', [
      chatId,
    ]);
    if (!chat) {
      throw new NotFoundException({
        code: 'CHAT_NOT_FOUND',
        message: `Chat with ID "${chatId}" not found`,
      });
    }

    // 2. Team-owned chat resolution (422 if empty roster)
    if (chat.team_id !== null) {
      const members = this.getActiveTeamMembers(chat.team_id);
      if (members.length === 0) {
        throw new UnprocessableEntityException({
          code: 'TEAM_HAS_NO_MEMBERS',
          message: 'Team has no active members to execute completions',
        });
      }

      // Default to lead member for single-entity operations (e.g. compaction)
      const lead = members[0];
      const agent = this.db.get<AgentRow>('SELECT * FROM agents WHERE id = ?', [
        lead.agent_id,
      ]);
      if (!agent) {
        throw new UnprocessableEntityException({
          code: 'AGENT_NOT_FOUND',
          message: `Agent with ID "${lead.agent_id}" was not found`,
        });
      }

      const { model, provider, apiKey } = this.resolveAgentExecution(
        agent,
        overrideModelId,
      );
      return { chat, agent, model, provider, apiKey };
    }

    // 3. Agent existence check (422)
    if (!chat.agent_id) {
      throw new UnprocessableEntityException({
        code: 'CHAT_HAS_NO_AGENT',
        message: 'Chat has no assigned agent to execute completions',
      });
    }

    const agent = this.db.get<AgentRow>('SELECT * FROM agents WHERE id = ?', [
      chat.agent_id,
    ]);
    if (!agent) {
      throw new UnprocessableEntityException({
        code: 'AGENT_NOT_FOUND',
        message: `Agent with ID "${chat.agent_id}" was not found`,
      });
    }

    // 4. Resolve agent execution chain (model, provider, apiKey)
    const { model, provider, apiKey } = this.resolveAgentExecution(
      agent,
      overrideModelId,
    );

    return { chat, agent, model, provider, apiKey };
  }

  /**
   * Assembles the conversation context into a normalised structure.
   *
   * Delegates to {@link ContextConstructionService} to combine system prompt layers,
   * filter in-flight/errored messages, and fit to the model context window.
   */
  private buildContext(
    chat: ChatRow,
    agent: AgentRow,
    model?: ModelRow | null,
    options?: ContextBuildingOptions,
  ): {
    systemPrompt?: string;
    messages: AdapterMessage[];
  } {
    const assembled = this.contextConstructionService.buildForChat(
      chat,
      agent,
      model,
      options,
    );
    return {
      systemPrompt: assembled.systemPrompt,
      messages: assembled.messages,
    };
  }

  /**
   * Inspects the constructed conversation context for a chat without invoking any model provider.
   *
   * @param chatId - Chat identifier.
   * @param agentId - The agent to assemble it for: in a team chat any member,
   *   in a single-agent chat only the chat's own agent. Omitted, the chat's
   *   agent or the team's first member by position.
   * @returns Detailed inspectable breakdown of system prompt, messages, tokens, and exclusions,
   *   and the agent it was assembled for.
   */
  inspectContext(chatId: string, agentId?: string): InspectedContext {
    return this.contextConstructionService.buildByChatId(
      chatId,
      agentId ? { targetAgentId: agentId } : undefined,
    );
  }

  /**
   * Summarises conversation history into `chats.context_summary` and advances `chats.updated_at`.
   *
   * Responsibilities:
   * 1. Resolves execution chain (Chat → Agent → Model → Provider → Credential).
   *    Fails with distinct, actionable 404/422 HTTP exceptions if unrunnable.
   * 2. Reads message history in sequence order.
   * 3. Calculates compaction boundary based on `preserveRecentCount` (default: 2).
   *    Preserving recent turns retains immediate conversational thread verbatim.
   * 4. Folds any existing `chats.context_summary` together with new messages into a new summary.
   * 5. Atomically writes summary and `compacted_before_sequence` to `chats`.
   *    Messages are retained in SQLite — full history remains readable via messages endpoint.
   * 6. Records token metrics in `usage_events` under `event_type = 'chat_compaction'`.
   *
   * @param chatId - Identifier of the chat to compact.
   * @param dto - Optional overrides for model and number of recent messages to preserve.
   * @param options - Execution options including cancellation signal.
   * @returns Updated chat representation with compaction metadata.
   */
  async compactChat(
    chatId: string,
    dto?: CompactChatDto,
    options?: CompleteChatOptions,
  ): Promise<CompactChatResponseDto> {
    const preserveRecentCount = dto?.preserveRecentCount ?? 2;
    if (preserveRecentCount < 0) {
      throw new BadRequestException({
        code: 'INVALID_OPTIONS',
        message:
          'preserveRecentCount must be an integer greater than or equal to 0',
      });
    }

    // 1. Resolve execution chain & validate runnability
    const { chat, agent, model, provider, apiKey } = this.resolveExecutionChain(
      chatId,
      dto?.modelId,
    );

    // 2. Fetch all messages in sequence order
    const allMessages = this.db.all<MessageRow>(
      `SELECT id, chat_id, sequence, role, agent_id, content, status, token_count, created_at
       FROM messages
       WHERE chat_id = ?
       ORDER BY sequence ASC`,
      [chat.id],
    );

    // 3. Determine uncompacted messages:
    // If chat.compacted_before_sequence exists, messages with sequence >= compacted_before_sequence are uncompacted.
    // If no prior compaction point exists, all messages are candidates.
    const uncompactedMessages = chat.compacted_before_sequence
      ? allMessages.filter((m) => m.sequence >= chat.compacted_before_sequence!)
      : allMessages;

    // 4. Verify there are enough messages to compact
    if (uncompactedMessages.length <= preserveRecentCount) {
      throw new BadRequestException({
        code: 'NO_MESSAGES_TO_COMPACT',
        message: `Chat has no messages eligible for compaction (found ${uncompactedMessages.length} uncompacted messages, but preserveRecentCount is ${preserveRecentCount})`,
      });
    }

    // 5. Partition messages:
    // messagesToCompact: turns to fold into the summary
    // messagesToPreserve: recent turns left verbatim
    const messagesToCompact = uncompactedMessages.slice(
      0,
      uncompactedMessages.length - preserveRecentCount,
    );

    // Filter valid complete turns with non-empty content for the summarizer prompt
    const validMessagesToPrompt = messagesToCompact.filter(
      (m) =>
        m.status === 'complete' && m.content && m.content.trim().length > 0,
    );

    if (validMessagesToPrompt.length === 0) {
      throw new BadRequestException({
        code: 'NO_MESSAGES_TO_COMPACT',
        message:
          'No complete messages with content are available for compaction',
      });
    }

    // Crucial: The compaction boundary is computed from the history actually sent to the model!
    // Highest sequence sent + 1. Any message arriving while summarisation is in flight
    // will have sequence > maxSequenceSent, so it will naturally fall >= newCompactedBeforeSequence.
    const maxSequenceSent =
      messagesToCompact[messagesToCompact.length - 1].sequence;
    const newCompactedBeforeSequence = maxSequenceSent + 1;

    // 6. Build summarisation request
    const userPrompt = buildCompactionUserPrompt({
      existingSummary: chat.context_summary,
      messages: validMessagesToPrompt.map((m) => ({
        sequence: m.sequence,
        role: m.role,
        content: m.content,
      })),
    });

    const completionRequest: CompletionRequest = {
      model: model.model_identifier,
      systemPrompt: COMPACTION_SYSTEM_PROMPT,
      messages: [
        {
          role: 'user',
          content: userPrompt,
        },
      ],
      temperature: 0.2,
      maxTokens: 1024,
    };

    // 7. Invoke provider adapter inside a persisted compaction run
    const adapter: ModelAdapter = this.adapterFactory.create({
      providerId: provider.id,
      providerKind: provider.kind as ProviderKind,
      baseUrl: provider.base_url,
      apiKey,
      modelIdentifier: model.model_identifier,
    });

    return this.executeWithRun(
      chat,
      {
        instruction: 'Compact conversation history',
        operation: 'compaction',
      },
      options,
      async (runId) => {
        const stepId = this.startRunStep(runId, {
          type: 'completion',
          agentId: agent.id,
          modelId: model.id,
          summary: {
            chatId: chat.id,
            providerId: provider.id,
            modelIdentifier: model.model_identifier,
            operation: 'compaction',
          },
        });

        this.emitRunEvent(runId, 'agent.started', {
          agentId: agent.id,
          agentName: agent.name,
          modelId: model.id,
          providerId: provider.id,
          chatId: chat.id,
          operation: 'compaction',
        });

        let completionResponse: CompletionResponse;
        try {
          completionResponse = await adapter.complete(completionRequest, {
            signal: options?.signal,
          });
        } catch (error: unknown) {
          let normalized: unknown;
          if (error instanceof ModelAdapterError) {
            if (apiKey) {
              error.message = redactSecrets(error.message, [apiKey]);
              if (error.cause) {
                (error as { cause: unknown }).cause = sanitizeErrorCause(
                  error.cause,
                  [apiKey],
                );
              }
            }
            normalized = error;
          } else {
            normalized = normalizeProviderError({
              providerKind: provider.kind,
              model: model.model_identifier,
              cause: error,
              knownSecrets: apiKey ? [apiKey] : undefined,
            });
          }

          if (options?.signal?.aborted || isAbortLikeRunError(normalized)) {
            this.finishRunStep(stepId, {
              status: 'cancelled',
              summary: {
                chatId: chat.id,
                providerId: provider.id,
                modelIdentifier: model.model_identifier,
                operation: 'compaction',
              },
            });
          } else {
            const { errorCode, errorMessage } =
              extractSafeRunFailure(normalized);
            this.finishRunStep(stepId, {
              status: 'failed',
              summary: {
                chatId: chat.id,
                providerId: provider.id,
                modelIdentifier: model.model_identifier,
                operation: 'compaction',
                errorCode,
                errorMessage,
              },
            });
            this.emitRunEvent(runId, 'error', {
              code: errorCode,
              message: errorMessage,
              agentId: agent.id,
              chatId: chat.id,
              operation: 'compaction',
            });
          }

          throw normalized;
        }

        const newSummary = completionResponse.content.trim();
        const now = nowIso();

        // 8. Atomically update chat
        this.db.transaction(() => {
          this.db.run(
            `UPDATE chats
             SET context_summary = ?,
                 compacted_before_sequence = ?,
                 updated_at = ?
             WHERE id = ?`,
            [newSummary, newCompactedBeforeSequence, now, chat.id],
          );
        });

        this.finishRunStep(stepId, {
          status: 'succeeded',
          inputTokens: completionResponse.usage?.inputTokens ?? null,
          outputTokens: completionResponse.usage?.outputTokens ?? null,
          costUsd: null,
          summary: {
            chatId: chat.id,
            providerId: provider.id,
            modelIdentifier: model.model_identifier,
            operation: 'compaction',
            compactedBeforeSequence: newCompactedBeforeSequence,
          },
        });

        this.emitRunEvent(runId, 'agent.completed', {
          agentId: agent.id,
          agentName: agent.name,
          modelId: model.id,
          providerId: provider.id,
          chatId: chat.id,
          operation: 'compaction',
          compactedBeforeSequence: newCompactedBeforeSequence,
          usage: completionResponse.usage ?? null,
        });

        // Record compaction usage event (#74) outside transaction
        if (completionResponse.usage) {
          try {
            this.analytics.recordChatCompaction({
              occurredAt: now,
              agentId: agent.id,
              providerId: provider.id,
              modelId: model.id,
              chatId: chat.id,
              runId,
              inputTokens: completionResponse.usage.inputTokens ?? null,
              outputTokens: completionResponse.usage.outputTokens ?? null,
            });
          } catch (analyticsError) {
            this.logger.warn(
              `Failed to record compaction usage event: ${analyticsError instanceof Error ? analyticsError.message : String(analyticsError)}`,
            );
          }
        }

        // 9. Fetch updated chat row and calculate total compacted messages count
        const updatedChat = this.db.get<ChatRow>(
          'SELECT * FROM chats WHERE id = ?',
          [chat.id],
        )!;

        // Total messages now covered: all messages in the chat prior to the compaction boundary
        const totalCompactedCount =
          this.db.get<{ count: number }>(
            'SELECT COUNT(*) AS count FROM messages WHERE chat_id = ? AND sequence < ?',
            [chat.id, newCompactedBeforeSequence],
          )?.count ?? messagesToCompact.length;

        return {
          id: updatedChat.id,
          title: updatedChat.title ?? null,
          projectId: updatedChat.project_id ?? null,
          agentId: updatedChat.agent_id ?? null,
          teamId: updatedChat.team_id ?? null,
          contextSummary: updatedChat.context_summary ?? null,
          compactedBeforeSequence:
            updatedChat.compacted_before_sequence ?? null,
          compactedMessagesCount: totalCompactedCount,
          runId,
          createdAt: updatedChat.created_at,
          updatedAt: updatedChat.updated_at,
        };
      },
    );
  }

  /**
   * Atomically persists the assistant reply and updates `chats.updated_at`,
   * then records the `usage_events` entry outside the transaction as non-fatal
   * bookkeeping.
   *
   * Handles the provider-success-but-persistence-failure case deliberately:
   * Retries on sequence collisions up to 3 times. On unrecoverable failure,
   * logs the event and raises 500 PERSISTENCE_FAILED.
   */
  private persistAssistantReply(
    chat: ChatRow,
    agent: AgentRow,
    provider: ProviderRow,
    model: ModelRow,
    completionResponse: CompletionResponse,
    runId?: string,
  ): CompletionResponseDto {
    const tokenCount =
      typeof completionResponse.usage?.outputTokens === 'number' &&
      completionResponse.usage.outputTokens > 0
        ? completionResponse.usage.outputTokens
        : null;

    const maxRetries = 3;
    let attempts = 0;
    let persistedRow: MessageRow | null = null;

    while (attempts < maxRetries) {
      attempts += 1;
      const messageId = newId();
      const now = nowIso();

      try {
        persistedRow = this.db.transaction(() => {
          const insertSql = `
            INSERT INTO messages (
              id,
              chat_id,
              sequence,
              role,
              agent_id,
              content,
              status,
              token_count,
              created_at
            ) VALUES (
              ?,
              ?,
              (SELECT COALESCE(MAX(sequence), 0) + 1 FROM messages WHERE chat_id = ?),
              'assistant',
              ?,
              ?,
              'complete',
              ?,
              ?
            )
            RETURNING *
          `;

          const row = this.db.get<MessageRow>(insertSql, [
            messageId,
            chat.id,
            chat.id,
            agent.id,
            completionResponse.content,
            tokenCount,
            now,
          ]);

          this.db.run('UPDATE chats SET updated_at = ? WHERE id = ?', [
            now,
            chat.id,
          ]);

          return row ?? null;
        });

        if (persistedRow) {
          break;
        }
      } catch (error: any) {
        const isUniqueConstraint =
          error?.code === 'SQLITE_CONSTRAINT_UNIQUE' ||
          (typeof error?.message === 'string' &&
            error.message.includes(
              'UNIQUE constraint failed: messages.chat_id, messages.sequence',
            ));

        if (isUniqueConstraint && attempts < maxRetries) {
          continue;
        }

        this.logger.error(
          `CRITICAL: Completion succeeded for chat "${chat.id}" but persistence failed: ${error?.message}`,
        );
        throw new InternalServerErrorException({
          code: 'PERSISTENCE_FAILED',
          message:
            'Completion generated successfully but failed to persist to conversation history',
        });
      }
    }

    if (!persistedRow) {
      throw new InternalServerErrorException({
        code: 'PERSISTENCE_FAILED',
        message: 'Failed to persist completion message to database',
      });
    }

    // Record usage event (#74) outside of message persistence transaction
    try {
      this.analytics.recordChatCompletion({
        occurredAt: persistedRow.created_at,
        agentId: agent.id,
        providerId: provider.id,
        modelId: model.id,
        chatId: chat.id,
        runId: runId ?? null,
        inputTokens: completionResponse.usage?.inputTokens ?? null,
        outputTokens: completionResponse.usage?.outputTokens ?? null,
      });
    } catch (analyticsError) {
      this.logger.warn(
        `Failed to record completion usage event: ${analyticsError instanceof Error ? analyticsError.message : String(analyticsError)}`,
      );
    }

    this.emitRunEvent(runId, 'message.created', {
      messageId: persistedRow.id,
      chatId: persistedRow.chat_id,
      sequence: persistedRow.sequence,
      role: persistedRow.role,
      agentId: persistedRow.agent_id,
    });

    return {
      id: persistedRow.id,
      runId: runId ?? '',
      chatId: persistedRow.chat_id,
      sequence: persistedRow.sequence,
      role: persistedRow.role,
      agentId: persistedRow.agent_id,
      content: persistedRow.content,
      status: persistedRow.status,
      tokenCount: persistedRow.token_count,
      createdAt: persistedRow.created_at,
      usage: completionResponse.usage
        ? {
            inputTokens: completionResponse.usage.inputTokens,
            outputTokens: completionResponse.usage.outputTokens,
            totalTokens: completionResponse.usage.totalTokens,
            reasoningTokens: completionResponse.usage.reasoningTokens,
          }
        : null,
    };
  }
}
