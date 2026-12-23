import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type Database from 'better-sqlite3';

/**
 * Ordered list of SQL files relative to the `data/` directory.
 *
 * Foreign-key ordering:
 * 1. system_prompts
 * 2. providers
 * 3. models (references providers)
 * 4. provider_credentials (references providers)
 * 5. agents (references system_prompts, models)
 * 6. agent_memories (references agents)
 * 7. teams
 * 8. team_members (references teams, agents)
 * 9. projects
 * 10. chats (references projects, agents, teams)
 * 11. messages (references chats, agents)
 * 12. shared_memories
 * 13. artifacts (references projects, chats, agents)
 * 14. runs (references projects, chats)
 * 15. usage_events (references agents, providers, models, chats, runs)
 * 16. backups
 * 17. backup_policy
 * 18. seed (seeds backup_policy)
 * 19. user_profile (no foreign keys)
 * 20. spend_budget (no foreign keys)
 * 21-27. index files for each area
 */
export const MIGRATION_FILE_SEQUENCE = [
  'system/global.sql',
  'system/system_prompts.sql',
  'providers/providers.sql',
  'providers/models.sql',
  'providers/provider_credentials.sql',
  'agents/agents.sql',
  'agents/agents_memories.sql',
  'teams/teams.sql',
  'teams/team_members.sql',
  'projects/projects.sql',
  'chats/chats.sql',
  'chats/messages.sql',
  'memory/shared_memories.sql',
  'runs/runs.sql',
  'runs/run_steps.sql',
  'runs/run_events.sql',
  'tasks/tasks.sql',
  'tasks/task_dependencies.sql',
  'artifacts/artifacts.sql',
  'artifacts/artifact_versions.sql',
  'analytics/usage_events.sql',
  'backups/backups.sql',
  'backups/backup_policy.sql',
  'backups/seed.sql',
  'user/user_profile.sql',
  'budget/spend_budget.sql',
  'providers/index.sql',
  'agents/index.sql',
  'teams/index.sql',
  'chats/index.sql',
  'artifacts/index.sql',
  'runs/index.sql',
  'tasks/index.sql',
  'analytics/index.sql',
];

/**
 * Bundled copy of each file in {@link MIGRATION_FILE_SEQUENCE}.
 *
 * A packaged desktop build ships the compiled API without the repository's
 * `data/` directory, so {@link findDataDir} finds nothing and the schema has
 * to come from somewhere. These strings are that somewhere.
 *
 * They must be kept in step with `data/`. The files are authoritative when
 * present, so a change made only here is invisible to every developer running
 * from a checkout, and a change made only in `data/` is invisible to the
 * packaged application. `fallback-sql.spec.ts` builds the schema from both and
 * fails, naming the file, when they disagree.
 */
const FALLBACK_SQL: Record<string, string> = {
  'system/global.sql': `PRAGMA foreign_keys = ON;`,
  'system/system_prompts.sql': `CREATE TABLE system_prompts (
    id          TEXT PRIMARY KEY,
    name        TEXT NOT NULL,
    content     TEXT NOT NULL,
    created_at  TEXT NOT NULL,
    updated_at  TEXT NOT NULL
);`,
  'providers/providers.sql': `CREATE TABLE providers (
    id          TEXT PRIMARY KEY,
    name        TEXT NOT NULL,
    kind        TEXT NOT NULL CHECK (kind IN (
                    'anthropic', 'openai', 'google',
                    'ollama', 'lmstudio', 'openai_compatible'
                )),
    is_local    INTEGER NOT NULL DEFAULT 0,
    base_url    TEXT,
    enabled     INTEGER NOT NULL DEFAULT 1,
    created_at  TEXT NOT NULL,
    updated_at  TEXT NOT NULL
);`,
  'providers/models.sql': `CREATE TABLE models (
    id                     TEXT PRIMARY KEY,
    provider_id            TEXT NOT NULL REFERENCES providers(id) ON DELETE CASCADE,
    model_identifier        TEXT NOT NULL,
    display_name           TEXT NOT NULL,
    source                 TEXT NOT NULL CHECK (source IN ('discovered', 'manual')),
    context_window         INTEGER,
    default_temperature    REAL,
    default_max_tokens     INTEGER,
    enabled                INTEGER NOT NULL DEFAULT 1,
    created_at             TEXT NOT NULL,
    updated_at             TEXT NOT NULL,
    UNIQUE (provider_id, model_identifier)
);`,
  'providers/provider_credentials.sql': `CREATE TABLE provider_credentials (
    provider_id      TEXT PRIMARY KEY REFERENCES providers(id) ON DELETE CASCADE,
    encrypted_value  BLOB NOT NULL,
    nonce            BLOB NOT NULL,
    masked_preview   TEXT,
    created_at       TEXT NOT NULL,
    updated_at       TEXT NOT NULL
);`,
  'agents/agents.sql': `CREATE TABLE agents (
    id                 TEXT PRIMARY KEY,
    name               TEXT NOT NULL,
    personality        TEXT,
    instructions       TEXT,
    system_prompt_id   TEXT REFERENCES system_prompts(id) ON DELETE SET NULL,
    model_id           TEXT REFERENCES models(id) ON DELETE SET NULL,
    temperature        REAL,
    max_tokens         INTEGER,
    model_params       TEXT,
    picture_path       TEXT,
    created_at         TEXT NOT NULL,
    updated_at         TEXT NOT NULL
);`,
  'agents/agents_memories.sql': `CREATE TABLE agent_memories (
    id          TEXT PRIMARY KEY,
    agent_id    TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
    content     TEXT NOT NULL,
    tags        TEXT,
    created_at  TEXT NOT NULL,
    updated_at  TEXT NOT NULL
);`,
  'teams/teams.sql': `CREATE TABLE teams (
    id           TEXT PRIMARY KEY,
    name         TEXT NOT NULL,
    description  TEXT,
    strategy     TEXT NOT NULL DEFAULT 'sequential',
    max_turns_per_interaction INTEGER DEFAULT 5,
    created_at   TEXT NOT NULL,
    updated_at   TEXT NOT NULL
);`,
  'teams/team_members.sql': `CREATE TABLE team_members (
    team_id      TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
    agent_id     TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
    role         TEXT,
    position     INTEGER,
    is_coordinator INTEGER NOT NULL DEFAULT 0,
    created_at   TEXT NOT NULL,
    PRIMARY KEY (team_id, agent_id)
);`,
  'projects/projects.sql': `CREATE TABLE projects (
    id           TEXT PRIMARY KEY,
    name         TEXT NOT NULL,
    description  TEXT,
    image_path   TEXT,
    created_at   TEXT NOT NULL,
    updated_at   TEXT NOT NULL
);`,
  'chats/chats.sql': `CREATE TABLE chats (
    id               TEXT PRIMARY KEY,
    title            TEXT,
    project_id       TEXT REFERENCES projects(id) ON DELETE SET NULL,
    agent_id         TEXT REFERENCES agents(id) ON DELETE SET NULL,
    team_id          TEXT REFERENCES teams(id) ON DELETE SET NULL,
    context_summary            TEXT,
    compacted_before_sequence  INTEGER,
    created_at       TEXT NOT NULL,
    updated_at       TEXT NOT NULL,
    CHECK (
        (agent_id IS NOT NULL AND team_id IS NULL)
        OR (agent_id IS NULL AND team_id IS NOT NULL)
        OR (agent_id IS NULL AND team_id IS NULL)
    )
);`,
  'chats/messages.sql': `CREATE TABLE messages (
    id           TEXT PRIMARY KEY,
    chat_id      TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    sequence     INTEGER NOT NULL,
    role         TEXT NOT NULL CHECK (role IN ('user', 'assistant', 'system', 'tool')),
    agent_id     TEXT REFERENCES agents(id) ON DELETE SET NULL,
    content      TEXT NOT NULL,
    status       TEXT NOT NULL DEFAULT 'complete' CHECK (status IN (
                    'pending', 'streaming', 'complete', 'error'
                 )),
    token_count  INTEGER,
    created_at   TEXT NOT NULL,
    UNIQUE (chat_id, sequence)
);`,
  'memory/shared_memories.sql': `CREATE TABLE shared_memories (
    id          TEXT PRIMARY KEY,
    content     TEXT NOT NULL,
    tags        TEXT,
    created_at  TEXT NOT NULL,
    updated_at  TEXT NOT NULL
);`,
  'artifacts/artifacts.sql': `CREATE TABLE artifacts (
    id           TEXT PRIMARY KEY,
    project_id   TEXT REFERENCES projects(id) ON DELETE SET NULL,
    chat_id      TEXT REFERENCES chats(id) ON DELETE SET NULL,
    agent_id     TEXT REFERENCES agents(id) ON DELETE SET NULL,
    run_id       TEXT REFERENCES runs(id) ON DELETE SET NULL,
    title        TEXT NOT NULL,
    type         TEXT NOT NULL,
    mime_type    TEXT,
    content      TEXT,
    file_path    TEXT,
    version      INTEGER NOT NULL DEFAULT 1,
    created_at   TEXT NOT NULL,
    updated_at   TEXT NOT NULL
);`,
  'artifacts/artifact_versions.sql': `CREATE TABLE artifact_versions (
    id           TEXT PRIMARY KEY,
    artifact_id  TEXT NOT NULL REFERENCES artifacts(id) ON DELETE CASCADE,
    version      INTEGER NOT NULL,
    title        TEXT NOT NULL,
    type         TEXT NOT NULL,
    mime_type    TEXT,
    content      TEXT,
    file_path    TEXT,
    created_at   TEXT NOT NULL,
    UNIQUE (artifact_id, version)
);`,
  'runs/runs.sql': `CREATE TABLE runs (
    id            TEXT PRIMARY KEY,
    target_type   TEXT NOT NULL CHECK (target_type IN ('agent', 'team')),
    target_id     TEXT NOT NULL,
    project_id    TEXT REFERENCES projects(id) ON DELETE SET NULL,
    chat_id       TEXT REFERENCES chats(id) ON DELETE SET NULL,
    status        TEXT NOT NULL CHECK (status IN (
                      'queued', 'running', 'cancelling',
                      'succeeded', 'failed', 'cancelled'
                  )),
    input         TEXT NOT NULL,
    started_at    TEXT,
    ended_at      TEXT,
    error_code    TEXT,
    error_message TEXT,
    created_at    TEXT NOT NULL,
    updated_at    TEXT NOT NULL
);`,
  'runs/run_steps.sql': `CREATE TABLE run_steps (
    id             TEXT PRIMARY KEY,
    run_id         TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
    sequence       INTEGER NOT NULL,
    parent_step_id TEXT REFERENCES run_steps(id) ON DELETE SET NULL,
    agent_id       TEXT REFERENCES agents(id) ON DELETE SET NULL,
    model_id       TEXT REFERENCES models(id) ON DELETE SET NULL,
    type           TEXT NOT NULL CHECK (type IN ('completion', 'delegation', 'tool_call')),
    status         TEXT NOT NULL CHECK (status IN ('running', 'succeeded', 'failed', 'cancelled')),
    started_at     TEXT NOT NULL,
    ended_at       TEXT,
    input_tokens   INTEGER,
    output_tokens  INTEGER,
    cost_usd       REAL,
    summary        TEXT,
    created_at     TEXT NOT NULL,
    updated_at     TEXT NOT NULL,
    UNIQUE (run_id, sequence)
);`,
  'runs/run_events.sql': `CREATE TABLE run_events (
    id          TEXT PRIMARY KEY,
    run_id      TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
    sequence    INTEGER NOT NULL,
    occurred_at TEXT NOT NULL,
    type        TEXT NOT NULL CHECK (type IN (
                    'run.started', 'run.completed', 'run.failed', 'run.cancelled',
                    'agent.started', 'agent.completed', 'message.created', 'error'
                )),
    payload     TEXT NOT NULL,
    UNIQUE (run_id, sequence)
);`,
  'tasks/tasks.sql': `CREATE TABLE tasks (
    id                  TEXT PRIMARY KEY,
    run_id              TEXT REFERENCES runs(id) ON DELETE SET NULL,
    parent_task_id      TEXT REFERENCES tasks(id) ON DELETE CASCADE,
    title               TEXT NOT NULL,
    description         TEXT,
    status              TEXT NOT NULL DEFAULT 'pending' CHECK (status IN (
                            'pending', 'claimed', 'in_progress', 'blocked',
                            'completed', 'failed', 'cancelled'
                        )),
    assigned_agent_id   TEXT REFERENCES agents(id) ON DELETE SET NULL,
    created_by_agent_id TEXT REFERENCES agents(id) ON DELETE SET NULL,
    result              TEXT,
    error_message       TEXT,
    created_at          TEXT NOT NULL,
    updated_at          TEXT NOT NULL
);`,
  'tasks/task_dependencies.sql': `CREATE TABLE task_dependencies (
    task_id            TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    depends_on_task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    created_at         TEXT NOT NULL,
    PRIMARY KEY (task_id, depends_on_task_id),
    CHECK (task_id != depends_on_task_id)
);`,
  'analytics/usage_events.sql': `CREATE TABLE usage_events (
    id            TEXT PRIMARY KEY,
    occurred_at   TEXT NOT NULL,
    event_type    TEXT NOT NULL,
    agent_id      TEXT REFERENCES agents(id) ON DELETE SET NULL,
    provider_id   TEXT REFERENCES providers(id) ON DELETE SET NULL,
    model_id      TEXT REFERENCES models(id) ON DELETE SET NULL,
    chat_id       TEXT REFERENCES chats(id) ON DELETE SET NULL,
    run_id        TEXT REFERENCES runs(id) ON DELETE SET NULL,
    input_tokens  INTEGER,
    output_tokens INTEGER,
    cost_usd      REAL,
    metadata      TEXT
);`,
  'backups/backups.sql': `CREATE TABLE backups (
    id           TEXT PRIMARY KEY,
    file_path    TEXT NOT NULL,
    size_bytes   INTEGER NOT NULL,
    trigger      TEXT NOT NULL CHECK (trigger IN ('manual', 'scheduled')),
    created_at   TEXT NOT NULL
);`,
  'backups/backup_policy.sql': `CREATE TABLE backup_policy (
    id                INTEGER PRIMARY KEY CHECK (id = 1),
    enabled           INTEGER NOT NULL DEFAULT 0,
    frequency         TEXT NOT NULL DEFAULT 'daily' CHECK (frequency IN ('hourly', 'daily', 'weekly')),
    retention_count   INTEGER NOT NULL DEFAULT 7,
    target_directory  TEXT,
    updated_at        TEXT NOT NULL
);`,
  'backups/seed.sql': `INSERT INTO backup_policy (id, enabled, frequency, retention_count, target_directory, updated_at)
VALUES (1, 0, 'daily', 7, NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));`,
  'user/user_profile.sql': `CREATE TABLE user_profile (
    id                  TEXT PRIMARY KEY,
    singleton           INTEGER NOT NULL DEFAULT 1 CHECK (singleton = 1) UNIQUE,
    display_name        TEXT,
    pronouns            TEXT,
    about               TEXT,
    locale              TEXT,
    timezone            TEXT,
    include_in_prompts  INTEGER NOT NULL DEFAULT 1,
    picture_path        TEXT,
    picture_updated_at  TEXT,
    created_at          TEXT NOT NULL,
    updated_at          TEXT NOT NULL
);`,
  'budget/spend_budget.sql': `CREATE TABLE spend_budget (
    id           TEXT PRIMARY KEY,
    singleton    INTEGER NOT NULL DEFAULT 1 CHECK (singleton = 1) UNIQUE,
    limit_usd    REAL,
    period       TEXT NOT NULL DEFAULT 'monthly'
                 CHECK (period IN ('daily', 'weekly', 'monthly')),
    created_at   TEXT NOT NULL,
    updated_at   TEXT NOT NULL
);`,
  'providers/index.sql': `CREATE INDEX idx_models_provider_id ON models(provider_id);`,
  'agents/index.sql': `CREATE INDEX idx_agents_system_prompt_id ON agents(system_prompt_id);
CREATE INDEX idx_agents_model_id ON agents(model_id);
CREATE INDEX idx_agent_memories_agent_id ON agent_memories(agent_id);`,
  'teams/index.sql': `CREATE INDEX idx_team_members_agent_id ON team_members(agent_id);`,
  'chats/index.sql': `CREATE INDEX idx_chats_project_id ON chats(project_id);
CREATE INDEX idx_chats_agent_id ON chats(agent_id);
CREATE INDEX idx_chats_team_id ON chats(team_id);
CREATE INDEX idx_messages_chat_id_sequence ON messages(chat_id, sequence);`,
  'artifacts/index.sql': `CREATE INDEX idx_artifacts_project_id ON artifacts(project_id);
CREATE INDEX idx_artifacts_chat_id ON artifacts(chat_id);
CREATE INDEX idx_artifacts_agent_id ON artifacts(agent_id);
CREATE INDEX idx_artifacts_run_id ON artifacts(run_id);
CREATE INDEX idx_artifact_versions_artifact_id ON artifact_versions(artifact_id, version DESC);`,
  'runs/index.sql': `CREATE INDEX idx_runs_status ON runs(status);
CREATE INDEX idx_runs_target ON runs(target_type, target_id);
CREATE INDEX idx_runs_project_id ON runs(project_id);
CREATE INDEX idx_runs_chat_id ON runs(chat_id);
CREATE INDEX idx_run_steps_run_id_sequence ON run_steps(run_id, sequence);
CREATE INDEX idx_run_steps_parent_step_id ON run_steps(parent_step_id);
CREATE INDEX idx_run_steps_agent_id ON run_steps(agent_id);
CREATE INDEX idx_run_events_run_id_sequence ON run_events(run_id, sequence);
CREATE INDEX idx_run_events_type ON run_events(type);
CREATE INDEX idx_run_events_occurred_at ON run_events(occurred_at);`,
  'tasks/index.sql': `CREATE INDEX idx_tasks_run_id ON tasks(run_id);
CREATE INDEX idx_tasks_parent_task_id ON tasks(parent_task_id);
CREATE INDEX idx_tasks_status ON tasks(status);
CREATE INDEX idx_tasks_assigned_agent_id ON tasks(assigned_agent_id);
CREATE INDEX idx_task_dependencies_depends_on ON task_dependencies(depends_on_task_id);`,
  'analytics/index.sql': `CREATE INDEX idx_usage_events_occurred_at ON usage_events(occurred_at);
CREATE INDEX idx_usage_events_agent_id ON usage_events(agent_id);
CREATE INDEX idx_usage_events_provider_id ON usage_events(provider_id);
CREATE INDEX idx_usage_events_model_id ON usage_events(model_id);
CREATE INDEX idx_usage_events_run_id ON usage_events(run_id);`,
};

/**
 * Resolves the location of the `data/` directory on disk.
 *
 * Tried relative to the working directory first, then to this module, because
 * the API is started from the repository root, from `apps/api`, and from a test
 * runner's own directory. A candidate counts only if it contains
 * `system/system_prompts.sql`, so an unrelated `data/` folder is not mistaken
 * for the schema.
 *
 * @returns The absolute path, or `null` in a packaged build that ships no
 * `data/` directory — {@link loadSqlContent} then uses the bundled DDL.
 */
export function findDataDir(): string | null {
  const currentDir = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    resolve(process.cwd(), 'data'),
    resolve(process.cwd(), '../data'),
    resolve(process.cwd(), '../../data'),
    resolve(currentDir, '../../../data'),
    resolve(currentDir, '../../data'),
  ];

  for (const candidate of candidates) {
    if (
      existsSync(candidate) &&
      existsSync(join(candidate, 'system', 'system_prompts.sql'))
    ) {
      return candidate;
    }
  }
  return null;
}

/**
 * Loads SQL content for a relative path from the data directory if available,
 * otherwise falling back to the bundled DDL content.
 *
 * @param relativePath - Entry from {@link MIGRATION_FILE_SEQUENCE}.
 * @param dataDir - Result of {@link findDataDir}, or `null`.
 * @returns The DDL, or an empty string when the path is in neither source.
 * Returning `''` rather than throwing is deliberate, and the caller skips it. In
 * a checkout the file under `data/` wins, so a missing bundled copy only shows
 * up in a packaged build, on a user's machine. A throw there would stop the API
 * from starting at all, since {@link runMigrations} runs when `DatabaseService`
 * connects at startup. A skipped file costs only the tables and indexes it
 * would have created. `fallback-sql.spec.ts` keeps the empty case from
 * shipping: it fails when an entry in {@link MIGRATION_FILE_SEQUENCE} has no
 * file or no bundled copy, or when the two build different schemas.
 */
export function loadSqlContent(
  relativePath: string,
  dataDir: string | null,
): string {
  if (dataDir) {
    const fullPath = join(dataDir, relativePath);
    if (existsSync(fullPath)) {
      return readFileSync(fullPath, 'utf-8');
    }
  }
  return FALLBACK_SQL[relativePath] ?? '';
}

/**
 * Name recorded for the initial bootstrap in `schema_migrations`.
 */
export const INITIAL_MIGRATION_NAME = '001_initial_bootstrap';

/**
 * A schema change applied after the initial bootstrap.
 */
export interface IncrementalMigration {
  /** Name recorded in `schema_migrations`; must never change once released. */
  readonly name: string;
  /** DDL applied inside a single transaction. */
  readonly sql: string;
  /**
   * Run with foreign-key enforcement disabled, for a migration that rebuilds a
   * table other tables reference. Dropping the old table would otherwise fire
   * their `ON DELETE` actions and destroy or detach real rows.
   */
  readonly withoutForeignKeys?: boolean;
}

/**
 * Schema changes for databases that already carry the initial bootstrap.
 *
 * `MIGRATION_FILE_SEQUENCE` only ever runs on a database that has no schema at
 * all, so appending a file to it reaches fresh installations and nothing else.
 * Every installation that exists today has `001_initial_bootstrap` recorded and
 * would never see the new table. Each entry here closes that gap for one
 * change.
 *
 * The DDL is written out rather than reused from `FALLBACK_SQL`: a released
 * migration is frozen history, while the bootstrap DDL is free to evolve. If
 * the two shared a string, editing the bootstrap would retroactively change
 * what an already-applied migration claims to have done.
 *
 * `IF NOT EXISTS` keeps each entry harmless on a database that just received
 * the same table from the bootstrap sequence.
 */
export const MIGRATIONS_AFTER_BOOTSTRAP: readonly IncrementalMigration[] = [
  {
    name: '002_user_profile',
    sql: `CREATE TABLE IF NOT EXISTS user_profile (
    id                  TEXT PRIMARY KEY,
    singleton           INTEGER NOT NULL DEFAULT 1 CHECK (singleton = 1) UNIQUE,
    display_name        TEXT,
    pronouns            TEXT,
    about               TEXT,
    locale              TEXT,
    timezone            TEXT,
    include_in_prompts  INTEGER NOT NULL DEFAULT 1,
    picture_path        TEXT,
    picture_updated_at  TEXT,
    created_at          TEXT NOT NULL,
    updated_at          TEXT NOT NULL
);`,
  },
  {
    name: '003_spend_budget',
    sql: `CREATE TABLE IF NOT EXISTS spend_budget (
    id           TEXT PRIMARY KEY,
    singleton    INTEGER NOT NULL DEFAULT 1 CHECK (singleton = 1) UNIQUE,
    limit_usd    REAL,
    period       TEXT NOT NULL DEFAULT 'monthly'
                 CHECK (period IN ('daily', 'weekly', 'monthly')),
    created_at   TEXT NOT NULL,
    updated_at   TEXT NOT NULL
);`,
  },
  {
    name: '004_chat_compaction_sequence',
    sql: `ALTER TABLE chats ADD COLUMN compacted_before_sequence INTEGER;`,
  },
  {
    name: '005_team_orchestration_strategies',
    sql: `ALTER TABLE teams ADD COLUMN strategy TEXT NOT NULL DEFAULT 'sequential';
ALTER TABLE teams ADD COLUMN max_turns_per_interaction INTEGER DEFAULT 5;
ALTER TABLE team_members ADD COLUMN is_coordinator INTEGER NOT NULL DEFAULT 0;`,
  },
  {
    name: '006_artifact_versions',
    sql: `CREATE TABLE IF NOT EXISTS artifact_versions (
    id           TEXT PRIMARY KEY,
    artifact_id  TEXT NOT NULL REFERENCES artifacts(id) ON DELETE CASCADE,
    version      INTEGER NOT NULL,
    title        TEXT NOT NULL,
    type         TEXT NOT NULL,
    mime_type    TEXT,
    content      TEXT,
    file_path    TEXT,
    created_at   TEXT NOT NULL,
    UNIQUE (artifact_id, version)
);
CREATE INDEX IF NOT EXISTS idx_artifact_versions_artifact_id ON artifact_versions(artifact_id, version DESC);`,
  },
  {
    name: '007_chat_owner_set_null',
    withoutForeignKeys: true,
    sql: `CREATE TABLE chats_new (
    id               TEXT PRIMARY KEY,
    title            TEXT,
    project_id       TEXT REFERENCES projects(id) ON DELETE SET NULL,
    agent_id         TEXT REFERENCES agents(id) ON DELETE SET NULL,
    team_id          TEXT REFERENCES teams(id) ON DELETE SET NULL,
    context_summary            TEXT,
    compacted_before_sequence  INTEGER,
    created_at       TEXT NOT NULL,
    updated_at       TEXT NOT NULL,
    CHECK (
        (agent_id IS NOT NULL AND team_id IS NULL)
        OR (agent_id IS NULL AND team_id IS NOT NULL)
        OR (agent_id IS NULL AND team_id IS NULL)
    )
);
INSERT INTO chats_new (id, title, project_id, agent_id, team_id, context_summary, compacted_before_sequence, created_at, updated_at)
SELECT id, title, project_id, agent_id, team_id, context_summary, compacted_before_sequence, created_at, updated_at FROM chats;
DROP TABLE chats;
ALTER TABLE chats_new RENAME TO chats;
CREATE INDEX IF NOT EXISTS idx_chats_project_id ON chats(project_id);
CREATE INDEX IF NOT EXISTS idx_chats_agent_id ON chats(agent_id);
CREATE INDEX IF NOT EXISTS idx_chats_team_id ON chats(team_id);`,
  },
  {
    name: '008_runs',
    sql: `CREATE TABLE IF NOT EXISTS runs (
    id            TEXT PRIMARY KEY,
    target_type   TEXT NOT NULL CHECK (target_type IN ('agent', 'team')),
    target_id     TEXT NOT NULL,
    project_id    TEXT REFERENCES projects(id) ON DELETE SET NULL,
    chat_id       TEXT REFERENCES chats(id) ON DELETE SET NULL,
    status        TEXT NOT NULL CHECK (status IN (
                      'queued', 'running', 'cancelling',
                      'succeeded', 'failed', 'cancelled'
                  )),
    input         TEXT NOT NULL,
    started_at    TEXT,
    ended_at      TEXT,
    error_code    TEXT,
    error_message TEXT,
    created_at    TEXT NOT NULL,
    updated_at    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_runs_status ON runs(status);
CREATE INDEX IF NOT EXISTS idx_runs_target ON runs(target_type, target_id);
CREATE INDEX IF NOT EXISTS idx_runs_project_id ON runs(project_id);
CREATE INDEX IF NOT EXISTS idx_runs_chat_id ON runs(chat_id);
ALTER TABLE usage_events ADD COLUMN run_id TEXT REFERENCES runs(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_usage_events_run_id ON usage_events(run_id);`,
  },
  {
    name: '009_run_events',
    sql: `CREATE TABLE IF NOT EXISTS run_events (
    id          TEXT PRIMARY KEY,
    run_id      TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
    sequence    INTEGER NOT NULL,
    occurred_at TEXT NOT NULL,
    type        TEXT NOT NULL CHECK (type IN (
                    'run.started', 'run.completed', 'run.failed', 'run.cancelled',
                    'agent.started', 'agent.completed', 'message.created', 'error'
                )),
    payload     TEXT NOT NULL,
    UNIQUE (run_id, sequence)
);
CREATE INDEX IF NOT EXISTS idx_run_events_run_id_sequence ON run_events(run_id, sequence);
CREATE INDEX IF NOT EXISTS idx_run_events_type ON run_events(type);
CREATE INDEX IF NOT EXISTS idx_run_events_occurred_at ON run_events(occurred_at);`,
  },
  {
    name: '010_run_steps_and_artifact_run_id',
    sql: `CREATE TABLE IF NOT EXISTS run_steps (
    id             TEXT PRIMARY KEY,
    run_id         TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
    sequence       INTEGER NOT NULL,
    parent_step_id TEXT REFERENCES run_steps(id) ON DELETE SET NULL,
    agent_id       TEXT REFERENCES agents(id) ON DELETE SET NULL,
    model_id       TEXT REFERENCES models(id) ON DELETE SET NULL,
    type           TEXT NOT NULL CHECK (type IN ('completion', 'delegation', 'tool_call')),
    status         TEXT NOT NULL CHECK (status IN ('running', 'succeeded', 'failed', 'cancelled')),
    started_at     TEXT NOT NULL,
    ended_at       TEXT,
    input_tokens   INTEGER,
    output_tokens  INTEGER,
    cost_usd       REAL,
    summary        TEXT,
    created_at     TEXT NOT NULL,
    updated_at     TEXT NOT NULL,
    UNIQUE (run_id, sequence)
);
CREATE INDEX IF NOT EXISTS idx_run_steps_run_id_sequence ON run_steps(run_id, sequence);
CREATE INDEX IF NOT EXISTS idx_run_steps_parent_step_id ON run_steps(parent_step_id);
CREATE INDEX IF NOT EXISTS idx_run_steps_agent_id ON run_steps(agent_id);
ALTER TABLE artifacts ADD COLUMN run_id TEXT REFERENCES runs(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_artifacts_run_id ON artifacts(run_id);`,
  },
  {
    name: '011_tasks',
    sql: `CREATE TABLE IF NOT EXISTS tasks (
    id                  TEXT PRIMARY KEY,
    run_id              TEXT REFERENCES runs(id) ON DELETE SET NULL,
    parent_task_id      TEXT REFERENCES tasks(id) ON DELETE CASCADE,
    title               TEXT NOT NULL,
    description         TEXT,
    status              TEXT NOT NULL DEFAULT 'pending' CHECK (status IN (
                            'pending', 'claimed', 'in_progress', 'blocked',
                            'completed', 'failed', 'cancelled'
                        )),
    assigned_agent_id   TEXT REFERENCES agents(id) ON DELETE SET NULL,
    created_by_agent_id TEXT REFERENCES agents(id) ON DELETE SET NULL,
    result              TEXT,
    error_message       TEXT,
    created_at          TEXT NOT NULL,
    updated_at          TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS task_dependencies (
    task_id            TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    depends_on_task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    created_at         TEXT NOT NULL,
    PRIMARY KEY (task_id, depends_on_task_id),
    CHECK (task_id != depends_on_task_id)
);
CREATE INDEX IF NOT EXISTS idx_tasks_run_id ON tasks(run_id);
CREATE INDEX IF NOT EXISTS idx_tasks_parent_task_id ON tasks(parent_task_id);
CREATE INDEX IF NOT EXISTS idx_tasks_status ON tasks(status);
CREATE INDEX IF NOT EXISTS idx_tasks_assigned_agent_id ON tasks(assigned_agent_id);
CREATE INDEX IF NOT EXISTS idx_task_dependencies_depends_on ON task_dependencies(depends_on_task_id);`,
  },
];

/**
 * Whether a migration has already been recorded in `schema_migrations`.
 *
 * The record is what makes migrations idempotent; the DDL itself is not
 * re-examined.
 */
function isApplied(db: Database.Database, name: string): boolean {
  return (
    db
      .prepare('SELECT name FROM schema_migrations WHERE name = ?')
      .get(name) !== undefined
  );
}

/**
 * Creates the whole schema from `MIGRATION_FILE_SEQUENCE` on an empty database.
 *
 * The entire sequence and its `schema_migrations` record share one transaction,
 * so a database is either fully bootstrapped or untouched — never left holding
 * the first few tables.
 *
 * Does nothing once {@link INITIAL_MIGRATION_NAME} is recorded, which is why a
 * new table needs an entry in {@link MIGRATIONS_AFTER_BOOTSTRAP} as well as a
 * file in the sequence.
 */
function applyInitialBootstrap(db: Database.Database): void {
  if (isApplied(db, INITIAL_MIGRATION_NAME)) {
    return;
  }

  const dataDir = findDataDir();

  const applyMigration = db.transaction(() => {
    for (const relPath of MIGRATION_FILE_SEQUENCE) {
      const sql = loadSqlContent(relPath, dataDir);
      if (sql.trim()) {
        db.exec(sql);
      }
    }

    db.prepare(
      'INSERT INTO schema_migrations (name, applied_at) VALUES (?, ?)',
    ).run(INITIAL_MIGRATION_NAME, new Date().toISOString());
  });

  applyMigration();
}

/**
 * Applies the incremental migrations an existing database is missing.
 *
 * Each migration gets its own transaction, so a failure leaves every earlier
 * one applied and recorded rather than rolling the whole set back.
 */
function applyIncrementalMigrations(db: Database.Database): void {
  for (const migration of MIGRATIONS_AFTER_BOOTSTRAP) {
    if (isApplied(db, migration.name)) {
      continue;
    }

    const foreignKeysWereEnabled =
      migration.withoutForeignKeys === true &&
      (db.pragma('foreign_keys', { simple: true }) as number) === 1;

    if (foreignKeysWereEnabled) {
      db.pragma('foreign_keys = OFF');
    }

    try {
      const apply = db.transaction(() => {
        for (const statement of migration.sql.split(';')) {
          const trimmed = statement.trim();
          if (!trimmed) continue;
          try {
            db.exec(trimmed);
          } catch (err: unknown) {
            const message = err instanceof Error ? err.message : String(err);
            if (
              !message.includes('duplicate column name') &&
              !message.includes('no such table')
            ) {
              throw err;
            }
          }
        }

        if (migration.withoutForeignKeys) {
          const violations = db.pragma('foreign_key_check') as unknown[];
          if (violations.length > 0) {
            throw new Error(
              `Migration "${migration.name}" left ${violations.length} foreign key violation(s)`,
            );
          }
        }

        db.prepare(
          'INSERT INTO schema_migrations (name, applied_at) VALUES (?, ?)',
        ).run(migration.name, new Date().toISOString());
      });

      apply();
    } finally {
      if (foreignKeysWereEnabled) {
        db.pragma('foreign_keys = ON');
      }
    }
  }
}

/**
 * Brings a database up to the current schema and records what it applied.
 *
 * Runs in two phases: the bootstrap, which builds the whole schema on an empty
 * database, and the incremental migrations, which are the only thing an
 * already-bootstrapped database can still receive.
 *
 * Creates the `schema_migrations` ledger first, since both phases read it.
 * Called by `DatabaseService.connect()` on every start and is idempotent, so an
 * up-to-date database only pays for two lookups.
 *
 * @throws Error propagated from SQLite if a migration's DDL fails. Startup then
 * fails, which is intended: serving requests against a half-migrated schema
 * would be worse.
 */
export function runMigrations(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      applied_at TEXT NOT NULL
    );
  `);

  applyInitialBootstrap(db);
  applyIncrementalMigrations(db);
}
