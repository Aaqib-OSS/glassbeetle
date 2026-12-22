import { Component, inject, signal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import { MatSelectModule } from '@angular/material/select';

import {
  DEFAULT_TEAM_MAX_TURNS,
  MAX_TEAM_MAX_TURNS,
  MAX_TEAM_NAME_LENGTH,
  MIN_TEAM_MAX_TURNS,
  TEAM_STRATEGIES,
  type Team,
  type TeamStrategy,
} from '../../../core/api/teams.models';
import { TeamsService } from '../../../core/api/teams.service';
import { NotificationService } from '../../../core/notifications/notification.service';
import { teamStrategyDescription, teamStrategyLabel, wholeNumberValidator } from '../team-strategy';

/**
 * Creates a team with its name, orchestration strategy, and turn cap.
 *
 * The roster is assembled on the team's own page. Picking agents here would
 * mean a create form that can fail halfway — the team made, the agents not —
 * and the page you land on is where you appoint a coordinator and adjust the
 * order anyway.
 */
@Component({
  selector: 'app-team-create-dialog',
  imports: [
    MatButtonModule,
    MatDialogModule,
    MatFormFieldModule,
    MatIconModule,
    MatInputModule,
    MatProgressBarModule,
    MatSelectModule,
    ReactiveFormsModule,
  ],
  template: `
    <h2 mat-dialog-title i18n>New team</h2>

    @if (saving()) {
      <mat-progress-bar mode="indeterminate" />
    }

    <mat-dialog-content>
      <form class="form" [formGroup]="form" (ngSubmit)="create()">
        <mat-form-field class="form__field">
          <mat-label i18n>Name</mat-label>
          <input
            matInput
            formControlName="name"
            placeholder="Research Desk"
            i18n-placeholder
            cdkFocusInitial
          />
          <mat-hint i18n>You can add agents and appoint a coordinator next.</mat-hint>
          @if (form.controls.name.hasError('required')) {
            <mat-error i18n>A name is required.</mat-error>
          }
          @if (form.controls.name.hasError('maxlength')) {
            <mat-error i18n>A name may be at most {{ maxNameLength }} characters.</mat-error>
          }
        </mat-form-field>

        <mat-form-field class="form__field">
          <mat-label i18n>Orchestration strategy</mat-label>
          <mat-select formControlName="strategy">
            @for (option of strategies; track option) {
              <mat-option [value]="option">{{ strategyLabel(option) }}</mat-option>
            }
          </mat-select>
          <mat-hint>{{ strategyDescription(form.controls.strategy.value) }}</mat-hint>
        </mat-form-field>

        <mat-form-field class="form__field">
          <mat-label i18n>Max turns per interaction</mat-label>
          <input
            matInput
            type="number"
            formControlName="maxTurnsPerInteraction"
            [min]="minMaxTurns"
            [max]="maxMaxTurns"
            step="1"
          />
          <mat-hint i18n>
            Maximum agent turns per exchange ({{ minMaxTurns }}–{{ maxMaxTurns }}). Defaults to
            {{ defaultMaxTurns }}.
          </mat-hint>
          @if (form.controls.maxTurnsPerInteraction.hasError('required')) {
            <mat-error i18n>
              Enter a turn cap between {{ minMaxTurns }} and {{ maxMaxTurns }}.
            </mat-error>
          }
          @if (
            form.controls.maxTurnsPerInteraction.hasError('min') ||
            form.controls.maxTurnsPerInteraction.hasError('max')
          ) {
            <mat-error i18n>Must be between {{ minMaxTurns }} and {{ maxMaxTurns }}.</mat-error>
          }
          @if (form.controls.maxTurnsPerInteraction.hasError('integer')) {
            <mat-error i18n>Must be a whole number.</mat-error>
          }
        </mat-form-field>
      </form>
    </mat-dialog-content>

    <mat-dialog-actions align="end">
      <button matButton [disabled]="saving()" (click)="dialogRef.close()" i18n>Cancel</button>
      <button matButton="filled" [disabled]="saving() || form.invalid" (click)="create()" i18n>
        <mat-icon>add</mat-icon>
        Create
      </button>
    </mat-dialog-actions>
  `,
  styles: `
    .form {
      display: flex;
      flex-direction: column;
      gap: 1rem;
      padding-top: 0.5rem;
      min-width: min(26rem, 70vw);
    }

    .form__field {
      width: 100%;
    }
  `,
})
export class TeamCreateDialog {
  private readonly teams = inject(TeamsService);
  private readonly notify = inject(NotificationService);
  private readonly formBuilder = inject(FormBuilder);

  protected readonly dialogRef = inject<MatDialogRef<TeamCreateDialog, Team>>(MatDialogRef);

  protected readonly saving = signal(false);
  protected readonly maxNameLength = MAX_TEAM_NAME_LENGTH;
  protected readonly strategies = TEAM_STRATEGIES;
  protected readonly minMaxTurns = MIN_TEAM_MAX_TURNS;
  protected readonly maxMaxTurns = MAX_TEAM_MAX_TURNS;
  protected readonly defaultMaxTurns = DEFAULT_TEAM_MAX_TURNS;
  protected readonly strategyLabel = teamStrategyLabel;
  protected readonly strategyDescription = teamStrategyDescription;

  protected readonly form = this.formBuilder.nonNullable.group({
    name: ['', [Validators.required, Validators.maxLength(MAX_TEAM_NAME_LENGTH)]],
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

  protected create(): void {
    if (this.form.invalid || this.saving()) {
      this.form.markAllAsTouched();
      return;
    }

    const raw = this.form.getRawValue();
    this.saving.set(true);

    this.teams
      .create({
        name: raw.name.trim(),
        strategy: raw.strategy,
        maxTurnsPerInteraction: Number(raw.maxTurnsPerInteraction),
      })
      .subscribe({
        next: (team) => {
          this.saving.set(false);
          this.notify.success($localize`:Team created notification:“${team.name}” created.`);
          this.dialogRef.close(team);
        },
        error: (error: unknown) => {
          this.saving.set(false);
          this.notify.error(error, $localize`:Error creating team:Could not create the team.`);
        },
      });
  }
}
