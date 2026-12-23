import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  APP_CONFIG_NAMESPACE,
  type AppConfig,
  type LogLevelType,
  type NodeEnv,
} from './app.config.js';

/**
 * Typed accessor for application configuration.
 *
 * Consumers inject this rather than `ConfigService` so they get
 * `config.databasePath: string` instead of
 * `configService.get<string>('GLASSBEETLE_DATABASE_PATH')`, which is optional
 * and stringly-typed. Every value here has already been validated and
 * defaulted at startup.
 */
@Injectable()
export class AppConfigService {
  private readonly config: AppConfig;

  constructor(configService: ConfigService) {
    // Non-null: the namespace is registered by `AppConfigModule`, which is the
    // only thing that provides this service.
    this.config = configService.get<AppConfig>(APP_CONFIG_NAMESPACE)!;
  }

  /**
   * Run mode, from `NODE_ENV`. Defaults to `development`.
   */
  get nodeEnv(): NodeEnv {
    return this.config.nodeEnv;
  }

  /**
   * Whether the application runs in production mode.
   *
   * Convenience over comparing {@link nodeEnv} at each call site; `test` and
   * `development` both report `false`.
   */
  get isProduction(): boolean {
    return this.config.nodeEnv === 'production';
  }

  /**
   * TCP port the HTTP server listens on, bound to loopback only.
   */
  get port(): number {
    return this.config.port;
  }

  /** Root directory for the database, uploaded files, artifacts and backups. */
  get dataDir(): string {
    return this.config.dataDir;
  }

  /** Absolute path of the SQLite database file. */
  get databasePath(): string {
    return this.config.databasePath;
  }

  /** Absolute path of the encryption master key file. */
  get masterKeyPath(): string {
    return this.config.masterKeyPath;
  }

  /** Origins permitted to make cross-origin requests. */
  get corsOrigins(): readonly string[] {
    return this.config.corsOrigins;
  }

  /** Configured operational log level. */
  get logLevel(): LogLevelType {
    return this.config.logLevel;
  }

  /** Whether request/response body logging is enabled. */
  get logBody(): boolean {
    return this.config.logBody;
  }

  /** Maximum size for uploaded agent pictures in bytes. */
  get maxPictureSizeBytes(): number {
    return this.config.maxPictureSizeBytes;
  }

  /** Maximum estimated tokens allocated to memory injection per prompt. */
  get memoryTokenBudget(): number {
    return this.config.memoryTokenBudget;
  }

  /** Maximum permitted subtask nesting depth below a root task (root = 0). */
  get maxTaskDepth(): number {
    return this.config.maxTaskDepth;
  }

  /** Maximum permitted direct child subtasks under a single parent task. */
  get maxTaskChildren(): number {
    return this.config.maxTaskChildren;
  }

  /** Name the user profile is seeded with, or null to use the OS username. */
  get defaultUserName(): string | null {
    return this.config.defaultUserName;
  }
}
