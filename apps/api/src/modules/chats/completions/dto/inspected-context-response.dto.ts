import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import type {
  AdapterMessage,
  MessageRole,
} from '../../../../model-adapters/types/messages.js';
import type {
  ContextAgent,
  ContextExcludedMessage,
  ContextMessageDetail,
  ContextTokenEstimate,
  ExclusionReason,
  InspectedContext,
  MessageStatus,
  SystemPromptBreakdown,
} from '../../../inference/context-construction.types.js';

const MESSAGE_ROLES: readonly MessageRole[] = [
  'user',
  'assistant',
  'system',
  'tool',
];

const MESSAGE_STATUSES: readonly MessageStatus[] = [
  'pending',
  'streaming',
  'complete',
  'error',
];

const EXCLUSION_REASONS: readonly ExclusionReason[] = [
  'status_not_complete',
  'empty_content',
  'compacted_history',
  'truncated_for_window',
  'max_sequence_boundary',
];

/**
 * The agent for which the inspected conversation context was assembled.
 */
export class ContextAgentDto implements ContextAgent {
  @ApiProperty({
    example: '01951234-5678-7abc-8def-0123456789ab',
    description: 'Unique agent identifier (UUIDv7)',
  })
  readonly id!: string;

  @ApiProperty({
    example: 'Research Assistant',
    description: 'Display name of the agent',
  })
  readonly name!: string;
}

/**
 * Normalised message payload sent to the upstream model adapter.
 */
export class AdapterMessageDto implements AdapterMessage {
  @ApiProperty({
    enum: MESSAGE_ROLES,
    example: 'user',
    description: 'Participant role in the conversation',
  })
  readonly role!: MessageRole;

  @ApiProperty({
    example: 'Summarise our architectural decisions so far.',
    description: 'Text content of the message',
  })
  readonly content!: string;

  @ApiPropertyOptional({
    example: 'Research Assistant',
    description: 'Optional participant name or agent identifier',
  })
  readonly name?: string;

  @ApiPropertyOptional({
    example: 'call_01951234',
    description: 'Optional tool call identifier when role is tool',
  })
  readonly toolCallId?: string;
}

/**
 * Layer-by-layer breakdown of the assembled system prompt.
 */
export class SystemPromptBreakdownDto implements SystemPromptBreakdown {
  @ApiProperty({
    type: String,
    nullable: true,
    example: 'You are a concise, accurate engineering assistant.',
    description:
      'Reusable system prompt template from system_prompts, or null if none is assigned',
  })
  readonly promptTemplate!: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    example: 'Direct, analytical, and skeptical of unverified claims.',
    description: 'Agent personality layer, or null if unset',
  })
  readonly personality!: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    example: 'Cite file paths whenever referencing repository code.',
    description: 'Agent-specific instructions layer, or null if unset',
  })
  readonly instructions!: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    example: null,
    description:
      'Rendered user profile layer when includeInPrompts is enabled, or null otherwise',
  })
  readonly userProfile!: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    example: null,
    description: 'Injected memory context layer, or null if no memories apply',
  })
  readonly memorySeam!: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    example: null,
    description:
      'Compacted conversation summary from chats.context_summary, or null if not compacted',
  })
  readonly contextSummary!: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    example:
      'You are a concise, accurate engineering assistant.\n\nDirect, analytical, and skeptical of unverified claims.',
    description:
      'Final combined system prompt sent to the adapter, or null if all layers are empty',
  })
  readonly combined!: string | null;
}

/**
 * Inspectable representation of an included conversation message.
 */
export class ContextMessageDetailDto implements ContextMessageDetail {
  @ApiPropertyOptional({
    example: '01951234-5678-7abc-8def-0123456789cd',
    description: 'Message identifier (UUIDv7) when persisted',
  })
  readonly id?: string;

  @ApiProperty({
    example: 1,
    description: 'Monotonic sequence number of the message within the chat',
  })
  readonly sequence!: number;

  @ApiProperty({
    enum: MESSAGE_ROLES,
    example: 'user',
    description: 'Participant role of the message',
  })
  readonly role!: MessageRole;

  @ApiProperty({
    example: 'Summarise our architectural decisions so far.',
    description: 'Text content included in the assembled prompt',
  })
  readonly content!: string;

  @ApiProperty({
    type: String,
    nullable: true,
    example: null,
    description:
      'Identifier of the authoring agent (UUIDv7), or null for user messages',
  })
  readonly agentId!: string | null;

  @ApiProperty({
    example: 12,
    description: 'Estimated token count for this message',
  })
  readonly estimatedTokens!: number;

  @ApiProperty({
    enum: MESSAGE_STATUSES,
    example: 'complete',
    description: 'Lifecycle status of the message',
  })
  readonly status!: MessageStatus;
}

/**
 * Inspectable representation of a message omitted from the assembled prompt.
 */
export class ContextExcludedMessageDto implements ContextExcludedMessage {
  @ApiPropertyOptional({
    example: '01951234-5678-7abc-8def-0123456789ef',
    description: 'Message identifier (UUIDv7) when persisted',
  })
  readonly id?: string;

  @ApiProperty({
    example: 2,
    description: 'Sequence number of the excluded message within the chat',
  })
  readonly sequence!: number;

  @ApiProperty({
    example: 'assistant',
    description: 'Role of the excluded message',
  })
  readonly role!: string;

  @ApiProperty({
    example: 'error',
    description: 'Lifecycle status of the excluded message',
  })
  readonly status!: string;

  @ApiProperty({
    enum: EXCLUSION_REASONS,
    example: 'status_not_complete',
    description: 'Machine-readable reason why the message was excluded',
  })
  readonly reason!: ExclusionReason;

  @ApiProperty({
    example:
      'Message status is "error" (only "complete" messages are included)',
    description: 'Human-readable explanation of the exclusion',
  })
  readonly detail!: string;
}

/**
 * Token budget and context-window fitting estimates for the assembled prompt.
 */
export class ContextTokenEstimateDto implements ContextTokenEstimate {
  @ApiProperty({
    example: 128,
    description: 'Estimated tokens consumed by the combined system prompt',
  })
  readonly systemTokens!: number;

  @ApiProperty({
    example: 340,
    description: 'Estimated tokens consumed by included conversation messages',
  })
  readonly messagesTokens!: number;

  @ApiProperty({
    example: 468,
    description: 'Total estimated tokens (systemTokens + messagesTokens)',
  })
  readonly totalTokens!: number;

  @ApiProperty({
    type: Number,
    nullable: true,
    example: 200000,
    description:
      'Configured context window of the target model in tokens, or null if unknown',
  })
  readonly contextWindow!: number | null;

  @ApiProperty({
    example: true,
    description:
      'Whether totalTokens fits within contextWindow (always true when contextWindow is null)',
  })
  readonly fitsContextWindow!: boolean;

  @ApiProperty({
    example: 'chars/4',
    description: 'Token estimation heuristic used to produce these counts',
  })
  readonly heuristic!: string;
}

/**
 * OpenAPI response DTO for `GET /api/v1/chats/:chatId/context` and
 * `GET /api/v1/chats/:chatId/completions/context`.
 */
export class InspectedContextResponseDto implements InspectedContext {
  @ApiProperty({
    type: ContextAgentDto,
    description: 'The agent for which this context was assembled',
  })
  readonly agent!: ContextAgentDto;

  @ApiPropertyOptional({
    example: 'You are a concise, accurate engineering assistant.',
    description:
      'Combined system prompt string to send to the model adapter, omitted when empty',
  })
  readonly systemPrompt?: string;

  @ApiProperty({
    type: [AdapterMessageDto],
    description:
      'Normalised messages array in sequence order ready for model adapter invocation',
  })
  readonly messages!: AdapterMessageDto[];

  @ApiProperty({
    type: SystemPromptBreakdownDto,
    description: 'Breakdown of each individual system prompt layer',
  })
  readonly systemDetails!: SystemPromptBreakdownDto;

  @ApiProperty({
    type: [ContextMessageDetailDto],
    description: 'Detailed inspectable metadata for every included message',
  })
  readonly messageDetails!: ContextMessageDetailDto[];

  @ApiProperty({
    type: [ContextExcludedMessageDto],
    description: 'Messages filtered out or dropped during context assembly',
  })
  readonly excludedMessages!: ContextExcludedMessageDto[];

  @ApiProperty({
    type: ContextTokenEstimateDto,
    description: 'Token usage estimates and context-window fitting metadata',
  })
  readonly tokenEstimate!: ContextTokenEstimateDto;
}
