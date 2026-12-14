import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  Post,
  Query,
  Req,
  Res,
  All,
} from '@nestjs/common';
import { ApiBody, ApiOperation, ApiTags } from '@nestjs/swagger';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { Request, Response } from 'express';
import { z } from 'zod';
import { NotFoundError, ValidationError } from '../../domain/errors';
import { SERVICES } from '../../domain/snapshots';
import { createMcpServer } from '../../infrastructure/mcp/server';
import { Runtime } from '../../runtime';

export const RUNTIME = Symbol('Runtime');

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) {
    throw new ValidationError(
      result.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '),
    );
  }
  return result.data;
}

const chatSchema = z.object({
  message: z.string().trim().min(1).max(2000),
  conversationId: z.string().uuid().optional(),
});

@ApiTags('ops')
@Controller()
export class HealthController {
  @Get('health')
  health() {
    return { status: 'ok' };
  }
}

@ApiTags('copilot')
@Controller('v1')
export class CopilotController {
  constructor(@Inject(RUNTIME) private readonly rt: Runtime) {}

  @Post('chat')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Ask the CFO copilot. It calls MCP tools, then answers; every number is grounding-checked.',
  })
  @ApiBody({
    schema: {
      example: {
        message:
          'What is our cash position, are there risky transactions, which stock is critical?',
      },
    },
  })
  chat(@Body() body: unknown) {
    const { message, conversationId } = parse(chatSchema, body);
    return this.rt.copilot.ask(message, conversationId);
  }

  @Get('conversations')
  conversations() {
    return this.rt.conversations.list(50);
  }

  @Get('conversations/:id')
  async conversation(@Param('id') id: string) {
    if (!(await this.rt.conversations.exists(id)))
      throw new NotFoundError(`conversation ${id} not found`);
    return { id, messages: await this.rt.conversations.history(id) };
  }
}

@ApiTags('tools')
@Controller('v1/tools')
export class ToolsController {
  constructor(@Inject(RUNTIME) private readonly rt: Runtime) {}

  @Get()
  @ApiOperation({ summary: 'The MCP tool list (tools/list), as the copilot sees it' })
  list() {
    return this.rt.gateway.listTools();
  }

  @Post(':name')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Call one tool directly (same executor, cache and audit trail as MCP clients)',
  })
  @ApiBody({ schema: { example: {} } })
  call(@Param('name') name: string, @Body() body: unknown) {
    return this.rt.executor.execute(name, body ?? {}, { caller: 'api', conversationId: null });
  }
}

@ApiTags('ops')
@Controller('v1')
export class OpsController {
  constructor(@Inject(RUNTIME) private readonly rt: Runtime) {}

  @Get('connectors')
  @ApiOperation({ summary: 'Connector mode (live / replay) and health of the five services' })
  async connectors() {
    const services = await Promise.all(
      SERVICES.map(async (s) => ({ service: s, ...(await this.rt.connectors.health(s)) })),
    );
    return {
      mode: this.rt.connectors.mode,
      snapshotCapturedAt: this.rt.snapshotCapturedAt,
      llm: this.rt.llm.name,
      services,
    };
  }

  @Get('audit/slo')
  @ApiOperation({
    summary: 'Per-tool calls, error rate, cache hit rate, p50 / p95 latency (index-only scan)',
  })
  slo(@Query('hours') hours?: string) {
    return this.rt.audit.slo(
      parse(
        z.coerce
          .number()
          .int()
          .min(1)
          .max(24 * 90),
        hours ?? '24',
      ),
    );
  }

  @Get('audit/failures')
  failures() {
    return this.rt.audit.recentFailures(20);
  }
}

/**
 * MCP over Streamable HTTP (stateless): any MCP client - Claude Desktop through a bridge, an IDE, another agent -
 * can list and call the same tools. Each request gets its own server + transport pair; nothing is shared but the
 * executor (cache, audit).
 */
@ApiTags('mcp')
@Controller('mcp')
export class McpController {
  constructor(@Inject(RUNTIME) private readonly rt: Runtime) {}

  @Post()
  @ApiOperation({
    summary: 'MCP Streamable HTTP endpoint (JSON-RPC: initialize, tools/list, tools/call, ...)',
  })
  async handle(@Req() req: Request, @Res() res: Response): Promise<void> {
    const server = createMcpServer(this.rt.executor, this.rt.connectors, 'mcp-http');
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    res.on('close', () => {
      void transport.close();
      void server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  }

  @All()
  notAllowed(@Res() res: Response): void {
    res
      .status(405)
      .json({
        jsonrpc: '2.0',
        error: { code: -32000, message: 'Method not allowed (stateless server: POST only)' },
        id: null,
      });
  }
}
