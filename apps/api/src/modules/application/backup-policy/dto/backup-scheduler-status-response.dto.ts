import { ApiProperty } from '@nestjs/swagger';

/**
 * Stable machine-readable codes for the last scheduled backup failure.
 *
 * Clients should branch on `code`, not on `lastRunError`. The human-readable
 * message is path-stripped and may be reworded later.
 */
export const BACKUP_SCHEDULER_ERROR_CODES = [
  'TARGET_DIRECTORY_MISSING',
  'TARGET_PATH_NOT_A_DIRECTORY',
  'TARGET_DIRECTORY_NOT_WRITABLE',
  'INSUFFICIENT_STORAGE',
  'BACKUP_FAILED',
] as const;

export type BackupSchedulerErrorCode =
  (typeof BACKUP_SCHEDULER_ERROR_CODES)[number];

export type BackupSchedulerLastRunStatus = 'success' | 'failure' | null;

/**
 * Public API representation of the in-memory scheduled backup health status.
 *
 * The seven fields from BackupSchedulerStatus are included, plus:
 * - `code`: a stable failure reason, or null when there is no last error.
 * - `nextDueAt`: when the next scheduled backup becomes due, as an absolute
 *   ISO-8601 UTC timestamp, or null when scheduled backups are disabled or
 *   the policy cannot be read.
 *
 * `lastRunError` is never the raw scheduler message. Filesystem paths are
 * stripped so a failed run cannot leak the configured target directory.
 */
export class BackupSchedulerStatusResponseDto {
  @ApiProperty({
    description:
      'Whether a scheduled backup check or run is currently in progress',
    example: false,
  })
  readonly isRunning!: boolean;

  @ApiProperty({
    description: 'Whether the background scheduler has been started',
    example: false,
  })
  readonly isStarted!: boolean;

  @ApiProperty({
    type: String,
    description:
      'Timestamp of the last scheduled backup attempt in ISO-8601 UTC format, or null if none has run',
    example: '2026-09-21T09:30:52.123Z',
    nullable: true,
  })
  readonly lastRunAttemptAt!: string | null;

  @ApiProperty({
    type: String,
    description:
      'Timestamp of the last successful scheduled backup in ISO-8601 UTC format, or null if none has succeeded',
    example: '2026-09-21T09:30:52.123Z',
    nullable: true,
  })
  readonly lastSuccessfulRunAt!: string | null;

  @ApiProperty({
    type: String,
    description:
      'Outcome of the last scheduled backup attempt, or null if none has run',
    enum: ['success', 'failure'],
    example: 'failure',
    nullable: true,
  })
  readonly lastRunStatus!: BackupSchedulerLastRunStatus;

  @ApiProperty({
    type: String,
    description:
      'Path-stripped message for the last scheduled backup failure, or null if the last run succeeded or none has run',
    example: 'Configured backup target directory is not writable',
    nullable: true,
  })
  readonly lastRunError!: string | null;

  @ApiProperty({
    type: String,
    description:
      'Stable machine-readable code for the last scheduled backup failure, or null if there is no last error',
    enum: BACKUP_SCHEDULER_ERROR_CODES,
    example: 'TARGET_DIRECTORY_NOT_WRITABLE',
    nullable: true,
  })
  readonly code!: BackupSchedulerErrorCode | null;

  @ApiProperty({
    type: 'integer',
    description:
      'Number of consecutive scheduled backup failures since the last success (reset to 0 after a successful run)',
    example: 2,
  })
  readonly consecutiveFailures!: number;

  @ApiProperty({
    type: String,
    description:
      'When the next scheduled backup becomes due, as an absolute ISO-8601 UTC timestamp. Null when scheduled backups are disabled or the policy cannot be read. May be in the past when a run is overdue, or equal to the current time when no scheduled backup has ever succeeded and the policy is enabled.',
    example: '2026-09-22T09:30:52.123Z',
    nullable: true,
  })
  readonly nextDueAt!: string | null;
}

/**
 * Path-stripped presentation of the last scheduled backup failure.
 */
export interface LastRunErrorPresentation {
  readonly code: BackupSchedulerErrorCode | null;
  readonly lastRunError: string | null;
}

const KNOWN_ERROR_PATTERNS: ReadonlyArray<{
  readonly test: RegExp;
  readonly code: BackupSchedulerErrorCode;
  readonly message: string;
}> = [
  {
    test: /target directory does not exist/i,
    code: 'TARGET_DIRECTORY_MISSING',
    message: 'Configured backup target directory does not exist',
  },
  {
    test: /target path is not a directory/i,
    code: 'TARGET_PATH_NOT_A_DIRECTORY',
    message: 'Configured backup target path is not a directory',
  },
  {
    test: /(?:target|backup) directory is not writable/i,
    code: 'TARGET_DIRECTORY_NOT_WRITABLE',
    message: 'Backup target directory is not writable',
  },
  {
    test: /insufficient disk space/i,
    code: 'INSUFFICIENT_STORAGE',
    message: 'Insufficient disk space',
  },
];

/**
 * Maps a raw scheduler error string into a stable code and a path-stripped
 * message suitable for an HTTP response.
 */
export function presentLastRunError(
  raw: string | null,
): LastRunErrorPresentation {
  if (raw == null || raw === '') {
    return { code: null, lastRunError: null };
  }

  for (const pattern of KNOWN_ERROR_PATTERNS) {
    if (pattern.test.test(raw)) {
      return { code: pattern.code, lastRunError: pattern.message };
    }
  }

  return { code: 'BACKUP_FAILED', lastRunError: stripFilesystemPaths(raw) };
}

/**
 * Replaces quoted or unquoted filesystem paths in an error message so the
 * configured backup directory is never returned to a client.
 */
export function stripFilesystemPaths(message: string): string {
  let stripped = message.replace(/"(?:[^"\\]|\\.)*"/g, (quoted) => {
    if (/[/\\]/.test(quoted) || /^"[A-Za-z]:/.test(quoted)) {
      return '"[path]"';
    }
    return quoted;
  });

  // Node's fs errors quote the path in single quotes
  // (`ENOENT: no such file or directory, open '/Users/…'`). Only a quote that
  // opens after a delimiter counts, so an apostrophe in a word does not.
  stripped = stripped.replace(
    /(^|[\s:(=[,])'([^'\n]*)'/g,
    (quoted, lead: string, inner: string) =>
      /[/\\]/.test(inner) || /^[A-Za-z]:/.test(inner)
        ? `${lead}'[path]'`
        : quoted,
  );

  // Unquoted paths after a space, `:`, `(`, `=`, `[` or `,`. A closing `)` or
  // `]` ends the path, so `(/path)` keeps its parenthesis.
  stripped = stripped.replace(
    /(^|[\s:(=[,])(?:\/[^\s:"'()[\]]+)+/g,
    '$1[path]',
  );
  stripped = stripped.replace(
    /(^|[\s:(=[,])[A-Za-z]:\\[^\s"'()[\]]+/g,
    '$1[path]',
  );
  // UNC paths (`\\server\share\…`): a network share is the backup target a
  // Windows user is most likely to choose.
  stripped = stripped.replace(
    /(^|[\s:(=[,])\\\\[^\s"'()[\]\\]+\\[^\s"'()[\]]+/g,
    '$1[path]',
  );
  return stripped;
}
