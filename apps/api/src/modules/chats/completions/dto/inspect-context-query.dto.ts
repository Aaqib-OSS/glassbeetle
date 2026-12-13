import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsUUID } from 'class-validator';

/**
 * Query parameters for `GET /api/v1/chats/:chatId/context` and its
 * `completions/context` alias.
 *
 * A team chat sends every member its own context, so the caller can say whose
 * to assemble. The response names the agent whether or not it was asked for.
 */
export class InspectContextQueryDto {
  @ApiPropertyOptional({
    description:
      'The agent to assemble the context for. In a team chat, any member of the ' +
      "chat's team; omitted, the first member by position. In a single-agent chat, " +
      "only the chat's own agent is accepted. Any other agent is refused with " +
      '422 AGENT_NOT_IN_CHAT.',
    example: '018f3a9e-0000-7000-8000-000000000003',
  })
  @IsOptional()
  @IsUUID('7', { message: 'agentId must be a UUIDv7' })
  agentId?: string;
}
