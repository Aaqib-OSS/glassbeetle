import { Test, type TestingModule } from '@nestjs/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BackupSchedulerService } from '../backups/backup-scheduler.service.js';
import { BackupPolicyController } from './backup-policy.controller.js';
import { BackupPolicyService } from './backup-policy.service.js';
import type { BackupPolicyResponseDto } from './dto/backup-policy-response.dto.js';

const MOCK_POLICY: BackupPolicyResponseDto = {
  enabled: true,
  frequency: 'daily',
  retentionCount: 7,
  targetDirectory: '/var/backups',
  updatedAt: '2026-09-21T09:30:52.123Z',
};

const TARGET_DIRECTORY = '/var/backups/glassbeetle';

describe('BackupPolicyController', () => {
  let controller: BackupPolicyController;
  let service: BackupPolicyService;
  let schedulerService: BackupSchedulerService;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      controllers: [BackupPolicyController],
      providers: [
        {
          provide: BackupPolicyService,
          useValue: {
            getPolicy: vi.fn().mockResolvedValue(MOCK_POLICY),
            updatePolicy: vi.fn().mockResolvedValue(MOCK_POLICY),
          },
        },
        {
          provide: BackupSchedulerService,
          useValue: {
            getStatus: vi.fn().mockReturnValue({
              isRunning: false,
              isStarted: false,
              lastRunAttemptAt: null,
              lastSuccessfulRunAt: null,
              lastRunStatus: null,
              lastRunError: null,
              consecutiveFailures: 0,
            }),
            getNextDueAt: vi.fn().mockReturnValue(null),
          },
        },
      ],
    }).compile();

    controller = module.get<BackupPolicyController>(BackupPolicyController);
    service = module.get<BackupPolicyService>(BackupPolicyService);
    schedulerService = module.get<BackupSchedulerService>(
      BackupSchedulerService,
    );
  });

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });

  it('delegates getPolicy to service.getPolicy', async () => {
    const result = await controller.getPolicy();
    expect(result).toBe(MOCK_POLICY);
    expect(service.getPolicy).toHaveBeenCalledOnce();
  });

  it('delegates updatePolicy to service.updatePolicy', async () => {
    const payload = {
      enabled: true,
      frequency: 'daily' as const,
      retentionCount: 7,
      targetDirectory: '/var/backups',
    };
    const result = await controller.updatePolicy(payload);
    expect(result).toBe(MOCK_POLICY);
    expect(service.updatePolicy).toHaveBeenCalledWith(payload);
  });

  it('returns idle scheduler status with a null error code and nextDueAt', () => {
    const result = controller.getSchedulerStatus();

    expect(result).toEqual({
      isRunning: false,
      isStarted: false,
      lastRunAttemptAt: null,
      lastSuccessfulRunAt: null,
      lastRunStatus: null,
      lastRunError: null,
      code: null,
      consecutiveFailures: 0,
      nextDueAt: null,
    });
    expect(schedulerService.getStatus).toHaveBeenCalledOnce();
    expect(schedulerService.getNextDueAt).toHaveBeenCalledOnce();
  });

  it('redacts filesystem paths after a failing run and reports consecutiveFailures', () => {
    vi.mocked(schedulerService.getStatus).mockReturnValue({
      isRunning: false,
      isStarted: true,
      lastRunAttemptAt: '2026-09-21T09:30:52.123Z',
      lastSuccessfulRunAt: null,
      lastRunStatus: 'failure',
      lastRunError: `Configured backup target directory is not writable: "${TARGET_DIRECTORY}"`,
      consecutiveFailures: 3,
    });
    vi.mocked(schedulerService.getNextDueAt).mockReturnValue(
      '2026-09-21T09:30:52.123Z',
    );

    const result = controller.getSchedulerStatus();

    expect(result).toEqual({
      isRunning: false,
      isStarted: true,
      lastRunAttemptAt: '2026-09-21T09:30:52.123Z',
      lastSuccessfulRunAt: null,
      lastRunStatus: 'failure',
      lastRunError: 'Backup target directory is not writable',
      code: 'TARGET_DIRECTORY_NOT_WRITABLE',
      consecutiveFailures: 3,
      nextDueAt: '2026-09-21T09:30:52.123Z',
    });
    expect(JSON.stringify(result)).not.toContain(TARGET_DIRECTORY);
  });
});
