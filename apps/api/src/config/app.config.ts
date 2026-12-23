import { isAbsolute } from 'node:path';
import { registerAs } from '@nestjs/config';
import {
  resolveDefaultDataDir,
  resolveDefaultDatabasePath,
  resolveDefaultMasterKeyPath,
} from './data-dir.js';

/**
 * Configuration namespace key.
 */
export const APP_CONFIG_NAMESPACE = 'app';

/**
 * Run mode of the application.
 */
export type NodeEnv = 'development' | 'production' | 'test';

/**
 * Operational log verbosity, in increasing order of severity.
 *
 * Mirrors Nest's own logger levels so the configured value can be handed to
 * the logger without translation.
 */
export type LogLevelType = 'debug' | 'log' | 'info' | 'warn' | 'error';

/**
 * Fully resolved application configuration.
 *
 * Every field is non-optional: defaults are applied and validation has run by
 * the time this object exists, so consumers never deal with `string | undefined`.
 */
export interface AppConfig {
  /** Run mode. */
  readonly nodeEnv: NodeEnv;
  /** TCP port the HTTP server listens on. */
  readonly port: number;
  /** Root directory for the database, uploaded files, artifacts and backups. */
  readonly dataDir: string;
  /** Absolute path of the SQLite database file. */
  readonly databasePath: string;
  /** Absolute path of the encryption master key file. */
  readonly masterKeyPath: string;
  /** Origins permitted to make cross-origin requests to the API. */
  readonly corsOrigins: readonly string[];
  /** Configured operational log level. */
  readonly logLevel: LogLevelType;
  /** Whether body contents (prompts, messages) are logged. */
  readonly logBody: boolean;
  /** Maximum size for uploaded agent pictures in bytes. */
  readonly maxPictureSizeBytes: number;
  /** Default token budget for semantic memory injection into system prompts. */
  readonly memoryTokenBudget: number;
  /** Maximum permitted subtask nesting depth below a root task (root = depth 0). */
  readonly maxTaskDepth: number;
  /** Maximum permitted direct child subtasks under a single parent task. */
  readonly maxTaskChildren: number;
  /**
   * Name the user profile is seeded with on first read.
   *
   * `null` means "ask the operating system", which is the default and the
   * reason the setting exists at all: it lets a packaged or containerised run
   * state the name explicitly where `os.userInfo()` would report something
   * unhelpful like `root`.
   */
  readonly defaultUserName: string | null;
}

/**
 * Default port, matching what the Angular dev server and the Tauri shell expect.
 */
export const DEFAULT_PORT = 3000;

/**
 * Default maximum size for agent profile pictures in bytes (5 MB).
 */
export const DEFAULT_MAX_PICTURE_SIZE_BYTES = 5 * 1024 * 1024;

/**
 * Default token budget for injecting persistent memories into a system prompt
 * (docs/rfc-semantic-memory.md §5.3).
 */
export const DEFAULT_MEMORY_TOKEN_BUDGET = 2_048;

/**
 * Default maximum subtask nesting depth beneath a root task (root = depth 0).
 * Prevents unbounded recursive task decomposition by autonomous agents (#487).
 */
export const DEFAULT_MAX_TASK_DEPTH = 5;

/**
 * Default maximum number of direct child subtasks under any single parent task.
 * Prevents unbounded fan-out by autonomous agents (#487).
 */
export const DEFAULT_MAX_TASK_CHILDREN = 25;

/**
 * Origins the desktop application legitimately reaches the API from.
 *
 * The frontend presents a different origin depending on how it runs: the
 * Angular dev server, the macOS/Linux Tauri webview, and the Windows Tauri
 * webview. Anything outside this list is a third-party page and must not
 * receive a permissive CORS header.
 */
export const DEFAULT_CORS_ORIGINS: readonly string[] = [
  'http://localhost:4200',
  'tauri://localhost',
  'http://tauri.localhost',
];

/**
 * Builds the resolved configuration from the validated environment.
 *
 * `dataDir` drives `databasePath`, so setting only `GLASSBEETLE_DATA_DIR` moves
 * the whole installation while `GLASSBEETLE_DATABASE_PATH` can still override
 * the database independently.
 */
export default registerAs(APP_CONFIG_NAMESPACE, (): AppConfig => {
  const env = process.env;

  const dataDir = env.GLASSBEETLE_DATA_DIR?.trim()
    ? env.GLASSBEETLE_DATA_DIR.trim()
    : resolveDefaultDataDir();

  const databasePath = env.GLASSBEETLE_DATABASE_PATH?.trim()
    ? env.GLASSBEETLE_DATABASE_PATH.trim()
    : resolveDefaultDatabasePath(dataDir);

  const masterKeyPath = env.GLASSBEETLE_MASTER_KEY_FILE?.trim()
    ? env.GLASSBEETLE_MASTER_KEY_FILE.trim()
    : resolveDefaultMasterKeyPath(dataDir);

  const rawLogLevel = env.GLASSBEETLE_LOG_LEVEL?.trim().toLowerCase();
  const logLevel: LogLevelType =
    rawLogLevel === 'debug' ||
    rawLogLevel === 'log' ||
    rawLogLevel === 'info' ||
    rawLogLevel === 'warn' ||
    rawLogLevel === 'error'
      ? (rawLogLevel as LogLevelType)
      : 'log';

  const rawLogBody = env.GLASSBEETLE_LOG_BODY?.trim().toLowerCase();
  const logBody = rawLogBody === 'true' || rawLogBody === '1';

  const maxPictureSizeBytes = env.GLASSBEETLE_MAX_PICTURE_SIZE_BYTES
    ? Number(env.GLASSBEETLE_MAX_PICTURE_SIZE_BYTES)
    : DEFAULT_MAX_PICTURE_SIZE_BYTES;

  const memoryTokenBudget =
    env.GLASSBEETLE_MEMORY_TOKEN_BUDGET !== undefined &&
    env.GLASSBEETLE_MEMORY_TOKEN_BUDGET.trim() !== ''
      ? Number(env.GLASSBEETLE_MEMORY_TOKEN_BUDGET)
      : DEFAULT_MEMORY_TOKEN_BUDGET;

  const maxTaskDepth =
    env.GLASSBEETLE_MAX_TASK_DEPTH !== undefined &&
    env.GLASSBEETLE_MAX_TASK_DEPTH.trim() !== ''
      ? Number(env.GLASSBEETLE_MAX_TASK_DEPTH)
      : DEFAULT_MAX_TASK_DEPTH;

  const maxTaskChildren =
    env.GLASSBEETLE_MAX_TASK_CHILDREN !== undefined &&
    env.GLASSBEETLE_MAX_TASK_CHILDREN.trim() !== ''
      ? Number(env.GLASSBEETLE_MAX_TASK_CHILDREN)
      : DEFAULT_MAX_TASK_CHILDREN;

  const defaultUserName = env.GLASSBEETLE_USER_NAME?.trim()
    ? env.GLASSBEETLE_USER_NAME.trim()
    : null;

  return {
    nodeEnv: (env.NODE_ENV as NodeEnv | undefined) ?? 'development',
    port: env.PORT ? Number(env.PORT) : DEFAULT_PORT,
    dataDir,
    databasePath,
    masterKeyPath,
    corsOrigins: parseCorsOrigins(env.GLASSBEETLE_CORS_ORIGINS),
    logLevel,
    logBody,
    maxPictureSizeBytes,
    memoryTokenBudget,
    maxTaskDepth,
    maxTaskChildren,
    defaultUserName,
  };
});

/**
 * Parses the comma-separated CORS origin allowlist.
 *
 * An unset value keeps the built-in defaults. An explicitly empty value means
 * "allow nothing", which is a legitimate lockdown rather than a reason to fall
 * back to the defaults.
 */
export function parseCorsOrigins(raw: string | undefined): readonly string[] {
  if (raw === undefined) {
    return DEFAULT_CORS_ORIGINS;
  }

  return raw
    .split(',')
    .map((origin) => origin.trim())
    .filter((origin) => origin.length > 0);
}

/**
 * Asserts that a configured path is absolute.
 *
 * A relative data directory would resolve against the process working
 * directory, which differs between `npm run dev:api`, a packaged Tauri build
 * and a test run — silently scattering user data across three locations.
 */
export function assertAbsolutePath(label: string, value: string): void {
  if (!isAbsolute(value)) {
    throw new Error(`${label} must be an absolute path, received "${value}"`);
  }
}
