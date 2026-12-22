import { Component, computed, effect, inject, input, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatPaginatorModule } from '@angular/material/paginator';
import { MatSelectModule } from '@angular/material/select';
import { Router, RouterLink } from '@angular/router';

import { ARTIFACT_TYPES, artifactIcon, type Artifact } from '../../../core/api/artifacts.models';
import { ArtifactsService } from '../../../core/api/artifacts.service';
import { PAGE_SIZE_OPTIONS } from '../../../core/api/pagination';
import { AgentRosterService } from '../../../core/workspace/agent-roster.service';
import { ConversationsService } from '../../../core/workspace/conversations.service';
import { ListState } from '../../../shared/list-state/list-state';
import { RelativeTimePipe } from '../../../shared/relative-time/relative-time.pipe';
import { Panel } from '../../../shared/ui/panel';
import { Skeleton } from '../../../shared/ui/skeleton';
import { ArtifactCreateDialog } from '../artifact-create/artifact-create-dialog';

/**
 * `/artifacts` — documents, code, structured data and files stored in the workspace.
 *
 * Artifacts can be created directly here or collected from conversations, and
 * each opens to its detail screen for content inspection, editing, file upload,
 * and version history.
 */
@Component({
  selector: 'app-artifact-list',
  imports: [
    MatButtonModule,
    MatFormFieldModule,
    MatIconModule,
    MatPaginatorModule,
    MatSelectModule,
    Panel,
    RelativeTimePipe,
    RouterLink,
    Skeleton,
  ],
  templateUrl: './artifact-list.html',
  styleUrl: './artifact-list.scss',
})
export class ArtifactList {
  private readonly artifacts = inject(ArtifactsService);
  private readonly dialog = inject(MatDialog);
  private readonly router = inject(Router);
  private readonly roster = inject(AgentRosterService);
  private readonly conversations = inject(ConversationsService);

  /** Bound from `?new=1`, the same way the other create flows are reached. */
  readonly new = input<string>();

  protected readonly pageSizeOptions = PAGE_SIZE_OPTIONS;
  protected readonly types = ARTIFACT_TYPES;

  /** `''` is every type. */
  protected readonly typeFilter = signal('');

  protected readonly list = new ListState<Artifact, { type?: string }>({
    load: (query) => this.artifacts.list(query),
    extraParams: () => (this.typeFilter() ? { type: this.typeFilter() } : {}),
    initialSort: 'updatedAt',
    initialOrder: 'desc',
  });

  /** Each artifact with the names of where it came from, when still known. */
  protected readonly entries = computed(() => {
    const agents = this.roster.agents();

    return this.list.items().map((artifact) => ({
      artifact,
      icon: artifactIcon(artifact.type),
      agent: artifact.agentId
        ? (agents.find((agent) => agent.id === artifact.agentId)?.name ?? null)
        : null,
      project: artifact.projectId ? this.conversations.projectName(artifact.projectId) : null,
    }));
  });

  protected readonly filtered = computed(() => this.typeFilter() !== '' || !!this.list.search());

  constructor() {
    effect(() => {
      if (this.new()) {
        this.clearNewFlag();
        this.create();
      }
    });
  }

  private clearNewFlag(): void {
    void this.router.navigate([], {
      queryParams: { new: null },
      queryParamsHandling: 'merge',
      replaceUrl: true,
    });
  }

  protected create(): void {
    const ref = this.dialog.open<ArtifactCreateDialog, undefined, Artifact>(ArtifactCreateDialog);

    ref.afterClosed().subscribe((artifact) => {
      if (artifact) {
        void this.router.navigate(['/artifacts', artifact.id]);
      }
    });
  }

  protected setType(type: string): void {
    this.typeFilter.set(type);
    this.list.resetPage();
  }

  protected clearFilters(): void {
    this.typeFilter.set('');
    this.list.clearSearch();
  }
}
