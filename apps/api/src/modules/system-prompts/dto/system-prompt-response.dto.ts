import { ApiProperty } from '@nestjs/swagger';

/**
 * Public API representation of a system prompt resource.
 *
 * System prompts are reusable instruction templates that agents reference
 * via `agents.system_prompt_id`.
 */
export class SystemPromptResponseDto {
  @ApiProperty({
    description: 'Unique system prompt identifier (UUIDv7)',
    example: '018f3a9e-0000-7000-8000-000000000001',
  })
  readonly id!: string;

  @ApiProperty({
    description: 'Human-readable display name for the prompt template',
    example: 'Concise Code Reviewer',
  })
  readonly name!: string;

  @ApiProperty({
    description: 'Full instruction text / system prompt body',
    example:
      'Review code changes for correctness, edge cases, and maintainability.',
  })
  readonly content!: string;

  @ApiProperty({
    description: 'Timestamp of system prompt creation in ISO-8601 UTC format',
    example: '2026-10-04T12:00:00.000Z',
  })
  readonly createdAt!: string;

  @ApiProperty({
    description:
      'Timestamp of last system prompt update in ISO-8601 UTC format',
    example: '2026-10-04T12:00:00.000Z',
  })
  readonly updatedAt!: string;
}

/**
 * Readonly view of {@link SystemPromptResponseDto} for callers that only
 * consume one.
 */
export type SystemPromptResponse = Readonly<SystemPromptResponseDto>;
