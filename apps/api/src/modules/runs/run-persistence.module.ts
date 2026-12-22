import { Module } from '@nestjs/common';
import { RunLifecycleService } from './run-lifecycle.service.js';

/**
 * Lightweight persistence module exporting {@link RunLifecycleService}.
 *
 * Separated from `RunsModule` so `InferenceModule` can open and close
 * persisted run rows for chat completions and compactions without creating a
 * circular import with `RunsModule` (which imports `InferenceModule`).
 */
@Module({
  providers: [RunLifecycleService],
  exports: [RunLifecycleService],
})
export class RunPersistenceModule {}
