import { Module } from '@nestjs/common';
import { ModelAdaptersModule } from '../../model-adapters/model-adapters.module.js';
import { ProvidersModule } from '../providers/providers.module.js';
import { AnalyticsModule } from '../analytics/analytics.module.js';
import { RunPersistenceModule } from '../runs/run-persistence.module.js';
import { ContextConstructionService } from './context-construction.service.js';
import { InferenceService } from './inference.service.js';
import { MemoryInjectionService } from './memory-injection.service.js';

/**
 * Owns model invocation, orchestration, and context construction for chat completions.
 *
 * Imports {@link ModelAdaptersModule} for adapter factory resolution,
 * {@link ProvidersModule} for credentials decryption, {@link AnalyticsModule}
 * for recording usage analytics, and {@link RunPersistenceModule} for recording
 * persisted runs across completions and compactions. Exports
 * {@link InferenceService}, {@link ContextConstructionService}, and
 * {@link MemoryInjectionService} for use by chats, runs, and inspection endpoints.
 */
@Module({
  imports: [
    ModelAdaptersModule,
    ProvidersModule,
    AnalyticsModule,
    RunPersistenceModule,
  ],
  providers: [
    InferenceService,
    ContextConstructionService,
    MemoryInjectionService,
  ],
  exports: [
    InferenceService,
    ContextConstructionService,
    MemoryInjectionService,
  ],
})
export class InferenceModule {}
