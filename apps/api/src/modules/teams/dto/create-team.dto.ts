import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';

/**
 * Trims a string field, leaving anything else for the type check to reject.
 *
 * `@IsNotEmpty()` rejects `''` but accepts `'   '`, so without this a team
 * could be created with a name made of spaces — indistinguishable from an
 * unnamed one in a list, and impossible to search for.
 */
export function trimString({ value }: { value: unknown }): unknown {
  return typeof value === 'string' ? value.trim() : value;
}

/** Longest team name the API accepts. */
export const MAX_TEAM_NAME_LENGTH = 120;

/** Longest team description the API accepts. */
export const MAX_TEAM_DESCRIPTION_LENGTH = 2000;

/**
 * Request payload for creating a team.
 *
 * Only `name` is required. Members are added through
 * `POST /teams/:teamId/members` rather than here: a team with an agent that
 * does not exist has to fail as a whole, and doing that in one endpoint means
 * either a transaction that half-creates a team or a validation pass that
 * duplicates the member endpoint's rules.
 */
export class CreateTeamDto {
  @ApiProperty({
    description: 'Display name of the team',
    example: 'Research Desk',
    maxLength: MAX_TEAM_NAME_LENGTH,
  })
  @Transform(trimString)
  @IsString({ message: 'name must be a string' })
  @IsNotEmpty({ message: 'name must not be empty' })
  @MaxLength(MAX_TEAM_NAME_LENGTH, {
    message: `name must not exceed ${MAX_TEAM_NAME_LENGTH} characters`,
  })
  name!: string;

  @ApiPropertyOptional({
    type: String,
    description: 'What the team is for',
    example: 'Gathers sources, checks them, and writes the summary.',
    maxLength: MAX_TEAM_DESCRIPTION_LENGTH,
    nullable: true,
  })
  @IsOptional()
  @Transform(trimString)
  @IsString({ message: 'description must be a string' })
  @MaxLength(MAX_TEAM_DESCRIPTION_LENGTH, {
    message: `description must not exceed ${MAX_TEAM_DESCRIPTION_LENGTH} characters`,
  })
  description?: string | null;

  @ApiPropertyOptional({
    description:
      'How the agents on the roster take turns in a multi-agent chat. Defaults to sequential.',
    enum: ['sequential', 'coordinator', 'broadcast', 'autonomous'],
    example: 'broadcast',
  })
  @ValidateIf((_object, value) => value !== undefined)
  @IsIn(['sequential', 'coordinator', 'broadcast', 'autonomous'], {
    message:
      'strategy must be one of: sequential, coordinator, broadcast, autonomous',
  })
  strategy?: 'sequential' | 'coordinator' | 'broadcast' | 'autonomous';

  @ApiPropertyOptional({
    type: 'integer',
    description:
      'Most turns a multi-agent exchange may take (1 to 10). Defaults to 5; null creates the team with no cap.',
    example: 5,
    minimum: 1,
    maximum: 10,
    nullable: true,
  })
  // Null is accepted here for the same reason PATCH accepts it: a client that
  // round-trips a GET response back into a create must pass validation.
  @ValidateIf((_object, value) => value !== undefined && value !== null)
  @IsInt({ message: 'maxTurnsPerInteraction must be an integer' })
  @Min(1, { message: 'maxTurnsPerInteraction must be at least 1' })
  @Max(10, { message: 'maxTurnsPerInteraction must not exceed 10' })
  maxTurnsPerInteraction?: number | null;
}
