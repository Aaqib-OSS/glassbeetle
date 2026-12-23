import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { AppController } from './app.controller.js';
import { AppService } from './app.service.js';
import { AppConfigModule } from './config/config.module.js';
import { DatabaseModule } from './database/database.module.js';
import { CryptoModule } from './crypto/crypto.module.js';
import { FileStorageModule } from './file-storage/file-storage.module.js';
import { ModelAdaptersModule } from './model-adapters/model-adapters.module.js';
import { CommonModule } from './common/common.module.js';
import { RequestLoggingMiddleware } from './common/logging/request-logging.middleware.js';
import { HealthModule } from './modules/health/health.module.js';
import { UserModule } from './modules/user/user.module.js';
import { BudgetModule } from './modules/budget/budget.module.js';
import { AgentsModule } from './modules/agents/agents.module.js';
import { MemoryModule } from './modules/memory/memory.module.js';
import { TeamsModule } from './modules/teams/teams.module.js';
import { ProjectsModule } from './modules/projects/projects.module.js';
import { ChatsModule } from './modules/chats/chats.module.js';
import { InferenceModule } from './modules/inference/inference.module.js';
import { RunsModule } from './modules/runs/runs.module.js';
import { TasksModule } from './modules/tasks/tasks.module.js';
import { ArtifactsModule } from './modules/artifacts/artifacts.module.js';
import { ProvidersModule } from './modules/providers/providers.module.js';
import { SystemPromptsModule } from './modules/system-prompts/system-prompts.module.js';
import { AnalyticsModule } from './modules/analytics/analytics.module.js';
import { ApplicationModule } from './modules/application/application.module.js';

/**
 * Root module: composes the infrastructure modules and every feature module.
 *
 * Import order mirrors the dependency direction — configuration, persistence,
 * crypto, file storage and model adapters first, then the feature modules that
 * build on them. Implements `NestModule` only to bind the request logging
 * middleware, which has to apply to every route rather than to one controller.
 */
@Module({
  imports: [
    AppConfigModule,
    DatabaseModule,
    CryptoModule,
    FileStorageModule,
    ModelAdaptersModule,
    CommonModule,
    HealthModule,
    UserModule,
    BudgetModule,
    AgentsModule,
    MemoryModule,
    TeamsModule,
    ProjectsModule,
    ChatsModule,
    InferenceModule,
    RunsModule,
    TasksModule,
    ArtifactsModule,
    ProvidersModule,
    SystemPromptsModule,
    AnalyticsModule,
    ApplicationModule,
  ],
  controllers: [AppController],
  providers: [AppService, RequestLoggingMiddleware],
})
export class AppModule implements NestModule {
  /**
   * Applies `RequestLoggingMiddleware` to all routes.
   *
   * Registered globally rather than per module so that every request — including
   * ones that match no controller — gets a request id and an access log line.
   */
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(RequestLoggingMiddleware).forRoutes('*');
  }
}
