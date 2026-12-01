import { Component, inject } from '@angular/core';
import { MatDialog, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatIconModule } from '@angular/material/icon';

import { buildShortcutGroups, type ShortcutGroup } from '../../core/workspace/shortcuts';

/**
 * Reference overlay listing every global keyboard shortcut in the workspace.
 *
 * Groups and rows are derived from the same tables the shell's keyboard
 * handler reads, so the overlay cannot drift from what is bound.
 */
@Component({
  selector: 'app-shortcuts-dialog',
  imports: [MatDialogModule, MatIconModule],
  templateUrl: './shortcuts-dialog.html',
  styleUrl: './shortcuts-dialog.scss',
})
export class ShortcutsDialog {
  protected readonly dialogRef = inject<MatDialogRef<ShortcutsDialog, void>>(MatDialogRef);
  protected readonly groups: readonly ShortcutGroup[] = buildShortcutGroups();
}

/**
 * Opens the keyboard shortcuts overlay inside an accessible CDK/Material
 * dialog (Escape to close, focus trapped while open, focus restored on close).
 */
export function openShortcuts(dialog: MatDialog): MatDialogRef<ShortcutsDialog, void> {
  return dialog.open(ShortcutsDialog, {
    panelClass: 'gb-shortcuts-panel',
    width: 'auto',
    autoFocus: '.shortcuts__close',
    ariaLabel: $localize`Keyboard shortcuts`,
  });
}
