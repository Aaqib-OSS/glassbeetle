import { parseJsonColumn } from '../../../common/persistence/row-mapping.js';
import type { RunInput, RunRecord, RunRow } from '../runs.types.js';
import type { RunResponseDto } from './run-response.dto.js';

/**
 * Maps a raw SQLite `runs` row to the API {@link RunResponseDto} / {@link RunRecord} shape.
 *
 * Nullable columns are always emitted as `null` rather than omitted, matching
 * `docs/api-conventions.md`.
 */
export function mapRunRowToResponse(row: RunRow): RunResponseDto & RunRecord {
  const parsedInput = parseJsonColumn<RunInput>(row.input, { instruction: '' });
  const input: RunInput = {
    instruction:
      typeof parsedInput.instruction === 'string'
        ? parsedInput.instruction
        : '',
    ...(parsedInput.operation !== undefined
      ? { operation: parsedInput.operation }
      : {}),
  };

  return {
    id: row.id,
    target: {
      type: row.target_type,
      id: row.target_id,
    },
    projectId: row.project_id,
    chatId: row.chat_id,
    status: row.status,
    input,
    startedAt: row.started_at,
    endedAt: row.ended_at,
    errorCode: row.error_code,
    errorMessage: row.error_message,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}
