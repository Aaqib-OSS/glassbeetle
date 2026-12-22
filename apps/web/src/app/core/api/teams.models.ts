import type { PageQuery } from './pagination';

/**
 * Orchestration strategies accepted by `POST /api/v1/teams` and
 * `PATCH /api/v1/teams/:teamId`.
 *
 * - `sequential`: agents reply one after another in roster order.
 * - `coordinator`: the coordinator leads, delegates to specialists, and synthesises.
 * - `broadcast`: every agent answers the user prompt independently in parallel.
 * - `autonomous`: the coordinator starts and agents hand off turns until done.
 */
export const TEAM_STRATEGIES = ['sequential', 'coordinator', 'broadcast', 'autonomous'] as const;
export type TeamStrategy = (typeof TEAM_STRATEGIES)[number];

/** Minimum turn cap accepted by the API for a team exchange. */
export const MIN_TEAM_MAX_TURNS = 1;

/** Maximum turn cap accepted by the API for a team exchange. */
export const MAX_TEAM_MAX_TURNS = 10;

/**
 * Turn cap the inference engine falls back to when `maxTurnsPerInteraction`
 * is `null` (or omitted on create).
 */
export const DEFAULT_TEAM_MAX_TURNS = 5;

/**
 * A team as the API represents it (`GET /api/v1/teams/:teamId`).
 *
 * A team is a roster of agents with an orchestration `strategy` and a turn cap
 * (`maxTurnsPerInteraction`). A team chat runs through the completions
 * endpoint, which dispatches to the configured strategy and honours the
 * appointed coordinator (`isCoordinator`) under the `coordinator` and
 * `autonomous` strategies.
 */
export interface Team {
  readonly id: string;
  readonly name: string;
  readonly description: string | null;
  /** How many agents are on the roster, carried on every list row. */
  readonly memberCount: number;
  readonly strategy: TeamStrategy;
  /**
   * Maximum agent turns per exchange (1–10). A stored `null` does not mean
   * unlimited — the inference engine falls back to `DEFAULT_TEAM_MAX_TURNS` (5)
   * and always caps exchanges at `MAX_TEAM_MAX_TURNS` (10).
   */
  readonly maxTurnsPerInteraction: number | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** Body for `POST /api/v1/teams`. Only `name` is required. */
export interface CreateTeamInput {
  name: string;
  description?: string | null;
  strategy?: TeamStrategy;
  maxTurnsPerInteraction?: number | null;
}

/**
 * Body for `PATCH /api/v1/teams/:teamId`.
 *
 * An omitted key leaves the field alone; an explicit `null` clears
 * `description`. `name` may not be null or empty.
 */
export type UpdateTeamInput = Partial<Omit<CreateTeamInput, 'name'>> & {
  name?: string;
};

/** Fields `GET /api/v1/teams` accepts for `sort`. */
export const TEAM_SORT_FIELDS = ['createdAt', 'updatedAt', 'name', 'id'] as const;
export type TeamSortField = (typeof TEAM_SORT_FIELDS)[number];

/** Filters for `GET /api/v1/teams`. */
export interface TeamListQuery extends PageQuery {
  readonly search?: string;
  readonly name?: string;
}

/**
 * One agent's place on a team (`GET /api/v1/teams/:teamId/members`).
 *
 * There is no id of its own: the membership is keyed by the pair, and
 * addressed as `/teams/:teamId/members/:agentId`.
 *
 * Only the agent's id is returned. Names come from the roster the shell
 * already holds, so the two cannot disagree and no extra request is made.
 */
export interface TeamMember {
  readonly teamId: string;
  readonly agentId: string;
  readonly role: string | null;
  /** Place in the roster, counting from zero. Always dense, never tied. */
  readonly position: number;
  /**
   * Whether this agent is appointed as the team's coordinator. At most one
   * member holds it; appointing another stands the previous one down.
   */
  readonly isCoordinator: boolean;
  readonly createdAt: string;
}

/** Body for `POST /api/v1/teams/:teamId/members`. The agent is appended. */
export interface AddTeamMemberInput {
  agentId: string;
  role?: string | null;
  isCoordinator?: boolean;
}

/**
 * Body for `PATCH /api/v1/teams/:teamId/members/:agentId`.
 *
 * Role and coordinator appointment can change. Position is rejected by the API:
 * the order is a dense sequence with one way in, `reorderMembers`.
 */
export interface UpdateTeamMemberInput {
  role?: string | null;
  isCoordinator?: boolean;
}

/** Longest role label the API accepts. */
export const MAX_MEMBER_ROLE_LENGTH = 60;

/** Longest team name the API accepts. */
export const MAX_TEAM_NAME_LENGTH = 120;

/** Longest team description the API accepts. */
export const MAX_TEAM_DESCRIPTION_LENGTH = 2000;
