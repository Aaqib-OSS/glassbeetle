import { Module } from '@nestjs/common';
import { RunTasksController } from './run-tasks.controller.js';
import { TasksController } from './tasks.controller.js';
import { TasksService } from './tasks.service.js';

/**
 * Owns the Tasks work graph (`/tasks`, `/tasks/:taskId/subtasks`,
 * `/tasks/:taskId/dependencies`, `/tasks/:taskId/result`, and
 * `/runs/:runId/tasks`).
 *
 * ## Key Graph Invariants
 * - **Derived `blocked` status**: `tasks.status` records the task's own
 *   lifecycle state; `blocked` is derived on read and in `?status=` queries
 *   whenever a `pending` task has at least one non-`completed` dependency.
 * - **Cycle freedom**: Both dependency edges and `parent_task_id` updates are
 *   validated inside the SQLite write transaction so direct and transitive
 *   cycles are impossible even under concurrent agents.
 * - **Configurable depth & breadth caps**: Enforced via `AppConfigService`
 *   (`GLASSBEETLE_MAX_TASK_DEPTH`, default `5`; `GLASSBEETLE_MAX_TASK_CHILDREN`,
 *   default `25`).
 * - **Cascade deletion**: Deleting a task cascades to subtasks and to all
 *   `task_dependencies` rows on both sides, matching the house cascade pattern
 *   used by chats, artifacts, and runs.
 * - **Result size limit**: JSON `result` is capped at 64 KiB; substantial
 *   deliverables belong in `/api/v1/artifacts`.
 */
@Module({
  controllers: [TasksController, RunTasksController],
  providers: [TasksService],
  exports: [TasksService],
})
export class TasksModule {}
