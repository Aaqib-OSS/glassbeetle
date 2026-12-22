import type { AbstractControl, ValidationErrors } from '@angular/forms';

import type { TeamStrategy } from '../../core/api/teams.models';

/** Short display label for an orchestration strategy. */
export function teamStrategyLabel(strategy: TeamStrategy): string {
  switch (strategy) {
    case 'sequential':
      return $localize`:Team strategy label sequential:Sequential`;
    case 'coordinator':
      return $localize`:Team strategy label coordinator:Coordinator`;
    case 'broadcast':
      return $localize`:Team strategy label broadcast:Broadcast`;
    case 'autonomous':
      return $localize`:Team strategy label autonomous:Autonomous`;
  }
}

/** One-line explanation of how a strategy runs a team exchange. */
export function teamStrategyDescription(strategy: TeamStrategy): string {
  switch (strategy) {
    case 'sequential':
      return $localize`:Team strategy description sequential:Agents take turns one after another in roster order.`;
    case 'coordinator':
      return $localize`:Team strategy description coordinator:The coordinator leads, delegates to specialists, and synthesises the reply.`;
    case 'broadcast':
      return $localize`:Team strategy description broadcast:Every agent answers the prompt independently from the same conversation snapshot.`;
    case 'autonomous':
      return $localize`:Team strategy description autonomous:The coordinator opens the round and agents hand off turns until done.`;
  }
}

/**
 * Honest subtitle for the Roster panel describing how this team's configured
 * strategy and coordinator appointment actually govern turn order.
 */
export function teamRosterSubtitle(strategy: TeamStrategy, coordinatorName: string | null): string {
  switch (strategy) {
    case 'sequential':
      return $localize`:Roster subtitle sequential:Agents take turns in this order, up to the team's turn cap.`;
    case 'broadcast':
      return $localize`:Roster subtitle broadcast:Every agent answers independently from the same snapshot, up to the team's turn cap.`;
    case 'coordinator':
      return coordinatorName
        ? $localize`:Roster subtitle coordinator appointed:${coordinatorName} leads as coordinator, delegates to the other agents, and synthesises the reply.`
        : $localize`:Roster subtitle coordinator fallback:The coordinator leads and delegates to the other agents. Appoint one below — otherwise the first agent takes the lead.`;
    case 'autonomous':
      return coordinatorName
        ? $localize`:Roster subtitle autonomous appointed:${coordinatorName} opens the round as coordinator, and agents hand off turns until one finishes or the cap is reached.`
        : $localize`:Roster subtitle autonomous fallback:The coordinator opens the round and agents hand off turns until one finishes or the cap is reached. Appoint one below — otherwise the first agent opens.`;
  }
}

/** Whether the strategy starts a round with the appointed coordinator. */
export function strategyUsesCoordinator(strategy: TeamStrategy): boolean {
  return strategy === 'coordinator' || strategy === 'autonomous';
}

/**
 * Validates that a numeric control holds a whole number.
 *
 * Empty values are left to `Validators.required` so the two errors do not
 * stack.
 */
export function wholeNumberValidator(control: AbstractControl): ValidationErrors | null {
  const raw = control.value;
  if (raw === null || raw === undefined || raw === '') {
    return null;
  }

  const parsed = typeof raw === 'number' ? raw : Number(raw);
  return Number.isInteger(parsed) ? null : { integer: true };
}
