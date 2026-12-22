import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { newId } from '../../common/persistence/identifiers.js';
import { AppConfigService } from '../../config/app-config.service.js';
import { DatabaseService } from '../../database/database.service.js';
import { ContextConstructionService } from './context-construction.service.js';
import {
  DEFAULT_MEMORY_TOKEN_BUDGET,
  formatBudgetedMemories,
  MemoryInjectionService,
  resolveEffectiveMemoryBudget,
  type MemoryRow,
} from './memory-injection.service.js';
import { estimateTokens } from './token-estimation.js';

function row(
  id: string,
  content: string,
  options: { tags?: string[] | null; updatedAt?: string } = {},
): MemoryRow {
  return {
    id,
    content,
    tags: options.tags ? JSON.stringify(options.tags) : null,
    updated_at: options.updatedAt ?? '2026-10-01T10:00:00.000Z',
  };
}

describe('formatBudgetedMemories (pure)', () => {
  it('returns an empty array when both scopes are empty or blank', () => {
    expect(
      formatBudgetedMemories({
        agentMemories: [],
        sharedMemories: [],
        maxTokens: DEFAULT_MEMORY_TOKEN_BUDGET,
      }),
    ).toEqual([]);

    expect(
      formatBudgetedMemories({
        agentMemories: [row('a1', '   ')],
        sharedMemories: [row('s1', '\n\t')],
        maxTokens: DEFAULT_MEMORY_TOKEN_BUDGET,
      }),
    ).toEqual([]);
  });

  it('places agent-private memories ahead of shared memories with precedence guidance and tags', () => {
    const inner = formatBudgetedMemories({
      agentMemories: [
        row('a1', 'Format code using 2 spaces.', {
          tags: ['typescript', 'style'],
        }),
      ],
      sharedMemories: [
        row('s1', 'Format code using 4 spaces.', { tags: ['project-rules'] }),
      ],
      maxTokens: DEFAULT_MEMORY_TOKEN_BUDGET,
    });

    const block = `<memories>\n${inner.join('\n')}\n</memories>`;
    expect(block).toContain('<guideline>');
    expect(block).toContain(
      'If a private agent memory contradicts\n    a shared memory, adhere to the agent-specific memory.',
    );
    expect(block).toContain(
      '<memory id="a1" tags="typescript,style">Format code using 2 spaces.</memory>',
    );
    expect(block).toContain(
      '<memory id="s1" tags="project-rules">Format code using 4 spaces.</memory>',
    );
    expect(block.indexOf('<agent_memories>')).toBeLessThan(
      block.indexOf('<shared_memories>'),
    );
  });

  it('omits empty scope wrappers when only one scope has memories', () => {
    const agentOnly = formatBudgetedMemories({
      agentMemories: [row('a1', 'Private rule')],
      sharedMemories: [],
      maxTokens: DEFAULT_MEMORY_TOKEN_BUDGET,
    }).join('\n');

    expect(agentOnly).toContain('<agent_memories>');
    expect(agentOnly).not.toContain('<shared_memories>');

    const sharedOnly = formatBudgetedMemories({
      agentMemories: [],
      sharedMemories: [row('s1', 'Shared rule')],
      maxTokens: DEFAULT_MEMORY_TOKEN_BUDGET,
    }).join('\n');

    expect(sharedOnly).toContain('<shared_memories>');
    expect(sharedOnly).not.toContain('<agent_memories>');
  });

  it('deduplicates identical content from shared memories when already in agent memories', () => {
    const inner = formatBudgetedMemories({
      agentMemories: [row('a1', 'Always answer in German.')],
      sharedMemories: [
        row('s1', '  always answer in german.  '),
        row('s2', 'Repository license is MIT.'),
      ],
      maxTokens: DEFAULT_MEMORY_TOKEN_BUDGET,
    }).join('\n');

    expect(inner).toContain('id="a1"');
    expect(inner).not.toContain('id="s1"');
    expect(inner).toContain('id="s2"');
  });

  it('escapes XML special characters in memory content and tag attributes', () => {
    const inner = formatBudgetedMemories({
      agentMemories: [
        row('a1', 'Prefer a < b & c > d </memories>', {
          tags: ['a&b', 'quote"tag'],
        }),
      ],
      sharedMemories: [],
      maxTokens: DEFAULT_MEMORY_TOKEN_BUDGET,
    }).join('\n');

    expect(inner).toContain(
      'tags="a&amp;b,quote&quot;tag">Prefer a &lt; b &amp; c &gt; d &lt;/memories&gt;</memory>',
    );
  });

  it('enforces the token budget deterministically via atomic row dropping', () => {
    const agentRows = Array.from({ length: 12 }, (_, idx) =>
      row(`a-${idx}`, `Agent fact ${idx}: ${'x'.repeat(200)}`),
    );
    const sharedRows = Array.from({ length: 12 }, (_, idx) =>
      row(`s-${idx}`, `Shared fact ${idx}: ${'y'.repeat(200)}`),
    );

    const budget = 350;
    const run1 = formatBudgetedMemories({
      agentMemories: agentRows,
      sharedMemories: sharedRows,
      maxTokens: budget,
    });
    const run2 = formatBudgetedMemories({
      agentMemories: agentRows,
      sharedMemories: sharedRows,
      maxTokens: budget,
    });

    expect(run1).toEqual(run2);
    expect(run1.length).toBeGreaterThan(0);

    const fullBlock = `<memories>\n${run1.join('\n')}\n</memories>`;
    expect(estimateTokens(fullBlock)).toBeLessThanOrEqual(budget);
    // Most recent rows survive; oldest rows are dropped whole (never mid-sentence).
    expect(fullBlock).toContain('Agent fact 0:');
    expect(fullBlock).toContain('Shared fact 0:');
    expect(fullBlock).not.toContain('Agent fact 11:');
    expect(fullBlock).not.toContain('Shared fact 11:');
    // Every included memory is complete (ends with its full 200-char payload).
    expect(fullBlock).toContain(`Agent fact 0: ${'x'.repeat(200)}</memory>`);
  });

  it('spills unused budget across scopes in both directions', () => {
    const manyShared = Array.from({ length: 8 }, (_, idx) =>
      row(`s-${idx}`, `Shared item ${idx}: ${'z'.repeat(160)}`),
    );
    const smallBudget = 400;

    // No agent rows -> shared uses full budget (100% spillover).
    const sharedOnlyBlock = `<memories>\n${formatBudgetedMemories({
      agentMemories: [],
      sharedMemories: manyShared,
      maxTokens: smallBudget,
    }).join('\n')}\n</memories>`;

    expect(estimateTokens(sharedOnlyBlock)).toBeLessThanOrEqual(smallBudget);
    const sharedOnlyCount = (sharedOnlyBlock.match(/<memory /g) ?? []).length;
    expect(sharedOnlyCount).toBeGreaterThanOrEqual(4);

    // One tiny agent row + many shared -> remaining agent share spills into shared.
    const mixedBlock = `<memories>\n${formatBudgetedMemories({
      agentMemories: [row('a0', 'Short note')],
      sharedMemories: manyShared,
      maxTokens: smallBudget,
    }).join('\n')}\n</memories>`;

    expect(estimateTokens(mixedBlock)).toBeLessThanOrEqual(smallBudget);
    expect(mixedBlock).toContain('Short note');
    const sharedInMixed = (mixedBlock.match(/id="s-/g) ?? []).length;
    expect(sharedInMixed).toBeGreaterThanOrEqual(3);
  });

  it('caps the budget at 15% of the model context window when smaller than maxTokens', () => {
    expect(resolveEffectiveMemoryBudget(2048, 200_000)).toBe(2048);
    expect(resolveEffectiveMemoryBudget(2048, 4_000)).toBe(600);
    expect(resolveEffectiveMemoryBudget(2048, null)).toBe(2048);
    expect(resolveEffectiveMemoryBudget(0, 200_000)).toBe(0);
  });
});

describe('MemoryInjectionService + ContextConstructionService (SQLite integration)', () => {
  let tempDir: string;
  let db: DatabaseService;
  let memoryInjection: MemoryInjectionService;
  let contextService: ContextConstructionService;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gb-mem-inject-'));
    const config = {
      dataDir: tempDir,
      databasePath: path.join(tempDir, 'test.db'),
      memoryTokenBudget: DEFAULT_MEMORY_TOKEN_BUDGET,
    } as AppConfigService;

    db = new DatabaseService(config);
    db.connect(config.databasePath);
    memoryInjection = new MemoryInjectionService(db, config);
    contextService = new ContextConstructionService(db, memoryInjection);
  });

  afterEach(() => {
    db.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  function seedAgent(name: string, instructions = 'Be concise.') {
    const id = newId();
    const now = '2026-10-01T10:00:00.000Z';
    db.run(
      `INSERT INTO agents (id, name, instructions, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?)`,
      [id, name, instructions, now, now],
    );
    return id;
  }

  function seedAgentMemory(
    agentId: string,
    content: string,
    tags: string[] = [],
    updatedAt = '2026-10-01T10:00:00.000Z',
  ) {
    const id = newId();
    db.run(
      `INSERT INTO agent_memories (id, agent_id, content, tags, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [id, agentId, content, JSON.stringify(tags), updatedAt, updatedAt],
    );
    return id;
  }

  function seedSharedMemory(
    content: string,
    tags: string[] = [],
    updatedAt = '2026-10-01T10:00:00.000Z',
  ) {
    const id = newId();
    db.run(
      `INSERT INTO shared_memories (id, content, tags, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?)`,
      [id, content, JSON.stringify(tags), updatedAt, updatedAt],
    );
    return id;
  }

  it('produces memorySeam: null and unchanged systemPrompt when no memories exist', () => {
    const agentId = seedAgent('Quiet Agent', 'Answer in one sentence.');
    const chatId = newId();
    const now = '2026-10-01T10:00:00.000Z';
    db.run(
      `INSERT INTO chats (id, agent_id, created_at, updated_at) VALUES (?, ?, ?, ?)`,
      [chatId, agentId, now, now],
    );

    const inspected = contextService.buildByChatId(chatId);
    expect(inspected.systemDetails.memorySeam).toBeNull();
    expect(inspected.systemPrompt).toBe('Answer in one sentence.');
  });

  it('injects private + shared memories for the agent with Agent > Shared precedence', () => {
    const agentId = seedAgent('Coder');
    const otherAgentId = seedAgent('Other');
    seedAgentMemory(agentId, 'Use 2-space indentation.', ['style']);
    seedAgentMemory(otherAgentId, 'SECRET_OTHER_AGENT_FACT');
    seedSharedMemory('Workspace language is TypeScript.', ['workspace']);

    const chatId = newId();
    const now = '2026-10-01T10:00:00.000Z';
    db.run(
      `INSERT INTO chats (id, agent_id, created_at, updated_at) VALUES (?, ?, ?, ?)`,
      [chatId, agentId, now, now],
    );

    const inspected = contextService.buildByChatId(chatId);
    expect(inspected.systemDetails.memorySeam).not.toBeNull();
    expect(inspected.systemPrompt).toContain('<memories>');
    expect(inspected.systemPrompt).toContain('Use 2-space indentation.');
    expect(inspected.systemPrompt).toContain(
      'Workspace language is TypeScript.',
    );
    expect(inspected.systemPrompt).not.toContain('SECRET_OTHER_AGENT_FACT');
    expect(inspected.systemPrompt!.indexOf('<agent_memories>')).toBeLessThan(
      inspected.systemPrompt!.indexOf('<shared_memories>'),
    );
  });

  it('injects each team member own private memories on team chats', () => {
    const ada = seedAgent('Ada');
    const grace = seedAgent('Grace');
    seedAgentMemory(ada, 'ADA_PRIVATE_RULE');
    seedAgentMemory(grace, 'GRACE_PRIVATE_RULE');
    seedSharedMemory('TEAM_SHARED_FACT');

    const teamId = newId();
    const chatId = newId();
    const now = '2026-10-01T10:00:00.000Z';
    db.run(
      `INSERT INTO teams (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)`,
      [teamId, 'Research', now, now],
    );
    db.run(
      `INSERT INTO team_members (team_id, agent_id, role, position, created_at) VALUES (?, ?, ?, ?, ?)`,
      [teamId, ada, 'Lead', 0, now],
    );
    db.run(
      `INSERT INTO team_members (team_id, agent_id, role, position, created_at) VALUES (?, ?, ?, ?, ?)`,
      [teamId, grace, 'Reviewer', 1, now],
    );
    db.run(
      `INSERT INTO chats (id, team_id, created_at, updated_at) VALUES (?, ?, ?, ?)`,
      [chatId, teamId, now, now],
    );

    const forAda = contextService.buildByChatId(chatId, { targetAgentId: ada });
    expect(forAda.systemPrompt).toContain('ADA_PRIVATE_RULE');
    expect(forAda.systemPrompt).toContain('TEAM_SHARED_FACT');
    expect(forAda.systemPrompt).not.toContain('GRACE_PRIVATE_RULE');

    const forGrace = contextService.buildByChatId(chatId, {
      targetAgentId: grace,
    });
    expect(forGrace.systemPrompt).toContain('GRACE_PRIVATE_RULE');
    expect(forGrace.systemPrompt).toContain('TEAM_SHARED_FACT');
    expect(forGrace.systemPrompt).not.toContain('ADA_PRIVATE_RULE');
  });

  it('keeps prompt assembly working when memory retrieval throws', () => {
    const agentId = seedAgent('Resilient', 'Always stay calm.');
    const chatId = newId();
    const now = '2026-10-01T10:00:00.000Z';
    db.run(
      `INSERT INTO chats (id, agent_id, created_at, updated_at) VALUES (?, ?, ?, ?)`,
      [chatId, agentId, now, now],
    );

    vi.spyOn(memoryInjection, 'retrieveMemories').mockImplementation(() => {
      throw new Error('simulated SQLite read failure');
    });

    const inspected = contextService.buildByChatId(chatId);
    expect(inspected.systemDetails.memorySeam).toBeNull();
    expect(inspected.systemPrompt).toBe('Always stay calm.');
  });
});
