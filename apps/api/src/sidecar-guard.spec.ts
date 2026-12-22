import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { installSidecarOrphanGuard, type StdinLike } from './sidecar-guard.js';

class FakeStdin extends EventEmitter implements StdinLike {
  resumed = false;

  resume(): void {
    this.resumed = true;
  }
}

function silentLogger() {
  return {
    log: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  };
}

describe('installSidecarOrphanGuard', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('closes the attached Nest app before exiting on stdin EOF', async () => {
    const stdin = new FakeStdin();
    const order: string[] = [];
    const close = vi.fn(async () => {
      order.push('close');
    });
    const exit = vi.fn(() => {
      order.push('exit');
    });

    const guard = installSidecarOrphanGuard({
      stdin,
      getPpid: () => 4242,
      exit,
      pollIntervalMs: 60_000,
      shutdownTimeoutMs: 2_500,
      logger: silentLogger(),
    });
    guard.attachApp({ close });

    expect(stdin.resumed).toBe(true);

    stdin.emit('end');
    await vi.waitFor(() => {
      expect(exit).toHaveBeenCalledWith(0);
    });

    expect(close).toHaveBeenCalledTimes(1);
    expect(order).toEqual(['close', 'exit']);
  });

  it('closes the attached Nest app before exiting when reparented to PID 1', async () => {
    vi.useFakeTimers();
    const stdin = new FakeStdin();
    let ppid = 4242;
    const close = vi.fn(async () => {});
    const exit = vi.fn();

    const guard = installSidecarOrphanGuard({
      stdin,
      getPpid: () => ppid,
      exit,
      pollIntervalMs: 1_000,
      shutdownTimeoutMs: 2_500,
      logger: silentLogger(),
    });
    guard.attachApp({ close });

    await vi.advanceTimersByTimeAsync(1_000);
    expect(close).not.toHaveBeenCalled();

    ppid = 1;
    await vi.advanceTimersByTimeAsync(1_000);

    expect(close).toHaveBeenCalledTimes(1);
    expect(exit).toHaveBeenCalledTimes(1);
    expect(exit).toHaveBeenCalledWith(0);
  });

  it('runs shutdown only once if both stdin EOF and ppid=1 fire', async () => {
    vi.useFakeTimers();
    const stdin = new FakeStdin();
    let resolveClose!: () => void;
    const close = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveClose = resolve;
        }),
    );
    const exit = vi.fn();

    const guard = installSidecarOrphanGuard({
      stdin,
      getPpid: () => 1,
      exit,
      pollIntervalMs: 500,
      shutdownTimeoutMs: 2_500,
      logger: silentLogger(),
    });
    guard.attachApp({ close });

    stdin.emit('end');
    await vi.advanceTimersByTimeAsync(1_000);

    expect(close).toHaveBeenCalledTimes(1);
    expect(exit).not.toHaveBeenCalled();

    resolveClose();
    await Promise.resolve();
    await Promise.resolve();

    expect(exit).toHaveBeenCalledTimes(1);
    expect(exit).toHaveBeenCalledWith(0);
  });

  it('exits immediately if stdin EOF arrives before the Nest app is attached', () => {
    const stdin = new FakeStdin();
    const exit = vi.fn();

    installSidecarOrphanGuard({
      stdin,
      getPpid: () => 4242,
      exit,
      pollIntervalMs: 60_000,
      logger: silentLogger(),
    });

    stdin.emit('end');

    expect(exit).toHaveBeenCalledTimes(1);
    expect(exit).toHaveBeenCalledWith(0);
  });

  it('forces exit after shutdownTimeoutMs if app.close() hangs', async () => {
    vi.useFakeTimers();
    const stdin = new FakeStdin();
    const close = vi.fn(() => new Promise<void>(() => {}));
    const exit = vi.fn();
    const logger = silentLogger();

    const guard = installSidecarOrphanGuard({
      stdin,
      getPpid: () => 4242,
      exit,
      pollIntervalMs: 60_000,
      shutdownTimeoutMs: 2_500,
      logger,
    });
    guard.attachApp({ close });

    stdin.emit('end');
    expect(close).toHaveBeenCalledTimes(1);
    expect(exit).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(2_500);

    expect(exit).toHaveBeenCalledTimes(1);
    expect(exit).toHaveBeenCalledWith(0);
    expect(logger.warn).toHaveBeenCalled();
  });

  it('still exits with code 0 when app.close() rejects', async () => {
    const stdin = new FakeStdin();
    const close = vi.fn(async () => {
      throw new Error('shutdown failure');
    });
    const exit = vi.fn();
    const logger = silentLogger();

    const guard = installSidecarOrphanGuard({
      stdin,
      getPpid: () => 4242,
      exit,
      pollIntervalMs: 60_000,
      logger,
    });
    guard.attachApp({ close });

    stdin.emit('end');
    await vi.waitFor(() => {
      expect(exit).toHaveBeenCalledWith(0);
    });

    expect(logger.error).toHaveBeenCalled();
  });

  it('stops watching when disarmed', async () => {
    vi.useFakeTimers();
    const stdin = new FakeStdin();
    const close = vi.fn(async () => {});
    const exit = vi.fn();

    const guard = installSidecarOrphanGuard({
      stdin,
      getPpid: () => 1,
      exit,
      pollIntervalMs: 500,
      logger: silentLogger(),
    });
    guard.attachApp({ close });
    guard.disarm();

    stdin.emit('end');
    await vi.advanceTimersByTimeAsync(2_000);

    expect(close).not.toHaveBeenCalled();
    expect(exit).not.toHaveBeenCalled();
  });
});
