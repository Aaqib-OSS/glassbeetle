import type { AdapterMessage } from '../../model-adapters/types/messages.js';

/**
 * Character-based token estimation heuristic (~4 characters per token).
 *
 * Exact tokenization requires model-specific BPE/SentencePiece tokenizers (e.g.,
 * tiktoken for OpenAI, Anthropic tokenizer for Claude). For code, CJK scripts,
 * or non-Latin alphabets, actual token consumption may be higher (~1-2 chars/token).
 *
 * @param text - The raw text content to estimate.
 * @returns Estimated number of tokens.
 */
export function estimateTokens(text: string | null | undefined): number {
  if (!text) return 0;
  return Math.ceil(text.length / 4);
}

/**
 * Estimates the token cost of a single message including adapter protocol overhead
 * (~4 tokens for message framing and participant role/name headers).
 *
 * @param message - The normalized adapter message.
 * @returns Estimated tokens for the message.
 */
export function estimateMessageTokens(message: AdapterMessage): number {
  const framingOverhead = 4;
  return (
    framingOverhead +
    estimateTokens(message.content) +
    (message.name ? estimateTokens(message.name) : 0)
  );
}
