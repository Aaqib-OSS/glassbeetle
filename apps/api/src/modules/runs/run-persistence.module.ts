import { Module } from '@nestjs/common';
import { RunEventsService } from './run-events.service.js';
import { RunLifecycleService } from './run-lifecycle.service.js';

/**
 * Lightweight persistence module exporting {@link RunLifecycleService} and
 * {@link RunEventsService}.
 *
 * Separated from `RunsModule` so `InferenceModule` can open and close
 * persisted run rows and append run events without creating a circular import
 * with `RunsModule` (which imports `InferenceModule`).
 */
@Module({
  providers: [RunEventsService, RunLifecycleService],
  exports: [RunEventsService, RunLifecycleService],
})
export class RunPersistenceModule {}
