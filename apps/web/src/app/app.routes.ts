import { Routes } from '@angular/router';

/**
 * Every surface is lazily loaded. The shell and an empty conversation are what
 * the window opens on; there is no reason for the agent editor's forms to be
 * in that bundle.
 */
export const routes: Routes = [
  {
    path: '',
    pathMatch: 'full',
    redirectTo: 'chats/new',
  },
  {
    path: 'overview',
    title: 'Overview · Glassbeetle',
    loadComponent: () => import('./features/overview/overview').then((m) => m.Overview),
  },
  {
    path: 'agents',
    title: 'Agents · Glassbeetle',
    loadComponent: () => import('./features/agents/agent-list/agent-list').then((m) => m.AgentList),
  },
  {
    path: 'agents/:agentId',
    title: 'Agent · Glassbeetle',
    loadComponent: () =>
      import('./features/agents/agent-detail/agent-detail').then((m) => m.AgentDetail),
  },
  {
    path: 'chats',
    title: 'Chats · Glassbeetle',
    loadComponent: () => import('./features/chats/chat-list/chat-list').then((m) => m.ChatList),
  },
  {
    // Declared ahead of `chats/:chatId`, which would otherwise read `new` as
    // an identifier.
    path: 'chats/new',
    title: 'New chat · Glassbeetle',
    loadComponent: () => import('./features/chats/chat-new/chat-new').then((m) => m.ChatNew),
  },
  {
    path: 'chats/:chatId',
    title: 'Chat · Glassbeetle',
    loadComponent: () =>
      import('./features/chats/chat-detail/chat-detail').then((m) => m.ChatDetail),
  },
  {
    path: 'projects',
    title: 'Projects · Glassbeetle',
    loadComponent: () =>
      import('./features/projects/project-list/project-list').then((m) => m.ProjectList),
  },
  {
    path: 'projects/:projectId',
    title: 'Project · Glassbeetle',
    loadComponent: () =>
      import('./features/projects/project-detail/project-detail').then((m) => m.ProjectDetail),
  },
  {
    path: 'artifacts',
    title: 'Artifacts · Glassbeetle',
    loadComponent: () =>
      import('./features/artifacts/artifact-list/artifact-list').then((m) => m.ArtifactList),
  },
  {
    path: 'artifacts/:artifactId',
    title: 'Artifact · Glassbeetle',
    loadComponent: () =>
      import('./features/artifacts/artifact-detail/artifact-detail').then((m) => m.ArtifactDetail),
  },
  {
    path: 'budget',
    title: 'Spending · Glassbeetle',
    loadComponent: () => import('./features/budget/budget').then((m) => m.Budget),
  },
  {
    path: 'profile',
    title: 'Profile · Glassbeetle',
    loadComponent: () => import('./features/profile/profile').then((m) => m.Profile),
  },
  {
    path: 'teams',
    title: 'Teams · Glassbeetle',
    loadComponent: () => import('./features/teams/team-list/team-list').then((m) => m.TeamList),
  },
  {
    path: 'teams/:teamId',
    title: 'Team · Glassbeetle',
    loadComponent: () =>
      import('./features/teams/team-detail/team-detail').then((m) => m.TeamDetail),
  },
  {
    path: 'providers',
    title: 'Providers · Glassbeetle',
    loadComponent: () =>
      import('./features/providers/provider-list/provider-list').then((m) => m.ProviderList),
  },
  {
    path: 'providers/:providerId',
    title: 'Provider · Glassbeetle',
    loadComponent: () =>
      import('./features/providers/provider-detail/provider-detail').then((m) => m.ProviderDetail),
  },
  {
    path: 'memory',
    title: 'Shared memory · Glassbeetle',
    loadComponent: () =>
      import('./features/shared-memories/shared-memory-list').then((m) => m.SharedMemoryList),
  },
  {
    path: 'prompts',
    title: 'System prompts · Glassbeetle',
    loadComponent: () =>
      import('./features/system-prompts/system-prompt-list').then((m) => m.SystemPromptList),
  },
  // The previous paths, kept so links and bookmarks from the earlier UI resolve.
  { path: 'dashboard', pathMatch: 'full', redirectTo: 'overview' },
  { path: 'memories', pathMatch: 'full', redirectTo: 'memory' },
  { path: 'system-prompts', pathMatch: 'full', redirectTo: 'prompts' },
  {
    path: '**',
    title: 'Page not found',
    loadComponent: () => import('./features/not-found/not-found').then((m) => m.NotFound),
  },
];
