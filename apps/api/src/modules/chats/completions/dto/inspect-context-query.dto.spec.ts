import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { describe, expect, it } from 'vitest';
import { InspectContextQueryDto } from './inspect-context-query.dto.js';

const VALIDATION_OPTIONS = {
  whitelist: true,
  forbidNonWhitelisted: true,
};

async function validateDto(payload: Record<string, unknown>) {
  const instance = plainToInstance(InspectContextQueryDto, payload);
  return {
    instance,
    errors: await validate(instance, VALIDATION_OPTIONS),
  };
}

describe('InspectContextQueryDto', () => {
  it('accepts an empty query, which leaves the agent to the chat', async () => {
    const { errors } = await validateDto({});
    expect(errors).toHaveLength(0);
  });

  it('accepts a UUIDv7 agentId', async () => {
    const { errors, instance } = await validateDto({
      agentId: '018f3a9e-0000-7000-8000-000000000003',
    });
    expect(errors).toHaveLength(0);
    expect(instance.agentId).toBe('018f3a9e-0000-7000-8000-000000000003');
  });

  it.each([
    ['text that is not an id', 'not-a-uuid'],
    ['a v4 UUID', '3f1c2b9e-8a7d-4c6b-9e2f-1a2b3c4d5e6f'],
    ['an empty value', ''],
  ])('rejects %s as agentId', async (_label, agentId) => {
    const { errors } = await validateDto({ agentId });
    expect(errors.map((error) => error.constraints)).toEqual([
      { isUuid: 'agentId must be a UUIDv7' },
    ]);
  });

  it('rejects a misspelt key rather than ignoring it', async () => {
    const { errors } = await validateDto({
      agentID: '018f3a9e-0000-7000-8000-000000000003',
    });
    expect(errors.some((error) => error.property === 'agentID')).toBe(true);
  });
});
