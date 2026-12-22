import { Logger } from '@nestjs/common';

/**
 * Default polling interval for detecting reparenting to PID 1 on Unix.
 */
export const SIDECAR_PPID_POLL_INTERVAL_MS = 1_000;

/**
 * Default grace period for `app.close()` before forcing process exit.
 *
 * Budgeted below the desktop shell's `SidecarManager::stop` 3-second wait
 * before `SIGKILL` so a wedged provider cannot turn a dead shell into an
 * orphaned API holding the loopback port.
 */
export const SIDECAR_SHUTDOWN_TIMEOUT_MS = 2_500;

/** Minimal application handle required by the sidecar orphan guard. */
export interface ClosableApp {
  close(): Promise<void>;
}

/** Minimal readable stream surface used to detect stdin EOF from the parent shell. */
export interface StdinLike {
  resume(): void;
  on(event: 'end', listener: () => void): unknown;
  off?(event: 'end', listener: () => void): unknown;
}

/** Injectable dependencies for testing {@link installSidecarOrphanGuard}. */
export interface SidecarOrphanGuardOptions {
  readonly stdin?: StdinLike;
  readonly getPpid?: () => number;
  readonly exit?: (code: number) => void;
  readonly pollIntervalMs?: number;
  readonly shutdownTimeoutMs?: number;
  readonly logger?: Pick<Logger, 'log' | 'warn' | 'error'>;
}

/** Handle returned by {@link installSidecarOrphanGuard}. */
export interface SidecarOrphanGuardHandle {
  /**
   * Binds the created Nest application so orphan triggers run `app.close()`
   * (triggering `DatabaseService` WAL checkpointing and `BackupSchedulerService`
   * graceful stop) instead of terminating immediately.
   */
  attachApp(app: ClosableApp): void;
  /** Stops the watchdog interval and detaches the stdin EOF listener. */
  disarm(): void;
}

/**
 * Installs orphan protection when the API runs as a packaged Tauri sidecar
 * (`GLASSBEETLE_SIDECAR=1`).
 *
 * Two triggers detect that the parent desktop shell died unexpectedly:
 * 1. The piped `stdin` reaches EOF (`end`).
 * 2. On Unix, the process is reparented to init (`process.ppid === 1`).
 *
 * Both triggers share one idempotent graceful shutdown path: once the Nest
 * application has been attached via {@link SidecarOrphanGuardHandle.attachApp},
 * they invoke `await app.close()` under a bounded timeout before calling
 * `process.exit(0)`, matching the lifecycle guarantees of `enableShutdownHooks()`.
 * If a trigger fires before the application instance exists (during bootstrap),
 * the process exits immediately.
 */
export function installSidecarOrphanGuard(
  options: SidecarOrphanGuardOptions = {},
): SidecarOrphanGuardHandle {
  const stdin = options.stdin ?? process.stdin;
  const getPpid = options.getPpid ?? (() => process.ppid);
  const exit = options.exit ?? ((code: number) => process.exit(code));
  const pollIntervalMs =
    options.pollIntervalMs ?? SIDECAR_PPID_POLL_INTERVAL_MS;
  const shutdownTimeoutMs =
    options.shutdownTimeoutMs ?? SIDECAR_SHUTDOWN_TIMEOUT_MS;
  const logger = options.logger ?? new Logger('SidecarOrphanGuard');

  let app: ClosableApp | null = null;
  let shuttingDown = false;
  let disarmed = false;

  const onStdinEnd = (): void => {
    void triggerShutdown('stdin EOF');
  };

  const ppidWatchdog = setInterval(() => {
    if (getPpid() === 1) {
      void triggerShutdown('parent process exited (ppid=1)');
    }
  }, pollIntervalMs);
  ppidWatchdog.unref();

  stdin.resume();
  stdin.on('end', onStdinEnd);

  const disarm = (): void => {
    if (disarmed) {
      return;
    }
    disarmed = true;
    clearInterval(ppidWatchdog);
    stdin.off?.('end', onStdinEnd);
  };

  const triggerShutdown = async (reason: string): Promise<void> => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    disarm();

    if (!app) {
      logger.warn(
        `Sidecar orphan guard triggered during bootstrap (${reason}); exiting immediately.`,
      );
      exit(0);
      return;
    }

    logger.log(
      `Sidecar orphan guard triggered (${reason}); closing application cleanly.`,
    );

    let timedOut = false;
    const forceExitTimer = setTimeout(() => {
      timedOut = true;
      logger.warn(
        `Graceful sidecar shutdown exceeded ${shutdownTimeoutMs}ms; forcing exit.`,
      );
      exit(0);
    }, shutdownTimeoutMs);
    forceExitTimer.unref();

    try {
      await app.close();
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      logger.error(`Error while closing sidecar application: ${detail}`);
    } finally {
      clearTimeout(forceExitTimer);
      if (!timedOut) {
        exit(0);
      }
    }
  };

  return {
    attachApp(instance: ClosableApp): void {
      app = instance;
    },
    disarm,
  };
}
