import { DynamicModule, Module } from '@nestjs/common';
import {
  CopilotController,
  HealthController,
  McpController,
  OpsController,
  RUNTIME,
  ToolsController,
} from './interface/http/controllers';
import { Runtime } from './runtime';

@Module({})
export class AppModule {
  static register(runtime: Runtime): DynamicModule {
    return {
      module: AppModule,
      controllers: [
        HealthController,
        CopilotController,
        ToolsController,
        OpsController,
        McpController,
      ],
      providers: [{ provide: RUNTIME, useValue: runtime }],
    };
  }
}
