import { OverlayModule, type ConnectedPosition } from '@angular/cdk/overlay';
import {
  Component,
  ElementRef,
  OnInit,
  booleanAttribute,
  computed,
  inject,
  input,
  signal,
  viewChild,
} from '@angular/core';
import { MatDialog } from '@angular/material/dialog';
import { MatIconModule } from '@angular/material/icon';
import { Router } from '@angular/router';
import { catchError, forkJoin, map, of } from 'rxjs';

import { SharedMemoriesService } from '../../../core/api/memories.service';
import { SystemPromptsService } from '../../../core/api/system-prompts.service';
import { DesktopService } from '../../../core/desktop/desktop.service';
import { ThemeService } from '../../../core/theme/theme.service';
import { AgentRosterService } from '../../../core/workspace/agent-roster.service';
import { COMMAND_SHORTCUTS, formatCommandShortcut } from '../../../core/workspace/shortcuts';
import { SpendService } from '../../../core/workspace/spend.service';
import { BUDGET_PERIOD_LABEL } from '../../../core/api/budget.models';
import { ApiStatusService } from '../../api-status/api-status.service';
import { openShortcuts } from '../../shortcuts/shortcuts-dialog';

/**
 * The workspace control in the window chrome: the product mark, and behind it
 * everything about *this* workspace.
 *
 * Deliberately not a menu. A menu is a list of commands; this answers "what am
 * I connected to, what is in it, and is it healthy" — with live values — and
 * offers the few actions that belong to the workspace as a whole rather than
 * to the screen you are on. That is a panel, so it is built as one.
 */
@Component({
  selector: 'app-workspace-menu',
  imports: [MatIconModule, OverlayModule],
  templateUrl: './workspace-menu.html',
  styleUrl: './workspace-menu.scss',
})
export class WorkspaceMenu implements OnInit {
  private readonly router = inject(Router);
  private readonly dialog = inject(MatDialog);
  private readonly memories = inject(SharedMemoriesService);
  private readonly prompts = inject(SystemPromptsService);
  private readonly trigger = viewChild.required<ElementRef<HTMLButtonElement>>('trigger');

  protected readonly status = inject(ApiStatusService);
  protected readonly roster = inject(AgentRosterService);
  protected readonly spend = inject(SpendService);
  protected readonly theme = inject(ThemeService);
  protected readonly desktop = inject(DesktopService);

  protected readonly apiDocsUrl = 'http://localhost:3000/api/docs';
  protected readonly repositoryUrl = 'https://github.com/Open-Glassbeetle/glassbeetle';

  protected readonly settingsLabel = $localize`Settings`;
  protected readonly workspaceLabel = $localize`Workspace`;

  protected readonly createActions = COMMAND_SHORTCUTS.filter(
    (cmd): cmd is typeof cmd & { readonly route: NonNullable<typeof cmd.route> } =>
      cmd.group === 'create' && Boolean(cmd.route),
  ).map((cmd) => ({
    path: cmd.route.path,
    label: cmd.menuLabel ?? cmd.label,
    icon: cmd.icon,
    key: formatCommandShortcut(cmd.key, { shift: cmd.shift }),
    direct: cmd.route.direct,
  }));

  /**
   * Drops the trigger's own border and fill, for when it is placed inside a
   * capsule that already provides them.
   */
  readonly flush = input(false, { transform: booleanAttribute });

  /**
   * Draws the trigger as a settings gear, for the foot of the rail, with the
   * backend's state as a dot on its corner. The panel then opens upwards.
   */
  readonly gear = input(false, { transform: booleanAttribute });

  protected readonly belowPositions: ConnectedPosition[] = [
    { originX: 'start', originY: 'bottom', overlayX: 'start', overlayY: 'top', offsetY: 6 },
  ];

  protected readonly abovePositions: ConnectedPosition[] = [
    { originX: 'start', originY: 'top', overlayX: 'start', overlayY: 'bottom', offsetY: -8 },
    { originX: 'start', originY: 'bottom', overlayX: 'start', overlayY: 'top', offsetY: 6 },
  ];

  protected readonly open = signal(false);
  protected readonly version = signal<string | null>(null);
  protected readonly memoryCount = signal<number | null>(null);
  protected readonly promptCount = signal<number | null>(null);

  /**
   * What the budget tile says underneath the figure.
   *
   * Reads "set a budget" rather than "no limit" when none is set: the panel is
   * where someone goes looking for what the workspace can do, so the absence
   * should be an invitation rather than a status.
   */
  protected readonly budgetCaption = computed(() => {
    const budget = this.spend.budget();

    if (!budget || budget.limitUsd === null) {
      return $localize`set a budget`;
    }

    const period = BUDGET_PERIOD_LABEL[budget.period];
    return $localize`:@@workspaceMenu.budgetLeft:left ${period}:period:`;
  });

  protected readonly uptime = computed(() => {
    const seconds = this.status.health()?.uptimeSeconds;
    return seconds === undefined ? '—' : formatUptime(seconds);
  });

  ngOnInit(): void {
    void this.loadVersion();
  }

  protected toggle(): void {
    const next = !this.open();
    this.open.set(next);

    // Counts are read when the panel opens rather than kept live: they are
    // reference information someone asks for, not something to poll for while
    // it is not on screen.
    if (next) {
      this.loadCounts();
    }
  }

  protected close(): void {
    this.open.set(false);
  }

  protected go(path: string, queryParams?: Record<string, unknown>): void {
    this.close();
    void this.router.navigate([path], queryParams ? { queryParams } : {});
  }

  protected openShortcuts(): void {
    this.close();
    // Move focus back to the persistent trigger before opening the dialog so
    // MatDialog returns focus to it rather than to a destroyed overlay node.
    this.trigger().nativeElement.focus();
    openShortcuts(this.dialog);
  }

  /**
   * Opens a URL outside the workspace window.
   *
   * In the desktop app this goes through Rust, which hands it to the system
   * browser; replacing the workspace window's contents with a web page would
   * be a one-way trip. In a browser tab the platform already does the right
   * thing with a new tab.
   */
  protected openExternal(url: string): void {
    this.close();

    if (this.desktop.isDesktop) {
      void this.desktop.openExternal(url);
    } else {
      window.open(url, '_blank', 'noopener');
    }
  }

  private async loadVersion(): Promise<void> {
    this.version.set(await this.desktop.version());
  }

  private loadCounts(): void {
    forkJoin({
      memories: this.memories.list({ limit: 1 }).pipe(
        map((page) => page.total),
        catchError(() => of(null)),
      ),
      prompts: this.prompts.list({ limit: 1 }).pipe(
        map((page) => page.total),
        catchError(() => of(null)),
      ),
    }).subscribe(({ memories, prompts }) => {
      this.memoryCount.set(memories);
      this.promptCount.set(prompts);
    });
  }
}

/** Renders a second count as the largest sensible unit, e.g. "2h 5m". */
function formatUptime(seconds: number): string {
  if (seconds < 60) {
    return `${Math.floor(seconds)}s`;
  }

  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) {
    return `${minutes}m`;
  }

  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    return `${hours}h ${minutes % 60}m`;
  }

  return `${Math.floor(hours / 24)}d ${hours % 24}h`;
}
