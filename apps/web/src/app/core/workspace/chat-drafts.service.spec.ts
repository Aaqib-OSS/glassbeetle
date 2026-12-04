import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ChatDraftsService, DRAFTS_STORAGE_KEY } from './chat-drafts.service';

describe('ChatDraftsService', () => {
  let service: ChatDraftsService;

  /**
   * A brand new service instance, as a reload would build.
   *
   * Resetting the module destroys the previous instance, and destroying it
   * flushes its drafts to storage, so anything a test wants to see on startup
   * has to be written after the reset and before the injection.
   */
  const fresh = (prepare?: () => void): ChatDraftsService => {
    TestBed.resetTestingModule();
    prepare?.();
    TestBed.configureTestingModule({});
    return TestBed.inject(ChatDraftsService);
  };

  beforeEach(() => {
    localStorage.clear();
    vi.useFakeTimers();
    service = fresh();
  });

  afterEach(() => {
    vi.useRealTimers();
    localStorage.clear();
  });

  it('holds unsent text per chat', () => {
    service.set('c1', 'half a thought');
    service.set('c2', 'another');

    expect(service.get('c1')).toBe('half a thought');
    expect(service.get('c2')).toBe('another');
    expect(service.get('c3')).toBe('');
    expect(service.has('c1')).toBe(true);
  });

  it('survives a reload: the text is read back from storage', () => {
    service.set('c1', 'kept');
    service.flush();

    expect(fresh().get('c1')).toBe('kept');
  });

  it('debounces the write instead of writing on every keystroke', () => {
    service.set('c1', 'a');

    expect(localStorage.getItem(DRAFTS_STORAGE_KEY)).toBeNull();

    vi.advanceTimersByTime(399);
    expect(localStorage.getItem(DRAFTS_STORAGE_KEY)).toBeNull();

    vi.advanceTimersByTime(1);
    expect(JSON.parse(localStorage.getItem(DRAFTS_STORAGE_KEY) ?? '{}')).toEqual({ c1: 'a' });
  });

  it('clears one chat and leaves the others alone', () => {
    service.set('c1', 'one');
    service.set('c2', 'two');
    service.flush();

    service.clear('c1');
    service.flush();

    expect(service.get('c1')).toBe('');
    expect(service.get('c2')).toBe('two');
    expect(JSON.parse(localStorage.getItem(DRAFTS_STORAGE_KEY) ?? '{}')).toEqual({ c2: 'two' });
  });

  it('forgets the draft of a chat that was deleted', () => {
    service.set('c1', 'gone with the chat');
    service.flush();

    service.forget('c1');
    service.flush();

    expect(service.get('c1')).toBe('');
    expect(localStorage.getItem(DRAFTS_STORAGE_KEY)).toBeNull();
  });

  it('treats empty text as no draft', () => {
    service.set('c1', 'typed');
    service.set('c1', '');

    expect(service.get('c1')).toBe('');
    expect(service.has('c1')).toBe(false);
  });

  it('ignores a corrupt store instead of failing the screen', () => {
    const loaded = fresh(() => localStorage.setItem(DRAFTS_STORAGE_KEY, '{not json'));

    expect(loaded.get('c1')).toBe('');
  });

  it('drops values that are not strings', () => {
    const loaded = fresh(() =>
      localStorage.setItem(DRAFTS_STORAGE_KEY, JSON.stringify({ c1: 'ok', c2: 42, c3: null })),
    );

    expect(loaded.get('c1')).toBe('ok');
    expect(loaded.get('c2')).toBe('');
    expect(loaded.get('c3')).toBe('');
  });
});
