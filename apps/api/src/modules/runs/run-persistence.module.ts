import { Module } from '@nestjs/common';
import { RunEventsService } from './run-events.service.js';
import { RunLifecycleService } from './run-lifecycle.service.js';
import { RunStepsService } from './run-steps.service.js';

/**
 * Lightweight persistence module exporting {@link RunLifecycleService},
 * {@link RunEventsService}, and {@link RunStepsService}.
 *
 * Separated from `RunsModule` so `InferenceModule` can open and close
 * persisted run rows, append run events, and record execution steps without
 * creating a circular import with `RunsModule` (which imports `InferenceModule`).
 */
@Module({
  providers: [RunEventsService, RunLifecycleService, RunStepsService],
  exports: [RunEventsService, RunLifecycleService, RunStepsService],
})
export class RunPersistenceModule {}
