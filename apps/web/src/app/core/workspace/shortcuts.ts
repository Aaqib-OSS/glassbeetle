import type { ShellAction } from '../desktop/desktop.service';

/** A destination in the rail, with the digit it answers to. */
export interface RailLink {
  readonly path: string;
  readonly label: string;
  readonly icon: string;
  readonly shortcut?: string;
  /** Matches only the path itself, for a link whose children are their own places. */
  readonly exact?: boolean;
}

/** A global chord handled by the workspace shell. */
export interface CommandShortcut {
  readonly action: ShellAction;
  readonly key: string;
  readonly shift?: boolean;
  readonly label: string;
  readonly group: 'workspace' | 'create';
  readonly icon: string;
  /** Route target when surfaced as a quick-create button in the workspace menu. */
  readonly menuLabel?: string;
  readonly route?: { readonly path: string; readonly direct?: boolean };
}

export interface ShortcutEntry {
  readonly id: string;
  readonly label: string;
  readonly keys: string;
  readonly icon: string;
}

export interface ShortcutGroup {
  readonly id: string;
  readonly label: string;
  readonly entries: readonly ShortcutEntry[];
}

/** The places chats are worked in, which get the rail's first rows. */
export const PRIMARY_LINKS: readonly RailLink[] = [
  { path: '/chats', label: $localize`Chats`, icon: 'forum', shortcut: '1', exact: true },
  { path: '/projects', label: $localize`Projects`, icon: 'folder', shortcut: '2' },
  { path: '/agents', label: $localize`Agents`, icon: 'graph_3', shortcut: '3' },
  { path: '/artifacts', label: $localize`Artifacts`, icon: 'inventory_2', shortcut: '4' },
];

/**
 * What agents are configured from, and how the workspace is doing. Needed,
 * but not where the work happens — so they sit at the foot of the rail, where
 * they can be folded away, instead of sharing its first rows with the
 * conversations.
 */
export const WORKSPACE_LINKS: readonly RailLink[] = [
  { path: '/teams', label: $localize`Teams`, icon: 'groups', shortcut: '5' },
  { path: '/memory', label: $localize`Shared memory`, icon: 'database', shortcut: '6' },
  { path: '/prompts', label: $localize`System prompts`, icon: 'article', shortcut: '7' },
  { path: '/overview', label: $localize`Overview`, icon: 'space_dashboard', shortcut: '8' },
  { path: '/providers', label: $localize`Providers`, icon: 'hub', shortcut: '9' },
  { path: '/budget', label: $localize`Spending`, icon: 'payments' },
];

/**
 * Global chords owned by the shell, outside the numbered rail destinations.
 *
 * `App`'s keyboard handler and the shortcuts overlay both read from here, so
 * the list of shortcuts cannot drift from what the handler actually binds.
 */
export const COMMAND_SHORTCUTS: readonly CommandShortcut[] = [
  {
    action: 'search',
    key: 'K',
    label: $localize`Open command palette`,
    group: 'workspace',
    icon: 'search',
  },
  {
    action: 'toggle-sidebar',
    key: 'B',
    label: $localize`Toggle the rail`,
    group: 'workspace',
    icon: 'left_panel_close',
  },
  {
    action: 'toggle-theme',
    key: 'L',
    shift: true,
    label: $localize`Toggle appearance`,
    group: 'workspace',
    icon: 'contrast',
  },
  {
    action: 'new-chat',
    key: 'N',
    label: $localize`New chat`,
    menuLabel: $localize`Chat`,
    group: 'create',
    icon: 'edit_square',
    route: { path: '/chats/new', direct: true },
  },
  {
    action: 'new-agent',
    key: 'A',
    shift: true,
    label: $localize`New agent`,
    menuLabel: $localize`Agent`,
    group: 'create',
    icon: 'graph_3',
    route: { path: '/agents' },
  },
  {
    action: 'new-memory',
    key: 'M',
    shift: true,
    label: $localize`New shared memory`,
    menuLabel: $localize`Shared memory`,
    group: 'create',
    icon: 'database',
    route: { path: '/memory' },
  },
  {
    action: 'new-prompt',
    key: 'P',
    shift: true,
    label: $localize`New system prompt`,
    menuLabel: $localize`System prompt`,
    group: 'create',
    icon: 'article',
    route: { path: '/prompts' },
  },
];

export function isApplePlatform(): boolean {
  return /mac|iphone|ipad/i.test(navigator.platform || navigator.userAgent);
}

/**
 * The platform's command key, with its separator.
 *
 * Carries the `+` on Windows and Linux because the word needs one —
 * `Ctrl+K` rather than `CtrlK` — while the macOS glyph reads correctly
 * straight against the letter.
 */
export function commandModifier(apple = isApplePlatform()): string {
  return apple ? '⌘' : 'Ctrl+';
}

export function shiftModifier(apple = isApplePlatform()): string {
  return apple ? '⇧' : 'Shift+';
}

export function formatCommandShortcut(
  key: string,
  options: { shift?: boolean; apple?: boolean } = {},
): string {
  const apple = options.apple ?? isApplePlatform();
  const cmd = commandModifier(apple);
  const shift = options.shift ? shiftModifier(apple) : '';
  return `${cmd}${shift}${key.toUpperCase()}`;
}

/**
 * Derives the grouped shortcut reference from the live rail links and shell
 * command table so adding or changing a shortcut updates the overlay with it.
 */
export function buildShortcutGroups(
  options: {
    apple?: boolean;
    railLinks?: readonly RailLink[];
    commands?: readonly CommandShortcut[];
  } = {},
): readonly ShortcutGroup[] {
  const apple = options.apple ?? isApplePlatform();
  const railLinks = options.railLinks ?? [...PRIMARY_LINKS, ...WORKSPACE_LINKS];
  const commands = options.commands ?? COMMAND_SHORTCUTS;

  const navigation: ShortcutEntry[] = railLinks
    .filter((link): link is RailLink & { readonly shortcut: string } => Boolean(link.shortcut))
    .map((link) => ({
      id: `nav:${link.path}`,
      label: link.label,
      keys: formatCommandShortcut(link.shortcut, { apple }),
      icon: link.icon,
    }));

  const workspace: ShortcutEntry[] = [
    ...commands
      .filter((cmd) => cmd.group === 'workspace')
      .map((cmd) => ({
        id: `cmd:${cmd.action}`,
        label: cmd.label,
        keys: formatCommandShortcut(cmd.key, { shift: cmd.shift, apple }),
        icon: cmd.icon,
      })),
    {
      id: 'cmd:show-shortcuts',
      label: $localize`Keyboard shortcuts`,
      keys: '?',
      icon: 'keyboard',
    },
  ];

  const create: ShortcutEntry[] = commands
    .filter((cmd) => cmd.group === 'create')
    .map((cmd) => ({
      id: `cmd:${cmd.action}`,
      label: cmd.label,
      keys: formatCommandShortcut(cmd.key, { shift: cmd.shift, apple }),
      icon: cmd.icon,
    }));

  return [
    { id: 'navigation', label: $localize`Navigation`, entries: navigation },
    { id: 'workspace', label: $localize`Workspace`, entries: workspace },
    { id: 'create', label: $localize`Create`, entries: create },
  ];
}
