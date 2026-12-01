import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MatDialogRef } from '@angular/material/dialog';
import { vi } from 'vitest';

import {
  COMMAND_SHORTCUTS,
  PRIMARY_LINKS,
  WORKSPACE_LINKS,
  buildShortcutGroups,
  commandModifier,
  formatCommandShortcut,
} from '../../core/workspace/shortcuts';
import { ShortcutsDialog } from './shortcuts-dialog';

describe('ShortcutsDialog', () => {
  let fixture: ComponentFixture<ShortcutsDialog>;
  let root: HTMLElement;
  let close: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    close = vi.fn();

    await TestBed.configureTestingModule({
      imports: [ShortcutsDialog],
      providers: [{ provide: MatDialogRef, useValue: { close } }],
    }).compileComponents();

    fixture = TestBed.createComponent(ShortcutsDialog);
    root = fixture.nativeElement as HTMLElement;
    fixture.detectChanges();
  });

  function rowsInGroup(groupLabel: string): HTMLElement[] {
    const group = Array.from(root.querySelectorAll<HTMLElement>('.shortcuts__group')).find(
      (section) => section.querySelector('.shortcuts__legend')?.textContent?.trim() === groupLabel,
    );
    return group ? Array.from(group.querySelectorAll<HTMLElement>('.shortcuts__row')) : [];
  }

  it('derives one navigation row per rail destination that carries a shortcut', () => {
    const expected = [...PRIMARY_LINKS, ...WORKSPACE_LINKS].filter((link) => link.shortcut);
    const rows = rowsInGroup('Navigation');
    const cmd = commandModifier();

    expect(rows).toHaveLength(expected.length);
    for (const [index, link] of expected.entries()) {
      expect(rows[index]?.querySelector('.shortcuts__row-label')?.textContent?.trim()).toBe(
        link.label,
      );
      expect(rows[index]?.querySelector('.shortcuts__key')?.textContent?.trim()).toBe(
        `${cmd}${link.shortcut}`,
      );
    }
  });

  it('lists the command palette shortcut and every shell command shortcut plus ?', () => {
    const allLabels = Array.from(root.querySelectorAll('.shortcuts__row-label')).map((el) =>
      el.textContent?.trim(),
    );
    const allKeys = Array.from(root.querySelectorAll('.shortcuts__key')).map((el) =>
      el.textContent?.trim(),
    );

    const search = COMMAND_SHORTCUTS.find((cmd) => cmd.action === 'search')!;
    expect(allLabels).toContain(search.label);
    expect(allKeys).toContain(formatCommandShortcut(search.key));

    for (const cmd of COMMAND_SHORTCUTS) {
      expect(allLabels).toContain(cmd.label);
    }
    expect(allLabels).toContain('Keyboard shortcuts');
    expect(allKeys).toContain('?');
  });

  it('closes when the close button is clicked', () => {
    root.querySelector<HTMLButtonElement>('.shortcuts__close')?.click();
    expect(close).toHaveBeenCalledOnce();
  });
});

describe('buildShortcutGroups', () => {
  it('automatically includes an added rail destination with a shortcut', () => {
    const groups = buildShortcutGroups({
      apple: true,
      railLinks: [
        ...PRIMARY_LINKS,
        ...WORKSPACE_LINKS,
        { path: '/throwaway', label: 'Throwaway', icon: 'bolt', shortcut: '9' },
      ],
    });

    const nav = groups.find((group) => group.id === 'navigation')!;
    const added = nav.entries.find((entry) => entry.id === 'nav:/throwaway');
    expect(added).toEqual({
      id: 'nav:/throwaway',
      label: 'Throwaway',
      keys: '⌘9',
      icon: 'bolt',
    });
  });

  it('formats platform modifiers for macOS and non-macOS platforms', () => {
    const macWorkspace = buildShortcutGroups({ apple: true }).find((g) => g.id === 'workspace')!;
    const linuxWorkspace = buildShortcutGroups({ apple: false }).find((g) => g.id === 'workspace')!;
    const macCreate = buildShortcutGroups({ apple: true }).find((g) => g.id === 'create')!;
    const linuxCreate = buildShortcutGroups({ apple: false }).find((g) => g.id === 'create')!;

    expect(macWorkspace.entries.map((e) => e.keys)).toContain('⌘K');
    expect(macWorkspace.entries.map((e) => e.keys)).toContain('⌘⇧L');
    expect(linuxWorkspace.entries.map((e) => e.keys)).toContain('Ctrl+K');
    expect(linuxWorkspace.entries.map((e) => e.keys)).toContain('Ctrl+Shift+L');

    expect(macCreate.entries.map((e) => e.keys)).toContain('⌘⇧A');
    expect(linuxCreate.entries.map((e) => e.keys)).toContain('Ctrl+Shift+A');
  });
});
