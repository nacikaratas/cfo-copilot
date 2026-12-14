import { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { AppModule } from './app.module';
import { AllExceptionsFilter } from './interface/http/exception.filter';
import { Runtime } from './runtime';

export async function createApp(
  runtime: Runtime,
  options: { logger?: false } = {},
): Promise<INestApplication> {
  const app = await NestFactory.create(AppModule.register(runtime), {
    logger: options.logger ?? ['log', 'warn', 'error'],
  });
  app.enableCors({ origin: runtime.config.CORS_ORIGINS.split(',').map((o) => o.trim()) });
  app.useGlobalFilters(new AllExceptionsFilter());
  const document = SwaggerModule.createDocument(
    app,
    new DocumentBuilder()
      .setTitle('cfo-copilot')
      .setDescription(
        'MCP server and AI CFO copilot over the Ledgerline services (ledger-core, stockwise, reconcile-ai, fraudshield, procurepilot). ' +
          'POST /v1/chat asks the copilot; POST /mcp is the MCP Streamable HTTP endpoint for any MCP client.',
      )
      .setVersion('1.0.0')
      .build(),
  );
  SwaggerModule.setup('docs', app, document);
  return app;
}
