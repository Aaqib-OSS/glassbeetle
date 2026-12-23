import { Module } from '@nestjs/common';
import { InferenceModule } from '../inference/inference.module.js';
import { EventsController } from './events.controller.js';
import { InferenceRunExecutor } from './inference-run.executor.js';
import { RUN_EXECUTOR } from './run-executor.interface.js';
import { RunInspectionService } from './run-inspection.service.js';
import { RunPersistenceModule } from './run-persistence.module.js';
import { RunsController } from './runs.controller.js';
import { RunsService } from './runs.service.js';

/**
 * Owns persisted background execution runs (`/runs`) and the replayable run
 * event log (`/runs/:runId/events` and `/events`).
 *
 * ## Retention Policy (`run_events`)
 * Run events are append-only and pruned automatically with their owning run via
 * `ON DELETE CASCADE` when `DELETE /runs/:runId` removes a finished run. To
 * bound disk growth even under runaway future workflows, each run is capped at
 * `MAX_EVENTS_PER_RUN` (10,000) persisted rows; events beyond the cap are
 * dropped with a warning without failing the run. Token deltas remain ephemeral
 * on the completion SSE stream and are never stored in `run_events`.
 *
 * Imports {@link RunPersistenceModule} for shared run status-machine
 * persistence and event fan-out, and {@link InferenceModule} so the default
 * {@link InferenceRunExecutor} delegates agent and team completions to
 * `InferenceService` without duplicating execution-chain resolution. Exports
 * {@link RunsService} and the {@link RUN_EXECUTOR} token so future
 * orchestration increments (swarms, workflows, run steps) can build on the
 * same persisted run lifecycle.
 */
@Module({
  imports: [RunPersistenceModule, InferenceModule],
  controllers: [RunsController, EventsController],
  providers: [
    InferenceRunExecutor,
    {
      provide: RUN_EXECUTOR,
      useExisting: InferenceRunExecutor,
    },
    RunInspectionService,
    RunsService,
  ],
  exports: [RunsService, RunInspectionService, RUN_EXECUTOR],
})
export class RunsModule {}
