import { LOCALE_ID, Pipe, PipeTransform, inject } from '@angular/core';

import { UserProfileService } from '../workspace/user-profile.service';

/**
 * The locale quantities are written in: the profile's Language when the
 * platform has data for it, otherwise the build's locale.
 *
 * Every number on a screen goes through here so the same count cannot be
 * punctuated two ways. `LOCALE_ID` alone is not enough: it is fixed at
 * bootstrap, and the profile arrives after it.
 */
export function appLocale(buildLocale: string, profileLocale: string | null | undefined): string {
  if (!profileLocale) {
    return buildLocale;
  }

  try {
    // Empty means the runtime has no data for the tag, and `Intl` would
    // silently format it as its own default rather than ours.
    return Intl.NumberFormat.supportedLocalesOf([profileLocale])[0] ?? buildLocale;
  } catch {
    return buildLocale;
  }
}

const formatters = new Map<string, Intl.NumberFormat>();

/** Groups a number's digits the way `locale` writes them. */
function formatNumber(value: number, locale: string): string {
  let formatter = formatters.get(locale);

  if (!formatter) {
    formatter = new Intl.NumberFormat(locale);
    formatters.set(locale, formatter);
  }

  return formatter.format(value);
}

/**
 * `| number` in the application's locale.
 *
 * Impure on purpose: the locale is read from a signal that fills in after the
 * first paint, and a pure pipe would keep the first answer.
 */
@Pipe({ name: 'localeNumber', pure: false })
export class LocaleNumberPipe implements PipeTransform {
  private readonly buildLocale = inject(LOCALE_ID);
  private readonly profile = inject(UserProfileService);

  transform(value: number | null | undefined): string {
    return formatNumber(value ?? 0, appLocale(this.buildLocale, this.profile.profile()?.locale));
  }
}
