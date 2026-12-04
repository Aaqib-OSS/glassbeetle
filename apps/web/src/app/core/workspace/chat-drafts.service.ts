import { Injectable } from '@angular/core';

/** Where the drafts live in the browser's storage. */
export const DRAFTS_STORAGE_KEY = 'glassbeetle.chat-drafts.v1';

/** How long typing settles before the store is written. */
const WRITE_DELAY_MS = 400;

/**
 * Unsent composer text, per chat.
 *
 * The text a reader has typed but not sent is worth keeping: switching to
 * another chat is the normal motion in this app, and the rail, the command
 * palette and the digit chords all make it one click or keystroke away. A
 * draft that lived on the chat screen's component died with the route.
 *
 * **How long a draft lives, and why.** It is kept in `localStorage`, keyed by
 * chat id, so it survives navigation and a window reload, which is the bar this
 * app sets for the state it holds on the reader's machine. It is not sent to
 * the API, because there is no endpoint for drafts and none is needed: a draft
 * is not user content the database or a backup knows about, and pretending
 * otherwise would be worse than losing it. Clearing browser storage, or using
 * another machine, loses the draft; sending the message or deleting the chat
 * clears it.
 *
 * Writes are debounced because a `localStorage` write per keystroke is
 * wasteful, and flushed on destroy so the last word typed is never lost.
 */
@Injectable({ providedIn: 'root' })
export class ChatDraftsService {
  private drafts: Record<string, string> = readStore();
  private timer: ReturnType<typeof setTimeout> | null = null;

  /** The unsent text held for a chat, or an empty string. */
  get(chatId: string): string {
    return this.drafts[chatId] ?? '';
  }

  /** True when the chat has unsent text. */
  has(chatId: string): boolean {
    return this.get(chatId).trim() !== '';
  }

  /** Holds `text` for a chat. Empty text forgets the chat's draft. */
  set(chatId: string, text: string): void {
    if (!chatId) {
      return;
    }

    if (text === '') {
      this.clear(chatId);
      return;
    }

    if (this.drafts[chatId] === text) {
      return;
    }

    this.drafts[chatId] = text;
    this.scheduleWrite();
  }

  /** Drops a chat's draft, used once the message is sent. */
  clear(chatId: string): void {
    if (!(chatId in this.drafts)) {
      return;
    }

    delete this.drafts[chatId];
    this.scheduleWrite();
  }

  /** Forgets a chat's draft when the chat itself is gone. */
  forget(chatId: string): void {
    this.clear(chatId);
  }

  /** Writes pending changes now. Called on destroy and by tests. */
  flush(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }

    writeStore(this.drafts);
  }

  ngOnDestroy(): void {
    this.flush();
  }

  private scheduleWrite(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
    }

    this.timer = setTimeout(() => {
      this.timer = null;
      writeStore(this.drafts);
    }, WRITE_DELAY_MS);
  }
}

/** Reads the stored drafts, ignoring anything that is not a string map. */
function readStore(): Record<string, string> {
  try {
    const raw = localStorage.getItem(DRAFTS_STORAGE_KEY);

    if (!raw) {
      return {};
    }

    const parsed: unknown = JSON.parse(raw);

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {};
    }

    const drafts: Record<string, string> = {};

    for (const [chatId, text] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof text === 'string' && text !== '') {
        drafts[chatId] = text;
      }
    }

    return drafts;
  } catch {
    // A corrupt or unavailable store is not worth failing a screen over.
    return {};
  }
}

/** Writes the drafts, dropping the key entirely when there are none. */
function writeStore(drafts: Record<string, string>): void {
  try {
    if (Object.keys(drafts).length === 0) {
      localStorage.removeItem(DRAFTS_STORAGE_KEY);
      return;
    }

    localStorage.setItem(DRAFTS_STORAGE_KEY, JSON.stringify(drafts));
  } catch {
    // Private mode or a full quota: keep the text in memory for this session.
  }
}
