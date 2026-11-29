import { Component, computed, effect, inject, input, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog } from '@angular/material/dialog';
import { MatIconModule } from '@angular/material/icon';
import { MatMenuModule } from '@angular/material/menu';
import { Router, RouterLink } from '@angular/router';
import { Subject, catchError, firstValueFrom, forkJoin, map, of, switchMap } from 'rxjs';

import { ACCEPTED_PICTURE_TYPES } from '../../../core/api/agents.models';
import { describeApiError, toApiError, type ApiError } from '../../../core/api/api-error';
import { artifactIcon, type Artifact } from '../../../core/api/artifacts.models';
import { ArtifactsService } from '../../../core/api/artifacts.service';
import { ownerOf, titleOf, type Chat } from '../../../core/api/chats.models';
import { ChatsService } from '../../../core/api/chats.service';
import type { Project } from '../../../core/api/projects.models';
import { ProjectsService } from '../../../core/api/projects.service';
import { NotificationService } from '../../../core/notifications/notification.service';
import { AgentRosterService } from '../../../core/workspace/agent-roster.service';
import { ConversationsService } from '../../../core/workspace/conversations.service';
import { confirm } from '../../../shared/confirm-dialog/confirm-dialog';
import { RelativeTimePipe } from '../../../shared/relative-time/relative-time.pipe';
import { Avatar } from '../../../shared/ui/avatar';
import { Panel } from '../../../shared/ui/panel';
import { Skeleton } from '../../../shared/ui/skeleton';
import { ProjectDialog, type ProjectDialogData } from '../project-dialog/project-dialog';

/** How many of a project's chats and artifacts its page reads. */
const PROJECT_PAGE_SIZE = 50;

interface Contents {
  readonly chats: readonly Chat[];
  readonly chatTotal: number;
  readonly artifacts: readonly Artifact[];
  readonly artifactTotal: number;
}

interface LoadResult {
  readonly project: Project | null;
  readonly contents: Contents | null;
  readonly error: ApiError | null;
}

/**
 * `/projects/:projectId` — one piece of work: its conversations and what they
 * produced.
 *
 * Both lists are read with the project as a filter on the collections that
 * already exist, so this page is a view over chats and artifacts rather than
 * a third place either of them lives.
 */
@Component({
  selector: 'app-project-detail',
  imports: [
    Avatar,
    MatButtonModule,
    MatIconModule,
    MatMenuModule,
    Panel,
    RelativeTimePipe,
    RouterLink,
    Skeleton,
  ],
  templateUrl: './project-detail.html',
  styleUrl: './project-detail.scss',
})
export class ProjectDetail {
  private readonly projects = inject(ProjectsService);
  private readonly chatsApi = inject(ChatsService);
  private readonly artifactsApi = inject(ArtifactsService);
  private readonly conversations = inject(ConversationsService);
  private readonly roster = inject(AgentRosterService);
  private readonly dialog = inject(MatDialog);
  private readonly notify = inject(NotificationService);
  private readonly router = inject(Router);

  /** Bound from the route (`withComponentInputBinding`). */
  readonly projectId = input.required<string>();

  private readonly loads = new Subject<string>();

  protected readonly project = signal<Project | null>(null);
  protected readonly contents = signal<Contents | null>(null);
  protected readonly loading = signal(true);
  protected readonly error = signal<ApiError | null>(null);
  protected readonly uploading = signal(false);

  protected readonly acceptedTypes = ACCEPTED_PICTURE_TYPES.join(',');

  protected readonly imageUrl = computed(() => this.projects.imageUrl(this.project()));

  /** The project's conversations, each named with who it is with. */
  protected readonly chats = computed(() =>
    (this.contents()?.chats ?? []).map((chat) => ({
      chat,
      title: titleOf(chat),
      untitled: !chat.title,
      owner: this.ownerLabel(chat),
    })),
  );

  protected readonly artifacts = computed(() =>
    (this.contents()?.artifacts ?? []).map((artifact) => ({
      artifact,
      icon: artifactIcon(artifact.type),
    })),
  );

  constructor() {
    this.loads
      .pipe(
        switchMap((projectId) =>
          forkJoin({
            project: this.projects.get(projectId),
            chats: this.chatsApi.list({
              projectId,
              limit: PROJECT_PAGE_SIZE,
              sort: 'updatedAt',
              order: 'desc',
            }),
            artifacts: this.artifactsApi.list({
              projectId,
              limit: PROJECT_PAGE_SIZE,
              sort: 'updatedAt',
              order: 'desc',
            }),
          }).pipe(
            map(({ project, chats, artifacts }): LoadResult => ({
              project,
              contents: {
                chats: chats.items,
                chatTotal: chats.total,
                artifacts: artifacts.items,
                artifactTotal: artifacts.total,
              },
              error: null,
            })),
            catchError((error: unknown) =>
              of<LoadResult>({ project: null, contents: null, error: toApiError(error) }),
            ),
          ),
        ),
        takeUntilDestroyed(),
      )
      .subscribe(({ project, contents, error }) => {
        this.project.set(project);
        this.contents.set(contents);
        this.error.set(error);
        this.loading.set(false);
      });

    effect(() => this.load(this.projectId()));
  }

  protected load(projectId: string): void {
    this.loading.set(true);
    this.error.set(null);
    this.loads.next(projectId);
  }

  protected readonly projectNotFoundTitle = $localize`:Error title:Project not found`;
  protected readonly loadProjectErrorTitle = $localize`:Error title:Could not load this project`;
  protected readonly projectNotFoundText = $localize`:Error message:It may have been deleted in another window.`;
  protected readonly replaceImageLabel = $localize`:Button label:Replace image`;
  protected readonly addImageLabel = $localize`:Button label:Add image`;

  protected chatSubtitle(total: number): string | undefined {
    return total
      ? $localize`:Project chat count:{total, plural, =1 {1 chat} other {${total} chats}}`
      : undefined;
  }

  protected artifactSubtitle(total: number): string | undefined {
    return total
      ? $localize`:Project artifact count:{total, plural, =1 {1 artifact} other {${total} artifacts}}`
      : undefined;
  }

  protected edit(): void {
    const project = this.project();
    if (!project) {
      return;
    }

    const ref = this.dialog.open<ProjectDialog, ProjectDialogData, Project>(ProjectDialog, {
      data: { project },
    });

    ref.afterClosed().subscribe((saved) => {
      if (saved) {
        this.project.set(saved);
      }
    });
  }

  /**
   * Uploads a project image.
   *
   * The type is checked here as well as on the server so an obviously wrong
   * file is rejected before it is read and sent; the server's check, which
   * reads the file's magic bytes, is the one that matters.
   */
  protected async onImageSelected(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    // Clearing lets the same file be chosen again after a failure.
    input.value = '';

    if (!file) {
      return;
    }

    if (!ACCEPTED_PICTURE_TYPES.includes(file.type)) {
      this.notify.error(
        null,
        $localize`:Image type validation error:Images must be JPEG, PNG, WebP or GIF. SVG is not accepted.`,
      );
      return;
    }

    const project = this.project();
    if (!project) {
      return;
    }

    this.uploading.set(true);

    try {
      const updated = await firstValueFrom(this.projects.uploadImage(project.id, file));
      this.project.set(updated);
      this.notify.success($localize`:Success notification:Image uploaded.`);
    } catch (error) {
      this.notify.error(error, $localize`:Error notification:Could not upload the image.`);
    } finally {
      this.uploading.set(false);
    }
  }

  protected async removeImage(): Promise<void> {
    const project = this.project();
    if (!project) {
      return;
    }

    this.uploading.set(true);

    try {
      await firstValueFrom(this.projects.removeImage(project.id));
      this.project.set({ ...project, hasImage: false });
      this.notify.success($localize`:Success notification:Image removed.`);
    } catch (error) {
      this.notify.error(error, $localize`:Error notification:Could not remove the image.`);
    } finally {
      this.uploading.set(false);
    }
  }

  protected async remove(): Promise<void> {
    const project = this.project();
    if (!project) {
      return;
    }

    const confirmed = await confirm(this.dialog, {
      title: $localize`:Delete project dialog title:Delete project?`,
      message: $localize`:Delete project dialog message:“${project.name}” will be deleted. Its conversations and artifacts are kept and become unfiled.`,
      confirmLabel: $localize`:Delete project dialog confirm button:Delete`,
    });

    if (!confirmed) {
      return;
    }

    try {
      await firstValueFrom(this.projects.remove(project.id));
      this.notify.success($localize`:Success notification:Project deleted.`);
      this.conversations.refresh();
      void this.router.navigate(['/projects']);
    } catch (error) {
      this.notify.error(error, $localize`:Error notification:Could not delete the project.`);
    }
  }

  protected describe(error: ApiError): string {
    return describeApiError(error);
  }

  /** Who a chat is with, in the words the rest of the workspace uses. */
  private ownerLabel(chat: Chat): string | null {
    const owner = ownerOf(chat);
    if (!owner) {
      return null;
    }

    if (owner.kind === 'agent') {
      return (
        this.roster.agents().find((agent) => agent.id === owner.id)?.name ??
        $localize`:Owner fallback:Agent`
      );
    }

    return this.conversations.teamName(owner.id) ?? $localize`:Owner fallback:Team`;
  }
}
