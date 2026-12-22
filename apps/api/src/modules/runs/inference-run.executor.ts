import { Injectable, UnprocessableEntityException } from '@nestjs/common';
import { newId } from '../../common/persistence/identifiers.js';
import { nowIso } from '../../common/persistence/timestamps.js';
import { DatabaseService } from '../../database/database.service.js';
import { RequestAbortedError } from '../../model-adapters/errors/index.js';
import type { ChatRow } from '../chats/dto/chat.mapper.js';
import { InferenceService } from '../inference/inference.service.js';
import type {
  RunExecutionContext,
  RunExecutionOutcome,
  RunExecutor,
} from './run-executor.interface.js';

const MAX_DERIVED_CHAT_TITLE_LENGTH = 80;

function deriveRunChatTitle(instruction: string): string {
  const collapsed = instruction.replace(/\s+/g, ' ').trim();
  if (collapsed.length <= MAX_DERIVED_CHAT_TITLE_LENGTH) {
    return collapsed || 'Run';
  }
  return `${collapsed.slice(0, MAX_DERIVED_CHAT_TITLE_LENGTH - 1).trimEnd()}…`;
}

/**
 * Default {@link RunExecutor} backed by {@link InferenceService}.
 *
 * Keeps all execution-chain resolution (agent/team → model → provider →
 * credential) and multi-agent turn orchestration in {@link InferenceService}
 * rather than duplicating it. When a run does not name an existing chat, a
 * dedicated backing chat owned by the target is created and linked back to the
 * run row before the instruction is posted and completed.
 */
@Injectable()
export class InferenceRunExecutor implements RunExecutor {
  constructor(
    private readonly db: DatabaseService,
    private readonly inferenceService: InferenceService,
  ) {}

  async execute(context: RunExecutionContext): Promise<RunExecutionOutcome> {
    const { run, signal } = context;

    if (signal.aborted) {
      throw new RequestAbortedError('Run cancelled before execution started');
    }

    const chatId = this.resolveOrCreateChat(run);

    if (signal.aborted) {
      throw new RequestAbortedError('Run cancelled before sending instruction');
    }

    this.appendUserInstruction(chatId, run.input.instruction);

    await this.inferenceService.completeChat(chatId, undefined, {
      signal,
      runId: run.id,
    });

    return { chatId };
  }

  private resolveOrCreateChat(run: RunExecutionContext['run']): string {
    if (run.chatId !== null) {
      const existing = this.db.get<ChatRow>(
        'SELECT * FROM chats WHERE id = ?',
        [run.chatId],
      );
      if (!existing) {
        throw new UnprocessableEntityException({
          code: 'CHAT_NOT_FOUND',
          message: `Chat with ID "${run.chatId}" no longer exists`,
        });
      }
      return existing.id;
    }

    const chatId = newId();
    const now = nowIso();
    const title = deriveRunChatTitle(run.input.instruction);
    const agentId = run.target.type === 'agent' ? run.target.id : null;
    const teamId = run.target.type === 'team' ? run.target.id : null;

    this.db.transaction(() => {
      this.db.run(
        `INSERT INTO chats (id, title, project_id, agent_id, team_id, context_summary, compacted_before_sequence, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, NULL, NULL, ?, ?)`,
        [chatId, title, run.projectId, agentId, teamId, now, now],
      );
      this.db.run('UPDATE runs SET chat_id = ?, updated_at = ? WHERE id = ?', [
        chatId,
        now,
        run.id,
      ]);
    });

    return chatId;
  }

  private appendUserInstruction(chatId: string, instruction: string): void {
    const messageId = newId();
    const now = nowIso();

    this.db.transaction(() => {
      const seqRow = this.db.get<{ next_seq: number }>(
        'SELECT COALESCE(MAX(sequence), 0) + 1 AS next_seq FROM messages WHERE chat_id = ?',
        [chatId],
      );
      const sequence = seqRow?.next_seq ?? 1;

      this.db.run(
        `INSERT INTO messages (id, chat_id, sequence, role, agent_id, content, status, token_count, created_at)
         VALUES (?, ?, ?, 'user', NULL, ?, 'complete', NULL, ?)`,
        [messageId, chatId, sequence, instruction, now],
      );
      this.db.run('UPDATE chats SET updated_at = ? WHERE id = ?', [
        now,
        chatId,
      ]);
    });
  }
}
