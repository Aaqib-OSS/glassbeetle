import {
  deriveEffectiveTaskStatus,
  parseTaskResult,
  type TaskRowWithCounts,
} from '../tasks.types.js';
import type { TaskResponseDto } from './task-response.dto.js';

/**
 * Maps a `tasks` row enriched with graph counts to {@link TaskResponseDto},
 * deriving the effective `'blocked'` status when `status === 'pending'` and at
 * least one dependency is incomplete.
 */
export function mapTaskRowToResponse(row: TaskRowWithCounts): TaskResponseDto {
  const unmetDependencyCount = Number(row.unmet_dependency_count ?? 0);
  const effectiveStatus = deriveEffectiveTaskStatus(
    row.status,
    unmetDependencyCount,
  );

  return {
    id: row.id,
    runId: row.run_id ?? null,
    parentTaskId: row.parent_task_id ?? null,
    title: row.title,
    description: row.description ?? null,
    status: effectiveStatus,
    assignedAgentId: row.assigned_agent_id ?? null,
    createdByAgentId: row.created_by_agent_id ?? null,
    result: parseTaskResult(row.result),
    errorMessage: row.error_message ?? null,
    subtaskCount: Number(row.subtask_count ?? 0),
    dependencyCount: Number(row.dependency_count ?? 0),
    unmetDependencyCount,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}
