import { Injectable, Optional } from '@nestjs/common';
import { AppConfigService } from '../../config/app-config.service.js';
import { DEFAULT_MEMORY_TOKEN_BUDGET } from '../../config/app.config.js';
import { DatabaseService } from '../../database/database.service.js';
import type {
  MemoryInjectionSeam,
  MemoryRetrievalParams,
} from './context-construction.types.js';
import { estimateTokens } from './token-estimation.js';

export { DEFAULT_MEMORY_TOKEN_BUDGET };

/** Share of memory token budget initially reserved for agent-private memories (RFC §5.3). */
export const AGENT_MEMORY_BUDGET_SHARE = 0.6;

/** Maximum share of a model's context window that memories may occupy (RFC §5.3). */
export const MEMORY_CONTEXT_WINDOW_CAP_RATIO = 0.15;

/** Canonical guidance block explaining precedence to the model (RFC §5.1). */
export const MEMORY_INJECTION_GUIDELINE = [
  '  <guideline>',
  '    You have access to persistent memories recorded from prior interactions.',
  '    Use these facts to guide your responses. If a private agent memory contradicts',
  '    a shared memory, adhere to the agent-specific memory.',
  '  </guideline>',
].join('\n');

/** Row shape returned by `agent_memories` and `shared_memories`. */
export interface MemoryRow {
  readonly id: string;
  readonly content: string;
  readonly tags: string | null;
  readonly updated_at: string;
}

/** Input to the pure memory selection and formatting algorithm. */
export interface FormatMemoriesInput {
  readonly agentMemories: readonly MemoryRow[];
  readonly sharedMemories: readonly MemoryRow[];
  readonly maxTokens: number;
  readonly contextWindow?: number | null;
}

function escapeXmlAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function escapeXmlText(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function parseTags(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item): item is string => typeof item === 'string')
      .map((tag) => tag.trim())
      .filter((tag) => tag.length > 0);
  } catch {
    return [];
  }
}

function formatMemoryLine(row: MemoryRow): string | null {
  const content = row.content.trim();
  if (!content) return null;

  const tags = parseTags(row.tags);
  const tagsAttr =
    tags.length > 0 ? ` tags="${escapeXmlAttr(tags.join(','))}"` : '';

  return `    <memory id="${escapeXmlAttr(row.id)}"${tagsAttr}>${escapeXmlText(content)}</memory>`;
}

function buildInnerLines(
  agentLines: readonly string[],
  sharedLines: readonly string[],
): string[] {
  if (agentLines.length === 0 && sharedLines.length === 0) {
    return [];
  }

  const sections: string[] = [MEMORY_INJECTION_GUIDELINE];

  if (agentLines.length > 0) {
    sections.push(
      ['  <agent_memories>', ...agentLines, '  </agent_memories>'].join('\n'),
    );
  }

  if (sharedLines.length > 0) {
    sections.push(
      ['  <shared_memories>', ...sharedLines, '  </shared_memories>'].join(
        '\n',
      ),
    );
  }

  return [sections.join('\n\n')];
}

function estimateFullBlockTokens(
  agentLines: readonly string[],
  sharedLines: readonly string[],
): number {
  const inner = buildInnerLines(agentLines, sharedLines);
  if (inner.length === 0) return 0;
  return estimateTokens(`<memories>\n${inner.join('\n')}\n</memories>`);
}

/**
 * Computes the effective token cap for memory injection per RFC §5.3:
 * `min(maxTokens, floor(contextWindow * 0.15))` when `contextWindow` is known.
 */
export function resolveEffectiveMemoryBudget(
  maxTokens: number,
  contextWindow?: number | null,
): number {
  if (!Number.isFinite(maxTokens) || maxTokens <= 0) {
    return 0;
  }

  const configured = Math.floor(maxTokens);
  if (
    contextWindow !== null &&
    contextWindow !== undefined &&
    Number.isFinite(contextWindow) &&
    contextWindow > 0
  ) {
    return Math.min(
      configured,
      Math.floor(contextWindow * MEMORY_CONTEXT_WINDOW_CAP_RATIO),
    );
  }

  return configured;
}

/**
 * Pure, deterministic, token-budgeted memory selector and XML formatter
 * implementing `docs/rfc-semantic-memory.md` §5.1–§5.3 and §9 Phase 1 item 1.
 *
 * Returns the inner lines to be wrapped in `<memories>...</memories>` by
 * `buildContextPure`, or `[]` when no memories exist or fit in the budget.
 *
 * Guarantees:
 * - **Precedence:** Agent-private memories are placed in `<agent_memories>`
 *   ahead of `<shared_memories>`, receive priority budget (60% reserved +
 *   unused spillover), and deduplicate identical content from shared memories.
 * - **Recency:** Callers supply rows newest-first (`updated_at DESC, id DESC`);
 *   within each scope newer rows are chosen first.
 * - **Atomic row dropping:** A memory is never truncated mid-sentence; rows
 *   that would push the full `<memories>` block over budget are omitted whole.
 */
export function formatBudgetedMemories(input: FormatMemoriesInput): string[] {
  const effectiveBudget = resolveEffectiveMemoryBudget(
    input.maxTokens,
    input.contextWindow,
  );
  if (effectiveBudget <= 0) {
    return [];
  }

  const formattedAgent: Array<{ line: string; normalizedContent: string }> = [];
  for (const row of input.agentMemories) {
    const line = formatMemoryLine(row);
    if (line) {
      formattedAgent.push({
        line,
        normalizedContent: row.content.trim().toLowerCase(),
      });
    }
  }

  const agentContentSet = new Set(
    formattedAgent.map((entry) => entry.normalizedContent),
  );

  const formattedShared: string[] = [];
  for (const row of input.sharedMemories) {
    const line = formatMemoryLine(row);
    if (!line) continue;
    // Skip shared rows whose exact text is already asserted by an agent-private memory.
    if (agentContentSet.has(row.content.trim().toLowerCase())) continue;
    formattedShared.push(line);
  }

  if (formattedAgent.length === 0 && formattedShared.length === 0) {
    return [];
  }

  const selectedAgent: string[] = [];
  const selectedShared: string[] = [];
  const deferredAgent: string[] = [];

  // Phase 1: Agent-private memories up to their 60% reserved share (or 100% if no shared rows).
  const agentPhaseCap =
    formattedShared.length > 0
      ? Math.floor(effectiveBudget * AGENT_MEMORY_BUDGET_SHARE)
      : effectiveBudget;

  for (const entry of formattedAgent) {
    const candidate = [...selectedAgent, entry.line];
    if (estimateFullBlockTokens(candidate, selectedShared) <= agentPhaseCap) {
      selectedAgent.push(entry.line);
    } else if (
      formattedShared.length > 0 &&
      estimateFullBlockTokens(candidate, selectedShared) <= effectiveBudget
    ) {
      // Eligible for spillover in Phase 3 if shared memories do not consume the rest.
      deferredAgent.push(entry.line);
    }
  }

  // Phase 2: Shared memories using the remaining budget (their 40% share + any unused agent budget).
  for (const line of formattedShared) {
    const candidate = [...selectedShared, line];
    if (estimateFullBlockTokens(selectedAgent, candidate) <= effectiveBudget) {
      selectedShared.push(line);
    }
  }

  // Phase 3: Spillover back to remaining agent-private memories if shared left headroom.
  for (const line of deferredAgent) {
    const candidate = [...selectedAgent, line];
    if (estimateFullBlockTokens(candidate, selectedShared) <= effectiveBudget) {
      selectedAgent.push(line);
    }
  }

  return buildInnerLines(selectedAgent, selectedShared);
}

/**
 * Reads agent-private and shared memories from SQLite and formats them into
 * the canonical `<memories>` prompt layer within a configurable token budget.
 *
 * Runs synchronously because `better-sqlite3` is synchronous; used directly by
 * `ContextConstructionService.buildForChat` across all completion,
 * team-chat, compaction, and context-inspection paths.
 */
@Injectable()
export class MemoryInjectionService implements MemoryInjectionSeam {
  constructor(
    private readonly db: DatabaseService,
    @Optional() private readonly appConfig?: AppConfigService,
  ) {}

  get defaultTokenBudget(): number {
    return this.appConfig?.memoryTokenBudget ?? DEFAULT_MEMORY_TOKEN_BUDGET;
  }

  retrieveMemories(params: MemoryRetrievalParams): string[] {
    const maxTokens = params.maxTokens ?? this.defaultTokenBudget;
    const effectiveBudget = resolveEffectiveMemoryBudget(
      maxTokens,
      params.contextWindow,
    );
    if (effectiveBudget <= 0) {
      return [];
    }

    const agentMemories = params.agentId
      ? this.db.all<MemoryRow>(
          `SELECT id, content, tags, updated_at
           FROM agent_memories
           WHERE agent_id = ?
           ORDER BY updated_at DESC, id DESC`,
          [params.agentId],
        )
      : [];

    const sharedMemories = this.db.all<MemoryRow>(
      `SELECT id, content, tags, updated_at
       FROM shared_memories
       ORDER BY updated_at DESC, id DESC`,
    );

    return formatBudgetedMemories({
      agentMemories,
      sharedMemories,
      maxTokens,
      contextWindow: params.contextWindow,
    });
  }
}
