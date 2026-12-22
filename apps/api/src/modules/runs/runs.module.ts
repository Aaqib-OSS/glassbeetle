import { Module } from '@nestjs/common';
import { InferenceModule } from '../inference/inference.module.js';
import { InferenceRunExecutor } from './inference-run.executor.js';
import { RUN_EXECUTOR } from './run-executor.interface.js';
import { RunPersistenceModule } from './run-persistence.module.js';
import { RunsController } from './runs.controller.js';
import { RunsService } from './runs.service.js';

/**
 * Owns persisted background execution runs (`/runs`).
 *
 * Imports {@link RunPersistenceModule} for shared run status-machine
 * persistence and {@link InferenceModule} so the default
 * {@link InferenceRunExecutor} delegates agent and team completions to
 * `InferenceService` without duplicating execution-chain resolution. Exports
 * {@link RunsService} and the {@link RUN_EXECUTOR} token so future
 * orchestration increments (swarms, workflows, run steps) can build on the
 * same persisted run lifecycle.
 */
@Module({
  imports: [RunPersistenceModule, InferenceModule],
  controllers: [RunsController],
  providers: [
    InferenceRunExecutor,
    {
      provide: RUN_EXECUTOR,
      useExisting: InferenceRunExecutor,
    },
    RunsService,
  ],
  exports: [RunsService, RUN_EXECUTOR],
})
export class RunsModule {}
