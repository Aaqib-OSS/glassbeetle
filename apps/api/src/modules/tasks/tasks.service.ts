import {
  Injectable,
  NotFoundException,
  Optional,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  createPaginatedResponse,
  type PaginatedResponse,
} from '../../common/pagination/paginated-response.dto.js';
import {
  buildPaginationSqlFragment,
  escapeLikePattern,
} from '../../common/pagination/sql-query-builder.js';
import { newId } from '../../common/persistence/identifiers.js';
import { nowIso } from '../../common/persistence/timestamps.js';
import {
  DEFAULT_MAX_TASK_CHILDREN,
  DEFAULT_MAX_TASK_DEPTH,
} from '../../config/app.config.js';
import { AppConfigService } from '../../config/app-config.service.js';
import { DatabaseService } from '../../database/database.service.js';
import {
  mapTaskRowToResponse,
  type CreateSubtaskDto,
  type CreateTaskDto,
  type ListRunTasksQueryDto,
  type ListSubtasksQueryDto,
  type ListTaskDependenciesQueryDto,
  type ListTasksQueryDto,
  type SetTaskDependenciesDto,
  type TaskResponseDto,
  type TaskResultResponseDto,
  type UpdateTaskDto,
} from './dto/index.js';
import {
  serializeTaskResult,
  type TaskRow,
  type TaskRowWithCounts,
} from './tasks.types.js';

/** SQL predicate evaluating whether task `t` has any incomplete dependency. */
const HAS_UNMET_DEPENDENCIES_SQL = `EXISTS (
  SELECT 1
  FROM task_dependencies td
  JOIN tasks dep ON dep.id = td.depends_on_task_id
  WHERE td.task_id = t.id AND dep.status != 'completed'
)`;

/** SQL expression computing the effective status of task `t`. */
const EFFECTIVE_STATUS_SQL = `CASE
  WHEN t.status = 'pending' AND ${HAS_UNMET_DEPENDENCIES_SQL} THEN 'blocked'
  ELSE t.status
END`;

/** Enriched SELECT list for mapping `tasks` rows to {@link TaskResponseDto}. */
const TASK_SELECT_WITH_COUNTS_SQL = `SELECT
  t.*,
  (SELECT COUNT(*) FROM tasks sub WHERE sub.parent_task_id = t.id) AS subtask_count,
  (SELECT COUNT(*) FROM task_dependencies td WHERE td.task_id = t.id) AS dependency_count,
  (SELECT COUNT(*)
   FROM task_dependencies td
   JOIN tasks dep ON dep.id = td.depends_on_task_id
   WHERE td.task_id = t.id AND dep.status != 'completed') AS unmet_dependency_count
FROM tasks t`;

/** Allow-listed sort columns for task collection endpoints. */
export const ALLOWED_TASK_SORT_COLUMNS: Readonly<Record<string, string>> = {
  createdAt: 't.created_at',
  created_at: 't.created_at',
  updatedAt: 't.updated_at',
  updated_at: 't.updated_at',
  title: 't.title',
  status: EFFECTIVE_STATUS_SQL,
  id: 't.id',
};

/** Optional cap overrides for testing or custom wiring. */
export interface TaskGraphLimits {
  readonly maxTaskDepth?: number;
  readonly maxTaskChildren?: number;
}

/**
 * Persistence and graph-integrity service for the Tasks work graph (#487).
 *
 * ## Key Design Decisions
 * 1. **Derived `blocked` status**:
 *    `tasks.status` stores the task's own lifecycle state (`pending`, `claimed`,
 *    `in_progress`, `completed`, `failed`, `cancelled`). Whenever a `pending`
 *    task has at least one dependency whose status is not `completed`, reads
 *    and `?status=` filters evaluate its effective status as `blocked`. This
 *    guarantees tasks unblock immediately when dependencies complete or are
 *    deleted without fan-out updates or drift.
 * 2. **Cycles are impossible (transactional detection)**:
 *    Both dependency cycles (`PUT /tasks/:taskId/dependencies`) and parent
 *    hierarchy cycles (`PATCH /tasks/:taskId` `parentTaskId`) are checked
 *    inside the same SQLite write transaction as the mutation, returning `422`
 *    with a domain code (`TASK_DEPENDENCY_CYCLE` / `TASK_PARENT_CYCLE`) and the
 *    exact offending path in the error message.
 * 3. **Configurable depth and breadth caps**:
 *    Subtask nesting depth (default `5`, `GLASSBEETLE_MAX_TASK_DEPTH`) and
 *    direct child count per parent (default `25`,
 *    `GLASSBEETLE_MAX_TASK_CHILDREN`) are enforced inside the write
 *    transaction and fail with `422 TASK_DEPTH_LIMIT_EXCEEDED` or
 *    `422 TASK_BREADTH_LIMIT_EXCEEDED` naming the configured limit.
 * 4. **Cascade deletion of subtasks (`ON DELETE CASCADE`)**:
 *    Following the house pattern (chats cascade messages, artifacts cascade
 *    versions, runs cascade steps and events), deleting a task cascades to its
 *    subtasks and to all `task_dependencies` edges on both sides, leaving zero
 *    dangling dependency rows.
 * 5. **Bounded JSON `result` (64 KiB)**:
 *    `result` is capped at 64 KiB UTF-8 JSON (`400 TASK_RESULT_TOO_LARGE`);
 *    large deliverables belong in `/api/v1/artifacts`.
 */
@Injectable()
export class TasksService {
  constructor(
    private readonly db: DatabaseService,
    @Optional() private readonly config?: AppConfigService,
    @Optional() private readonly limitOverrides?: TaskGraphLimits,
  ) {}

  /** Active maximum subtask nesting depth below a root task (root = depth 0). */
  get maxTaskDepth(): number {
    return (
      this.limitOverrides?.maxTaskDepth ??
      this.config?.maxTaskDepth ??
      DEFAULT_MAX_TASK_DEPTH
    );
  }

  /** Active maximum number of direct child subtasks per parent task. */
  get maxTaskChildren(): number {
    return (
      this.limitOverrides?.maxTaskChildren ??
      this.config?.maxTaskChildren ??
      DEFAULT_MAX_TASK_CHILDREN
    );
  }

  /**
   * Lists tasks across the workspace with standard pagination, allow-listed
   * sorting, and filters (`status`, `runId`, `assignedAgentId`, `parentTaskId`,
   * `search`/`title`).
   */
  findAll(
    query: Partial<ListTasksQueryDto> = {},
  ): PaginatedResponse<TaskResponseDto> {
    return this.queryTasks(query);
  }

  /**
   * Lists tasks attached to a specific run (`GET /runs/:runId/tasks`).
   *
   * @throws NotFoundException (`404 RUN_NOT_FOUND`) when the run does not exist.
   */
  findByRun(
    runId: string,
    query: Partial<ListRunTasksQueryDto> = {},
  ): PaginatedResponse<TaskResponseDto> {
    this.requireRunExists(runId);
    return this.queryTasks({
      ...query,
      runId,
    });
  }

  /**
   * Retrieves a single task with its derived status and graph counts.
   *
   * @throws NotFoundException (`404 TASK_NOT_FOUND`) when the task does not exist.
   */
  findOne(taskId: string): TaskResponseDto {
    const row = this.getTaskWithCounts(taskId);
    if (!row) {
      throw new NotFoundException({
        code: 'TASK_NOT_FOUND',
        message: `Task with ID "${taskId}" not found`,
      });
    }
    return mapTaskRowToResponse(row);
  }

  /**
   * Creates a new task (optionally attached to a run, parent task, or agents).
   */
  create(dto: CreateTaskDto): TaskResponseDto {
    const serializedResult =
      dto.result !== undefined ? serializeTaskResult(dto.result) : null;

    const createdId = this.db.transaction(() => {
      if (dto.runId) {
        this.assertRunReferenceExists(dto.runId);
      }
      if (dto.assignedAgentId) {
        this.assertAgentReferenceExists(dto.assignedAgentId, 'assignedAgentId');
      }
      if (dto.createdByAgentId) {
        this.assertAgentReferenceExists(
          dto.createdByAgentId,
          'createdByAgentId',
        );
      }
      if (dto.parentTaskId) {
        this.assertParentHierarchyValid({
          parentTaskId: dto.parentTaskId,
          missingParentAsNotFound: false,
        });
      }

      const id = newId();
      const now = nowIso();

      this.db.run(
        `INSERT INTO tasks (
           id, run_id, parent_task_id, title, description, status,
           assigned_agent_id, created_by_agent_id, result, error_message,
           created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, ?, NULL, ?, ?)`,
        [
          id,
          dto.runId ?? null,
          dto.parentTaskId ?? null,
          dto.title,
          dto.description ?? null,
          dto.assignedAgentId ?? null,
          dto.createdByAgentId ?? null,
          serializedResult,
          now,
          now,
        ],
      );

      return id;
    });

    return this.findOne(createdId);
  }

  /**
   * Creates a direct subtask beneath `parentTaskId`
   * (`POST /tasks/:taskId/subtasks`).
   *
   * Inherits the parent task's `runId` when `dto.runId` is omitted.
   *
   * @throws NotFoundException (`404 TASK_NOT_FOUND`) when the parent task does not exist.
   * @throws UnprocessableEntityException (`422 TASK_DEPTH_LIMIT_EXCEEDED` / `422 TASK_BREADTH_LIMIT_EXCEEDED`) when a cap is reached.
   */
  createSubtask(parentTaskId: string, dto: CreateSubtaskDto): TaskResponseDto {
    const serializedResult =
      dto.result !== undefined ? serializeTaskResult(dto.result) : null;

    const createdId = this.db.transaction(() => {
      const parent = this.assertParentHierarchyValid({
        parentTaskId,
        missingParentAsNotFound: true,
      });

      const resolvedRunId = dto.runId !== undefined ? dto.runId : parent.run_id;
      if (resolvedRunId) {
        this.assertRunReferenceExists(resolvedRunId);
      }
      if (dto.assignedAgentId) {
        this.assertAgentReferenceExists(dto.assignedAgentId, 'assignedAgentId');
      }
      if (dto.createdByAgentId) {
        this.assertAgentReferenceExists(
          dto.createdByAgentId,
          'createdByAgentId',
        );
      }

      const id = newId();
      const now = nowIso();

      this.db.run(
        `INSERT INTO tasks (
           id, run_id, parent_task_id, title, description, status,
           assigned_agent_id, created_by_agent_id, result, error_message,
           created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, ?, NULL, ?, ?)`,
        [
          id,
          resolvedRunId ?? null,
          parentTaskId,
          dto.title,
          dto.description ?? null,
          dto.assignedAgentId ?? null,
          dto.createdByAgentId ?? null,
          serializedResult,
          now,
          now,
        ],
      );

      return id;
    });

    return this.findOne(createdId);
  }

  /**
   * Lists direct subtasks of `parentTaskId` (`GET /tasks/:taskId/subtasks`).
   *
   * @throws NotFoundException (`404 TASK_NOT_FOUND`) when `parentTaskId` does not exist.
   */
  listSubtasks(
    parentTaskId: string,
    query: Partial<ListSubtasksQueryDto> = {},
  ): PaginatedResponse<TaskResponseDto> {
    this.requireTaskRow(parentTaskId);
    return this.queryTasks({
      ...query,
      parentTaskId,
    });
  }

  /**
   * Partially updates a task (`PATCH /tasks/:taskId`).
   *
   * Rejects direct writes to `status: 'blocked'` (derived status), checks for
   * parent hierarchy cycles and depth/breadth caps when `parentTaskId` changes,
   * and enforces the 64 KiB `result` cap.
   */
  update(taskId: string, dto: UpdateTaskDto): TaskResponseDto {
    if (dto.status === 'blocked') {
      throw new UnprocessableEntityException({
        code: 'DERIVED_STATUS_NOT_WRITABLE',
        message:
          'Task status "blocked" is derived from unmet dependencies and cannot be set directly',
      });
    }

    const serializedResult =
      dto.result !== undefined ? serializeTaskResult(dto.result) : undefined;

    this.db.transaction(() => {
      const existing = this.requireTaskRow(taskId);

      if (dto.runId !== undefined && dto.runId !== null) {
        this.assertRunReferenceExists(dto.runId);
      }
      if (dto.assignedAgentId !== undefined && dto.assignedAgentId !== null) {
        this.assertAgentReferenceExists(dto.assignedAgentId, 'assignedAgentId');
      }
      if (dto.parentTaskId !== undefined && dto.parentTaskId !== null) {
        this.assertParentHierarchyValid({
          taskId,
          parentTaskId: dto.parentTaskId,
          currentParentTaskId: existing.parent_task_id,
          missingParentAsNotFound: false,
        });
      }

      const setClauses: string[] = [];
      const setParams: unknown[] = [];

      if (dto.title !== undefined && dto.title !== existing.title) {
        setClauses.push('title = ?');
        setParams.push(dto.title);
      }

      if (dto.description !== undefined) {
        const nextDescription = dto.description ?? null;
        if (nextDescription !== existing.description) {
          setClauses.push('description = ?');
          setParams.push(nextDescription);
        }
      }

      if (dto.status !== undefined && dto.status !== existing.status) {
        setClauses.push('status = ?');
        setParams.push(dto.status);
      }

      if (dto.runId !== undefined) {
        const nextRunId = dto.runId ?? null;
        if (nextRunId !== existing.run_id) {
          setClauses.push('run_id = ?');
          setParams.push(nextRunId);
        }
      }

      if (dto.parentTaskId !== undefined) {
        const nextParent = dto.parentTaskId ?? null;
        if (nextParent !== existing.parent_task_id) {
          setClauses.push('parent_task_id = ?');
          setParams.push(nextParent);
        }
      }

      if (dto.assignedAgentId !== undefined) {
        const nextAgent = dto.assignedAgentId ?? null;
        if (nextAgent !== existing.assigned_agent_id) {
          setClauses.push('assigned_agent_id = ?');
          setParams.push(nextAgent);
        }
      }

      if (
        serializedResult !== undefined &&
        serializedResult !== existing.result
      ) {
        setClauses.push('result = ?');
        setParams.push(serializedResult);
      }

      if (dto.errorMessage !== undefined) {
        const nextErr = dto.errorMessage ?? null;
        if (nextErr !== existing.error_message) {
          setClauses.push('error_message = ?');
          setParams.push(nextErr);
        }
      }

      if (setClauses.length === 0) {
        return;
      }

      setClauses.push('updated_at = ?');
      setParams.push(nowIso());
      setParams.push(taskId);

      this.db.run(
        `UPDATE tasks SET ${setClauses.join(', ')} WHERE id = ?`,
        setParams,
      );
    });

    return this.findOne(taskId);
  }

  /**
   * Deletes a task (`DELETE /tasks/:taskId`), cascading to its subtasks and all
   * incident rows in `task_dependencies`.
   *
   * @throws NotFoundException (`404 TASK_NOT_FOUND`) when the task does not exist.
   */
  remove(taskId: string): void {
    const existing = this.requireTaskRow(taskId);
    this.db.run('DELETE FROM tasks WHERE id = ?', [existing.id]);
  }

  /**
   * Lists the tasks that `taskId` directly depends on
   * (`GET /tasks/:taskId/dependencies`) using the standard collection envelope.
   *
   * @throws NotFoundException (`404 TASK_NOT_FOUND`) when `taskId` does not exist.
   */
  listDependencies(
    taskId: string,
    query: Partial<ListTaskDependenciesQueryDto> = {},
  ): PaginatedResponse<TaskResponseDto> {
    this.requireTaskRow(taskId);

    const total =
      this.db.get<{ total: number }>(
        'SELECT COUNT(*) AS total FROM task_dependencies WHERE task_id = ?',
        [taskId],
      )?.total ?? 0;

    const sqlFragment = buildPaginationSqlFragment({
      query: {
        limit: query.limit ?? 50,
        offset: query.offset ?? 0,
        sort: query.sort,
        order: query.order,
      },
      allowedSortColumns: ALLOWED_TASK_SORT_COLUMNS,
      defaultSortKey: 'createdAt',
      defaultOrder: 'asc',
      tiebreakerColumn: 't.id',
    });

    const rows = this.db.all<TaskRowWithCounts>(
      `${TASK_SELECT_WITH_COUNTS_SQL}
       JOIN task_dependencies dep_edge ON dep_edge.depends_on_task_id = t.id
       WHERE dep_edge.task_id = ?
       ${sqlFragment.clauseSql}`,
      [taskId, ...sqlFragment.params],
    );

    return createPaginatedResponse(
      rows.map(mapTaskRowToResponse),
      total,
      sqlFragment.params[0],
      sqlFragment.params[1],
    );
  }

  /**
   * Atomically replaces the dependency set for `taskId`
   * (`PUT /tasks/:taskId/dependencies`).
   *
   * Cycle detection runs inside the same SQLite write transaction as the
   * replacement so concurrent writers cannot race to introduce a cycle.
   *
   * @throws NotFoundException (`404 TASK_NOT_FOUND`) when `taskId` does not exist.
   * @throws UnprocessableEntityException (`422 DEPENDENCY_TASK_NOT_FOUND`) when a target task does not exist.
   * @throws UnprocessableEntityException (`422 TASK_DEPENDENCY_CYCLE`) when any edge closes a direct or transitive cycle, with the offending path in the message.
   */
  setDependencies(
    taskId: string,
    dto: SetTaskDependenciesDto,
  ): PaginatedResponse<TaskResponseDto> {
    const uniqueDepIds = Array.from(new Set(dto.dependsOnTaskIds));

    this.db.transaction(() => {
      this.requireTaskRow(taskId);

      // Validate every referenced dependency exists and check direct self-loop
      for (const depId of uniqueDepIds) {
        if (depId === taskId) {
          const cyclePath = [taskId, taskId];
          throw new UnprocessableEntityException({
            code: 'TASK_DEPENDENCY_CYCLE',
            message: `Dependency creates a cycle: ${cyclePath.join(' -> ')}`,
            details: { cyclePath },
          });
        }

        const depRow = this.db.get<{ id: string }>(
          'SELECT id FROM tasks WHERE id = ?',
          [depId],
        );
        if (!depRow) {
          throw new UnprocessableEntityException({
            code: 'DEPENDENCY_TASK_NOT_FOUND',
            message: `Referenced dependency task "${depId}" does not exist`,
          });
        }
      }

      // Check transitive cycles against existing edges (excluding taskId's own
      // outgoing edges since they are being replaced atomically).
      for (const depId of uniqueDepIds) {
        const pathToTask = this.findDependencyPath(depId, taskId, taskId);
        if (pathToTask !== null) {
          const cyclePath = [taskId, ...pathToTask];
          throw new UnprocessableEntityException({
            code: 'TASK_DEPENDENCY_CYCLE',
            message: `Dependency creates a cycle: ${cyclePath.join(' -> ')}`,
            details: { cyclePath },
          });
        }
      }

      const now = nowIso();
      this.db.run('DELETE FROM task_dependencies WHERE task_id = ?', [taskId]);

      for (const depId of uniqueDepIds) {
        this.db.run(
          `INSERT INTO task_dependencies (task_id, depends_on_task_id, created_at)
           VALUES (?, ?, ?)`,
          [taskId, depId, now],
        );
      }

      this.db.run('UPDATE tasks SET updated_at = ? WHERE id = ?', [
        now,
        taskId,
      ]);
    });

    return this.listDependencies(taskId);
  }

  /**
   * Retrieves the compact result projection for a task
   * (`GET /tasks/:taskId/result`).
   *
   * @throws NotFoundException (`404 TASK_NOT_FOUND`) when `taskId` does not exist.
   */
  getResult(taskId: string): TaskResultResponseDto {
    const task = this.findOne(taskId);
    return {
      taskId: task.id,
      status: task.status,
      available: task.result !== null,
      result: task.result,
      errorMessage: task.errorMessage,
      updatedAt: task.updatedAt,
    };
  }

  /**
   * Shared collection query builder supporting derived `blocked` status
   * filtering, nullable foreign-key filters (`"null"`), and substring search.
   */
  private queryTasks(
    query: Partial<ListTasksQueryDto>,
  ): PaginatedResponse<TaskResponseDto> {
    const conditions: string[] = [];
    const filterParams: unknown[] = [];

    if (query.status !== undefined) {
      if (query.status === 'blocked') {
        conditions.push(
          `(t.status = 'pending' AND ${HAS_UNMET_DEPENDENCIES_SQL})`,
        );
      } else if (query.status === 'pending') {
        conditions.push(
          `(t.status = 'pending' AND NOT ${HAS_UNMET_DEPENDENCIES_SQL})`,
        );
      } else {
        conditions.push('t.status = ?');
        filterParams.push(query.status);
      }
    }

    if (query.runId !== undefined) {
      if (query.runId === 'null' || query.runId === '') {
        conditions.push('t.run_id IS NULL');
      } else {
        conditions.push('t.run_id = ?');
        filterParams.push(query.runId);
      }
    }

    if (query.assignedAgentId !== undefined) {
      if (query.assignedAgentId === 'null' || query.assignedAgentId === '') {
        conditions.push('t.assigned_agent_id IS NULL');
      } else {
        conditions.push('t.assigned_agent_id = ?');
        filterParams.push(query.assignedAgentId);
      }
    }

    if (query.parentTaskId !== undefined) {
      if (query.parentTaskId === 'null' || query.parentTaskId === '') {
        conditions.push('t.parent_task_id IS NULL');
      } else {
        conditions.push('t.parent_task_id = ?');
        filterParams.push(query.parentTaskId);
      }
    }

    const titleSearch = query.title ?? query.search;
    if (titleSearch !== undefined && titleSearch.trim() !== '') {
      conditions.push("t.title LIKE ? ESCAPE '\\'");
      filterParams.push(`%${escapeLikePattern(titleSearch.trim())}%`);
    }

    const whereClause =
      conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

    const total =
      this.db.get<{ total: number }>(
        `SELECT COUNT(*) AS total FROM tasks t ${whereClause}`,
        filterParams,
      )?.total ?? 0;

    const sqlFragment = buildPaginationSqlFragment({
      query: {
        limit: query.limit ?? 50,
        offset: query.offset ?? 0,
        sort: query.sort,
        order: query.order,
      },
      allowedSortColumns: ALLOWED_TASK_SORT_COLUMNS,
      defaultSortKey: 'createdAt',
      defaultOrder: 'desc',
      tiebreakerColumn: 't.id',
    });

    const rows = this.db.all<TaskRowWithCounts>(
      `${TASK_SELECT_WITH_COUNTS_SQL} ${whereClause} ${sqlFragment.clauseSql}`,
      [...filterParams, ...sqlFragment.params],
    );

    return createPaginatedResponse(
      rows.map(mapTaskRowToResponse),
      total,
      sqlFragment.params[0],
      sqlFragment.params[1],
    );
  }

  /**
   * Shortest-path BFS over `task_dependencies` from `startId` to `targetId`,
   * ignoring outgoing edges of `ignoreOutgoingOf`.
   *
   * Returns `[startId, ..., targetId]` if reachable, or `null` otherwise.
   * Must be called inside the active write transaction.
   */
  private findDependencyPath(
    startId: string,
    targetId: string,
    ignoreOutgoingOf: string,
  ): string[] | null {
    const visited = new Set<string>([startId]);
    const parentOf = new Map<string, string>();
    const queue: string[] = [startId];

    while (queue.length > 0) {
      const current = queue.shift()!;
      if (current === ignoreOutgoingOf) {
        continue;
      }

      const neighbors = this.db.all<{ depends_on_task_id: string }>(
        'SELECT depends_on_task_id FROM task_dependencies WHERE task_id = ?',
        [current],
      );

      for (const { depends_on_task_id: next } of neighbors) {
        if (next === targetId) {
          const path: string[] = [targetId];
          let cursor: string | undefined = current;
          while (cursor !== undefined) {
            path.push(cursor);
            cursor = parentOf.get(cursor);
          }
          return path.reverse();
        }
        if (!visited.has(next)) {
          visited.add(next);
          parentOf.set(next, current);
          queue.push(next);
        }
      }
    }

    return null;
  }

  /**
   * Validates that attaching `taskId` (new or existing) under `parentTaskId`
   * creates no parent-child cycle and stays within both `maxTaskDepth` and
   * `maxTaskChildren`. Must run inside the active write transaction.
   */
  private assertParentHierarchyValid(params: {
    readonly taskId?: string;
    readonly parentTaskId: string;
    readonly currentParentTaskId?: string | null;
    readonly missingParentAsNotFound: boolean;
  }): TaskRow {
    const {
      taskId,
      parentTaskId,
      currentParentTaskId,
      missingParentAsNotFound,
    } = params;

    const parentRow = this.db.get<TaskRow>('SELECT * FROM tasks WHERE id = ?', [
      parentTaskId,
    ]);
    if (!parentRow) {
      if (missingParentAsNotFound) {
        throw new NotFoundException({
          code: 'TASK_NOT_FOUND',
          message: `Task with ID "${parentTaskId}" not found`,
        });
      }
      throw new UnprocessableEntityException({
        code: 'PARENT_TASK_NOT_FOUND',
        message: `Referenced parentTaskId "${parentTaskId}" does not exist`,
      });
    }

    if (taskId !== undefined && taskId === parentTaskId) {
      const cyclePath = [taskId, taskId];
      throw new UnprocessableEntityException({
        code: 'TASK_PARENT_CYCLE',
        message: `Parent assignment creates a cycle: ${cyclePath.join(' -> ')}`,
        details: { cyclePath },
      });
    }

    // Walk ancestors of parentTaskId to detect reparenting cycles and compute depth.
    const chainFromParent: string[] = [parentRow.id];
    const seen = new Set<string>([parentRow.id]);
    let cursor: TaskRow | undefined = parentRow;

    while (cursor && cursor.parent_task_id !== null) {
      const ancestorId: string = cursor.parent_task_id;
      if (taskId !== undefined && ancestorId === taskId) {
        const cyclePath = [
          taskId,
          ...chainFromParent.slice().reverse(),
          taskId,
        ];
        throw new UnprocessableEntityException({
          code: 'TASK_PARENT_CYCLE',
          message: `Parent assignment creates a cycle: ${cyclePath.join(' -> ')}`,
          details: { cyclePath },
        });
      }
      if (seen.has(ancestorId)) {
        break;
      }
      seen.add(ancestorId);
      chainFromParent.push(ancestorId);
      cursor = this.db.get<TaskRow>('SELECT * FROM tasks WHERE id = ?', [
        ancestorId,
      ]);
    }

    // Root tasks are at depth 0; child of root is depth 1.
    const parentDepth = chainFromParent.length - 1;
    const subtreeHeight =
      taskId !== undefined ? this.computeSubtreeHeight(taskId) : 0;
    const resultingDepth = parentDepth + 1 + subtreeHeight;

    if (resultingDepth > this.maxTaskDepth) {
      throw new UnprocessableEntityException({
        code: 'TASK_DEPTH_LIMIT_EXCEEDED',
        message: `Subtask nesting depth (${resultingDepth}) exceeds the maximum allowed depth of ${this.maxTaskDepth}`,
        details: {
          depth: resultingDepth,
          maxTaskDepth: this.maxTaskDepth,
        },
      });
    }

    const isSameParent =
      currentParentTaskId !== undefined && currentParentTaskId === parentTaskId;
    if (!isSameParent) {
      const childCount =
        this.db.get<{ cnt: number }>(
          'SELECT COUNT(*) AS cnt FROM tasks WHERE parent_task_id = ?',
          [parentTaskId],
        )?.cnt ?? 0;

      if (childCount >= this.maxTaskChildren) {
        throw new UnprocessableEntityException({
          code: 'TASK_BREADTH_LIMIT_EXCEEDED',
          message: `Parent task "${parentTaskId}" already has ${childCount} subtasks, reaching the maximum allowed breadth of ${this.maxTaskChildren}`,
          details: {
            childCount,
            maxTaskChildren: this.maxTaskChildren,
          },
        });
      }
    }

    return parentRow;
  }

  /**
   * Computes the maximum descendant edge distance below `rootTaskId` (0 if leaf).
   */
  private computeSubtreeHeight(rootTaskId: string): number {
    const row = this.db.get<{ max_depth: number | null }>(
      `WITH RECURSIVE descendants(id, depth) AS (
         SELECT id, 0 FROM tasks WHERE id = ?
         UNION ALL
         SELECT t.id, d.depth + 1
         FROM tasks t
         JOIN descendants d ON t.parent_task_id = d.id
       )
       SELECT MAX(depth) AS max_depth FROM descendants`,
      [rootTaskId],
    );
    return Number(row?.max_depth ?? 0);
  }

  private getTaskWithCounts(taskId: string): TaskRowWithCounts | undefined {
    return this.db.get<TaskRowWithCounts>(
      `${TASK_SELECT_WITH_COUNTS_SQL} WHERE t.id = ?`,
      [taskId],
    );
  }

  private requireTaskRow(taskId: string): TaskRow {
    const row = this.db.get<TaskRow>('SELECT * FROM tasks WHERE id = ?', [
      taskId,
    ]);
    if (!row) {
      throw new NotFoundException({
        code: 'TASK_NOT_FOUND',
        message: `Task with ID "${taskId}" not found`,
      });
    }
    return row;
  }

  private requireRunExists(runId: string): void {
    const row = this.db.get<{ id: string }>(
      'SELECT id FROM runs WHERE id = ?',
      [runId],
    );
    if (!row) {
      throw new NotFoundException({
        code: 'RUN_NOT_FOUND',
        message: `Run with ID "${runId}" not found`,
      });
    }
  }

  private assertRunReferenceExists(runId: string): void {
    const row = this.db.get<{ id: string }>(
      'SELECT id FROM runs WHERE id = ?',
      [runId],
    );
    if (!row) {
      throw new UnprocessableEntityException({
        code: 'RUN_NOT_FOUND',
        message: `Referenced runId "${runId}" does not exist`,
      });
    }
  }

  private assertAgentReferenceExists(agentId: string, fieldName: string): void {
    const row = this.db.get<{ id: string }>(
      'SELECT id FROM agents WHERE id = ?',
      [agentId],
    );
    if (!row) {
      throw new UnprocessableEntityException({
        code: 'AGENT_NOT_FOUND',
        message: `Referenced ${fieldName} "${agentId}" does not exist`,
      });
    }
  }
}
