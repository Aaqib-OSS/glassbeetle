import { Component, computed, effect, inject, input, signal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { MatMenuModule } from '@angular/material/menu';
import { MatSelectModule } from '@angular/material/select';
import { MatTooltipModule } from '@angular/material/tooltip';
import { Router, RouterLink } from '@angular/router';
import { firstValueFrom, forkJoin } from 'rxjs';

import { toApiError, type ApiError } from '../../../core/api/api-error';
import {
  DEFAULT_TEAM_MAX_TURNS,
  MAX_MEMBER_ROLE_LENGTH,
  MAX_TEAM_DESCRIPTION_LENGTH,
  MAX_TEAM_MAX_TURNS,
  MAX_TEAM_NAME_LENGTH,
  MIN_TEAM_MAX_TURNS,
  TEAM_STRATEGIES,
  type Team,
  type TeamMember,
  type TeamStrategy,
  type UpdateTeamInput,
} from '../../../core/api/teams.models';
import { TeamsService } from '../../../core/api/teams.service';
import { NotificationService } from '../../../core/notifications/notification.service';
import { AgentRosterService } from '../../../core/workspace/agent-roster.service';
import { confirm } from '../../../shared/confirm-dialog/confirm-dialog';
import { RelativeTimePipe } from '../../../shared/relative-time/relative-time.pipe';
import { Panel } from '../../../shared/ui/panel';
import { Skeleton } from '../../../shared/ui/skeleton';
import { AgentAvatar } from '../../agents/agent-avatar/agent-avatar';
import {
  teamRosterSubtitle,
  teamStrategyDescription,
  teamStrategyLabel,
  wholeNumberValidator,
} from '../team-strategy';

/**
 * One team: how it orchestrates turns, and who is on it.
 *
 * The roster is the substance of the screen. Order matters on sequential
 * teams and as a fallback elsewhere, while coordinator and autonomous teams
 * open with the appointed coordinator (`isCoordinator`).
 *
 * Agent names come from the roster the shell already holds. The API returns
 * ids only, deliberately: one source for an agent's name means the rail and
 * this page cannot disagree about it.
 */
@Component({
  selector: 'app-team-detail',
  imports: [
    AgentAvatar,
    MatButtonModule,
    MatFormFieldModule,
    MatIconModule,
    MatInputModule,
    MatMenuModule,
    MatSelectModule,
    MatTooltipModule,
    Panel,
    ReactiveFormsModule,
    RelativeTimePipe,
    RouterLink,
    Skeleton,
  ],
  templateUrl: './team-detail.html',
  styleUrl: './team-detail.scss',
})
export class TeamDetail {
  private readonly teams = inject(TeamsService);
  private readonly notify = inject(NotificationService);
  private readonly dialog = inject(MatDialog);
  private readonly router = inject(Router);
  private readonly formBuilder = inject(FormBuilder);

  protected readonly roster = inject(AgentRosterService);

  /** Bound from the route (`withComponentInputBinding`). */
  readonly teamId = input.required<string>();

  protected readonly team = signal<Team | null>(null);
  protected readonly members = signal<readonly TeamMember[]>([]);
  protected readonly loading = signal(true);
  protected readonly saving = signal(false);
  /** True while a roster write is in flight, so the controls cannot race. */
  protected readonly busy = signal(false);
  protected readonly error = signal<ApiError | null>(null);

  protected readonly maxNameLength = MAX_TEAM_NAME_LENGTH;
  protected readonly maxDescriptionLength = MAX_TEAM_DESCRIPTION_LENGTH;
  protected readonly maxRoleLength = MAX_MEMBER_ROLE_LENGTH;
  protected readonly strategies = TEAM_STRATEGIES;
  protected readonly minMaxTurns = MIN_TEAM_MAX_TURNS;
  protected readonly maxMaxTurns = MAX_TEAM_MAX_TURNS;
  protected readonly defaultMaxTurns = DEFAULT_TEAM_MAX_TURNS;
  protected readonly strategyLabel = teamStrategyLabel;
  protected readonly strategyDescription = teamStrategyDescription;

  protected readonly form = this.formBuilder.nonNullable.group({
    name: ['', [Validators.required, Validators.maxLength(MAX_TEAM_NAME_LENGTH)]],
    description: ['', [Validators.maxLength(MAX_TEAM_DESCRIPTION_LENGTH)]],
    strategy: ['sequential' as TeamStrategy, [Validators.required]],
    maxTurnsPerInteraction: [
      DEFAULT_TEAM_MAX_TURNS,
      [
        Validators.required,
        Validators.min(MIN_TEAM_MAX_TURNS),
        Validators.max(MAX_TEAM_MAX_TURNS),
        wholeNumberValidator,
      ],
    ],
  });

  /**
   * The roster with each agent resolved to its name.
   *
   * An agent the rail has not loaded falls back to its id rather than to a
   * blank row: the membership is real either way, and showing nothing would
   * make it look like the row was broken.
   */
  protected readonly entries = computed(() => {
    const agents = this.roster.agents();

    return this.members().map((member) => ({
      member,
      agent: agents.find((agent) => agent.id === member.agentId) ?? null,
      name: agents.find((agent) => agent.id === member.agentId)?.name ?? member.agentId,
    }));
  });

  /** The currently appointed coordinator, if any member holds the flag. */
  protected readonly coordinatorEntry = computed(
    () => this.entries().find((entry) => entry.member.isCoordinator) ?? null,
  );

  /** Strategy-aware explanation shown under the Roster panel title. */
  protected readonly rosterSubtitle = computed(() => {
    const current = this.team();
    if (!current) {
      return '';
    }

    return teamRosterSubtitle(current.strategy, this.coordinatorEntry()?.name ?? null);
  });

  /** Agents not yet on this team, which is what the add control offers. */
  protected readonly available = computed(() => {
    const taken = new Set(this.members().map((member) => member.agentId));
    return this.roster.agents().filter((agent) => !taken.has(agent.id));
  });

  constructor() {
    effect(() => this.load(this.teamId()));
  }

  protected load(teamId: string): void {
    this.loading.set(true);
    this.error.set(null);

    forkJoin({
      team: this.teams.get(teamId),
      members: this.teams.members(teamId),
    }).subscribe({
      next: ({ team, members }) => {
        this.team.set(team);
        this.members.set(members.items);
        this.reset();
        this.loading.set(false);
      },
      error: (error: unknown) => {
        this.team.set(null);
        this.error.set(toApiError(error));
        this.loading.set(false);
      },
    });
  }

  /** Refills the settings form from the stored team. */
  protected reset(): void {
    const team = this.team();
    if (!team) {
      return;
    }

    this.form.reset({
      name: team.name,
      description: team.description ?? '',
      strategy: team.strategy,
      maxTurnsPerInteraction: team.maxTurnsPerInteraction ?? DEFAULT_TEAM_MAX_TURNS,
    });
  }

  protected moveEarlierAriaLabel(name: string): string {
    return $localize`:Aria label for moving agent earlier:Move ${name} earlier`;
  }

  protected moveLaterAriaLabel(name: string): string {
    return $localize`:Aria label for moving agent later:Move ${name} later`;
  }

  protected takeOffTeamAriaLabel(name: string): string {
    return $localize`:Aria label for removing agent from team:Take ${name} off the team`;
  }

  protected coordinatorAriaLabel(name: string, isCoordinator: boolean): string {
    return isCoordinator
      ? $localize`:Aria label for standing down coordinator:Stand ${name} down as coordinator`
      : $localize`:Aria label for appointing coordinator:Appoint ${name} as coordinator`;
  }

  protected coordinatorTooltip(isCoordinator: boolean): string {
    return isCoordinator
      ? $localize`:Tooltip for standing down coordinator:Stand down as coordinator`
      : $localize`:Tooltip for appointing coordinator:Appoint as coordinator`;
  }

  protected save(): void {
    if (this.form.invalid || this.saving()) {
      this.form.markAllAsTouched();
      return;
    }

    const patch = this.buildPatch();

    if (Object.keys(patch).length === 0) {
      this.notify.success($localize`:Team save unchanged notification:Nothing to save.`);
      return;
    }

    this.saving.set(true);

    this.teams.update(this.teamId(), patch).subscribe({
      next: (team) => {
        this.saving.set(false);
        this.team.set(team);
        this.form.markAsPristine();
        this.reset();
        this.notify.success($localize`:Team save success notification:Team saved.`);
      },
      error: (error: unknown) => {
        this.saving.set(false);
        this.notify.error(error, $localize`:Team save error notification:Could not save the team.`);
      },
    });
  }

  /**
   * Builds the PATCH body.
   *
   * Only what changed, and an emptied description as `null` rather than `''` —
   * the API would store the empty string and report the field as set.
   *
   * A stored `null` turn cap behaves identically to `DEFAULT_TEAM_MAX_TURNS` (5)
   * in the inference engine, so comparing against that effective default avoids
   * sending spurious patches when the user only edits another field.
   */
  private buildPatch(): UpdateTeamInput {
    const value = this.form.getRawValue();
    const team = this.team();
    const patch: UpdateTeamInput = {};

    if (!team) {
      return patch;
    }

    const name = value.name.trim();
    if (name !== team.name) {
      patch.name = name;
    }

    const description = value.description.trim() || null;
    if (description !== team.description) {
      patch.description = description;
    }

    if (value.strategy !== team.strategy) {
      patch.strategy = value.strategy;
    }

    const maxTurns = Number(value.maxTurnsPerInteraction);
    const currentMaxTurns = team.maxTurnsPerInteraction ?? DEFAULT_TEAM_MAX_TURNS;
    if (Number.isInteger(maxTurns) && maxTurns !== currentMaxTurns) {
      patch.maxTurnsPerInteraction = maxTurns;
    }

    return patch;
  }

  protected async addAgent(agentId: string): Promise<void> {
    if (!agentId || this.busy()) {
      return;
    }

    await this.rosterWrite(
      () => firstValueFrom(this.teams.addMember(this.teamId(), { agentId })),
      $localize`:Error message:Could not add the agent.`,
    );
  }

  /**
   * Commits a role as typed.
   *
   * An emptied field clears the label: the API treats whitespace as `null`,
   * and so should the thing that sends it.
   */
  protected async setRole(agentId: string, raw: string): Promise<void> {
    const role = raw.trim() || null;
    const current = this.members().find((member) => member.agentId === agentId);

    if (!current || current.role === role || this.busy()) {
      return;
    }

    await this.rosterWrite(
      () => firstValueFrom(this.teams.updateMember(this.teamId(), agentId, { role })),
      $localize`:Error message:Could not change the role.`,
    );
  }

  /**
   * Appoints or stands down an agent as the team's coordinator.
   *
   * Appointing one member automatically stands down any previous coordinator on
   * the server, so `rosterWrite` re-reads the full roster afterwards.
   */
  protected async toggleCoordinator(agentId: string, isCoordinator: boolean): Promise<void> {
    const current = this.members().find((member) => member.agentId === agentId);

    if (!current || current.isCoordinator === isCoordinator || this.busy()) {
      return;
    }

    await this.rosterWrite(
      () => firstValueFrom(this.teams.updateMember(this.teamId(), agentId, { isCoordinator })),
      isCoordinator
        ? $localize`:Error message:Could not appoint the coordinator.`
        : $localize`:Error message:Could not stand down the coordinator.`,
    );
  }

  /**
   * Moves one agent one place through the order.
   *
   * The whole order is sent, which is what the endpoint takes: a move
   * renumbers several rows, and sending the end state makes it one atomic
   * write instead of a sequence that could half-apply.
   */
  protected async move(index: number, by: -1 | 1): Promise<void> {
    const order = this.members().map((member) => member.agentId);
    const target = index + by;

    if (target < 0 || target >= order.length || this.busy()) {
      return;
    }

    [order[index], order[target]] = [order[target]!, order[index]!];

    await this.rosterWrite(
      () => firstValueFrom(this.teams.reorderMembers(this.teamId(), order)),
      $localize`:Error message:Could not change the order.`,
    );
  }

  protected async removeAgent(agentId: string, name: string): Promise<void> {
    const confirmed = await confirm(this.dialog, {
      title: $localize`:Remove agent dialog title:Take off the team?`,
      message: $localize`:Remove agent dialog message:“${name}” is removed from this team. The agent itself is not deleted.`,
      confirmLabel: $localize`:Remove agent dialog confirm button:Remove`,
    });

    if (!confirmed) {
      return;
    }

    await this.rosterWrite(
      () => firstValueFrom(this.teams.removeMember(this.teamId(), agentId)),
      $localize`:Error message:Could not remove the agent.`,
    );
  }

  /**
   * Runs a roster write and re-reads the roster afterwards.
   *
   * Re-read rather than patched in place: positions are renumbered server-side
   * on every add, remove and reorder, and appointing a coordinator stands the
   * previous one down, so the authoritative state is the one that comes back.
   */
  private async rosterWrite(write: () => Promise<unknown>, failure: string): Promise<void> {
    this.busy.set(true);

    try {
      await write();
      const [team, members] = await Promise.all([
        firstValueFrom(this.teams.get(this.teamId())),
        firstValueFrom(this.teams.members(this.teamId())),
      ]);
      this.team.set(team);
      this.members.set(members.items);
    } catch (error) {
      this.notify.error(error, failure);
    } finally {
      this.busy.set(false);
    }
  }

  protected async removeTeam(): Promise<void> {
    const team = this.team();
    if (!team) {
      return;
    }

    const message =
      team.memberCount === 1
        ? $localize`:Delete team dialog message singular:“${team.name}” will be deleted, along with its roster. The agent on it is not affected.`
        : $localize`:Delete team dialog message plural:“${team.name}” will be deleted, along with its roster. The agents on it are not affected.`;
    const confirmed = await confirm(this.dialog, {
      title: $localize`:Delete team dialog title:Delete team?`,
      message,
      confirmLabel: $localize`:Delete team dialog confirm button:Delete`,
    });

    if (!confirmed) {
      return;
    }

    try {
      await firstValueFrom(this.teams.remove(team.id));
      this.notify.success($localize`:Success message:Team deleted.`);
      void this.router.navigate(['/teams']);
    } catch (error) {
      this.notify.error(error, $localize`:Error message:Could not delete the team.`);
    }
  }
}
