import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Put,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBody,
  ApiInternalServerErrorResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { ApiErrorResponseDto } from '../../../common/http/api-error.js';
import { BackupSchedulerService } from '../backups/backup-scheduler.service.js';
import { BackupPolicyService } from './backup-policy.service.js';
import {
  BackupPolicyResponseDto,
  BackupSchedulerStatusResponseDto,
  presentLastRunError,
  UpdateBackupPolicyDto,
} from './dto/index.js';

/**
 * Controller exposing `/application/backup-policy`.
 *
 * Controls automated backup settings: whether backups run automatically,
 * how frequently they run, how many archives are retained, and where archives
 * are stored on disk.
 *
 * The policy is a singleton settings object backed by a database row with
 * `CHECK (id = 1)`. The path has no identifier parameter.
 */
@ApiTags('application')
@Controller('application/backup-policy')
export class BackupPolicyController {
  constructor(
    private readonly backupPolicyService: BackupPolicyService,
    private readonly backupSchedulerService: BackupSchedulerService,
  ) {}

  /**
   * `GET /application/backup-policy` — retrieve current backup policy.
   */
  @Get()
  @ApiOperation({
    summary: 'Retrieve the backup policy',
    description: `Returns the singleton automated backup policy settings:
- \`enabled\`: whether scheduled backups are active.
- \`frequency\`: cadence of backups ('hourly', 'daily', 'weekly').
- \`retentionCount\`: number of archives kept before pruning.
- \`targetDirectory\`: absolute directory path on disk, or null for default location.
- \`updatedAt\`: timestamp of last update.

The internal row \`id\` is never exposed.`,
  })
  @ApiOkResponse({
    description: 'The current backup policy',
    type: BackupPolicyResponseDto,
  })
  @ApiInternalServerErrorResponse({
    description: 'Backup policy row is missing from the database',
    type: ApiErrorResponseDto,
  })
  async getPolicy(): Promise<BackupPolicyResponseDto> {
    return this.backupPolicyService.getPolicy();
  }

  /**
   * `GET /application/backup-policy/status`: retrieve scheduled backup health.
   */
  @Get('status')
  @ApiOperation({
    summary: 'Retrieve scheduled backup status',
    description: `Returns the in-memory health of the backup scheduler without changing policy or triggering a run.

- \`isRunning\`: whether a scheduled backup check or run is currently in progress.
- \`isStarted\`: whether the background scheduler has been started.
- \`lastRunAttemptAt\` / \`lastSuccessfulRunAt\`: ISO-8601 UTC timestamps, or null.
- \`lastRunStatus\`: 'success', 'failure', or null if no run has occurred.
- \`lastRunError\`: path-stripped message for the last failure, or null.
- \`code\`: stable machine-readable failure reason, or null when there is no last error.
- \`consecutiveFailures\`: failures since the last success (0 after a successful run).
- \`nextDueAt\`: absolute ISO-8601 UTC time when the next scheduled backup is due, or null when scheduled backups are disabled. May be in the past when a run is overdue.

This endpoint does not add fields to \`GET /application/backup-policy\`. Status is not persisted across restarts. Filesystem paths are never returned in \`lastRunError\`.`,
  })
  @ApiOkResponse({
    description: 'The current backup scheduler status',
    type: BackupSchedulerStatusResponseDto,
  })
  getSchedulerStatus(): BackupSchedulerStatusResponseDto {
    const status = this.backupSchedulerService.getStatus();
    const presented = presentLastRunError(status.lastRunError);
    return {
      isRunning: status.isRunning,
      isStarted: status.isStarted,
      lastRunAttemptAt: status.lastRunAttemptAt,
      lastSuccessfulRunAt: status.lastSuccessfulRunAt,
      lastRunStatus: status.lastRunStatus,
      lastRunError: presented.lastRunError,
      code: presented.code,
      consecutiveFailures: status.consecutiveFailures,
      nextDueAt: this.backupSchedulerService.getNextDueAt(),
    };
  }

  /**
   * `PUT /application/backup-policy` — update the backup policy.
   */
  @Put()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Update the backup policy',
    description: `Replaces the singleton backup policy configuration (PUT).

Full replacement semantics:
Every field (\`enabled\`, \`frequency\`, \`retentionCount\`, \`targetDirectory\`) must be supplied.

Directory validation:
If \`targetDirectory\` is provided, it must be an absolute path to an existing, writable directory.
Relative paths, non-existent directories, regular files, unwritable locations, or paths with null bytes
are rejected with \`400 Bad Request\`. Setting \`targetDirectory: null\` explicitly configures the application
to use its default backup directory under the data directory (\`<dataDir>/backups\`).

Retention count:
Lowering \`retentionCount\` does not retroactively delete existing archives during this call; pruning to
the new limit is enforced during the next scheduled backup run.`,
  })
  @ApiBody({
    type: UpdateBackupPolicyDto,
    description: 'Full replacement backup policy payload',
  })
  @ApiOkResponse({
    description: 'The updated backup policy',
    type: BackupPolicyResponseDto,
  })
  @ApiBadRequestResponse({
    description:
      'Validation failure: invalid frequency, non-positive retentionCount, unusable targetDirectory, or malformed payload',
    type: ApiErrorResponseDto,
  })
  @ApiInternalServerErrorResponse({
    description: 'Backup policy row is missing from the database',
    type: ApiErrorResponseDto,
  })
  async updatePolicy(
    @Body() dto: UpdateBackupPolicyDto,
  ): Promise<BackupPolicyResponseDto> {
    return this.backupPolicyService.updatePolicy(dto);
  }
}
