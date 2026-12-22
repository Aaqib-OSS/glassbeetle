/**
 * Shared helpers for locale-aware web and Tauri desktop builds (issue #433).
 *
 * Keeps locale parsing, validation, translation-file discovery, in-memory
 * Angular project configuration, and per-locale Tauri overlay derivation pure
 * and unit-testable.
 */

import { existsSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

export const REPO_ROOT = resolve(__dirname, '..');
export const WEB_DIR = join(REPO_ROOT, 'apps', 'web');
export const DESKTOP_DIR = join(REPO_ROOT, 'apps', 'desktop');
export const LOCALE_DIR = join(WEB_DIR, 'src', 'locale');
export const ANGULAR_JSON_PATH = join(WEB_DIR, 'angular.json');
export const TAURI_CONF_PATH = join(DESKTOP_DIR, 'src-tauri', 'tauri.conf.json');

export const SOURCE_LOCALE = 'en';
export const LOCALE_ENV_VAR = 'GLASSBEETLE_LOCALE';
export const DEFAULT_PRODUCT_NAME = 'glassbeetle';
export const DEFAULT_IDENTIFIER = 'com.glassbeetle.app';

/**
 * Matches the simplified IETF BCP-47 locale pattern enforced by
 * `@angular/build` (`@angular/cli` workspace schema).
 */
export const BCP47_LOCALE_RE =
  /^[a-zA-Z]{2,3}(-[a-zA-Z]{4})?(-([a-zA-Z]{2}|[0-9]{3}))?(-[a-zA-Z]{5,8})?(-x(-[a-zA-Z0-9]{1,8})+)?$/;

const MESSAGE_FILE_RE = /^messages\.(.+)\.xlf$/;

/**
 * Returns true when `locale` refers to the default English source locale.
 * Regional English variants such as `en-GB` are NOT treated as the default.
 *
 * @param {string} locale
 * @param {string} [sourceLocale]
 */
export function isSourceLocale(locale, sourceLocale = SOURCE_LOCALE) {
  return locale.toLowerCase() === sourceLocale.toLowerCase();
}

/**
 * Validates that a locale tag is a well-formed BCP-47 identifier accepted by
 * Angular's build schema (and therefore safe for filenames and bundle IDs).
 *
 * @param {string} rawLocale
 * @returns {string}
 */
export function validateLocaleTag(rawLocale) {
  const locale = typeof rawLocale === 'string' ? rawLocale.trim() : '';
  if (!locale) {
    throw new Error('Locale must be a non-empty BCP-47 language tag (e.g. "de", "fr", "pt-BR").');
  }

  if (!BCP47_LOCALE_RE.test(locale)) {
    throw new Error(
      `Invalid locale "${locale}". Expected a BCP-47 language tag such as "de", "fr", "de-CH", or "pt-BR".`,
    );
  }

  return locale;
}

/**
 * Extracts `--locale <tag>` / `--locale=<tag>` from `argv`, falling back to
 * `GLASSBEETLE_LOCALE` in `env` and finally to `SOURCE_LOCALE` (`en`).
 *
 * Any unrecognized arguments are preserved in `passthroughArgs` so callers can
 * forward them to `ng build` or `tauri build`.
 *
 * @param {string[]} argv
 * @param {Record<string, string | undefined>} [env]
 * @returns {{ locale: string; isDefault: boolean; passthroughArgs: string[] }}
 */
export function parseLocaleArg(argv = [], env = process.env) {
  let cliLocale = null;
  const passthroughArgs = [];

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--') {
      passthroughArgs.push(...argv.slice(i + 1));
      break;
    }

    if (arg === '--locale') {
      const next = argv[i + 1];
      if (!next || next.startsWith('-')) {
        throw new Error('--locale requires a BCP-47 language tag (e.g. --locale de).');
      }
      cliLocale = next;
      i += 1;
      continue;
    }

    if (arg.startsWith('--locale=')) {
      const value = arg.slice('--locale='.length);
      if (!value) {
        throw new Error('--locale= requires a BCP-47 language tag (e.g. --locale=de).');
      }
      cliLocale = value;
      continue;
    }

    passthroughArgs.push(arg);
  }

  const rawEnvLocale = env?.[LOCALE_ENV_VAR]?.trim() ?? '';
  const selected = cliLocale ?? (rawEnvLocale || null);

  if (!selected) {
    return {
      locale: SOURCE_LOCALE,
      isDefault: true,
      passthroughArgs,
    };
  }

  const validated = validateLocaleTag(selected);
  if (isSourceLocale(validated)) {
    return {
      locale: SOURCE_LOCALE,
      isDefault: true,
      passthroughArgs,
    };
  }

  return {
    locale: validated,
    isDefault: false,
    passthroughArgs,
  };
}

/**
 * Lists all locale codes that have a committed `messages.<locale>.xlf` file
 * under `localeDir`, sorted alphabetically.
 *
 * @param {string} [localeDir]
 * @returns {string[]}
 */
export function discoverAvailableLocales(localeDir = LOCALE_DIR) {
  if (!existsSync(localeDir)) {
    return [];
  }

  const locales = [];
  for (const entry of readdirSync(localeDir, { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const match = MESSAGE_FILE_RE.exec(entry.name);
    if (match && BCP47_LOCALE_RE.test(match[1])) {
      locales.push(match[1]);
    }
  }

  return locales.sort();
}

/**
 * Resolves the XLIFF translation file for `locale`.
 *
 * Returns `null` for the English source locale (`en`). For any other locale,
 * verifies `messages.<locale>.xlf` exists under `localeDir` and returns both
 * its absolute path and its path relative to `apps/web/`.
 *
 * @param {string} locale
 * @param {string} [localeDir]
 * @returns {{ absolutePath: string; relativePath: string } | null}
 */
export function resolveTranslationFile(locale, localeDir = LOCALE_DIR) {
  const validated = validateLocaleTag(locale);
  if (isSourceLocale(validated)) {
    return null;
  }

  const fileName = `messages.${validated}.xlf`;
  const absolutePath = join(localeDir, fileName);
  if (!existsSync(absolutePath)) {
    const available = discoverAvailableLocales(localeDir);
    const hint =
      available.length > 0
        ? `Available translation files: ${available.join(', ')}.`
        : `No translation files exist in apps/web/src/locale/ yet — copy messages.xlf to ${fileName} (see docs/i18n.md).`;
    throw new Error(
      `Translation file not found for locale "${validated}": expected ${absolutePath}. ${hint}`,
    );
  }

  return {
    absolutePath,
    relativePath: `src/locale/${fileName}`,
  };
}

/**
 * Builds the in-memory Angular project metadata and production builder options
 * needed to compile a single non-English locale flat into `dist/web/browser/`.
 *
 * Setting `subPath: ''` on the selected locale is critical for Tauri:
 * `@angular/build:application` otherwise defaults `subPath` to `<locale>`,
 * emitting `dist/web/browser/<locale>/index.html` and rewriting `<base href>`
 * to `/<locale>/` even when `localize` lists a single locale.
 *
 * @param {Record<string, any>} angularJson
 * @param {string} locale
 * @param {string} translationRelativePath
 * @returns {{ projectMetadata: Record<string, any>; buildOptions: Record<string, any> }}
 */
export function buildProjectMetadataForLocale(angularJson, locale, translationRelativePath) {
  const validated = validateLocaleTag(locale);
  const rawProject = angularJson?.projects?.web;
  if (!rawProject || typeof rawProject !== 'object') {
    throw new Error('apps/web/angular.json is missing projects.web.');
  }

  const projectMetadata = structuredClone(rawProject);
  const i18n = projectMetadata.i18n ?? { sourceLocale: SOURCE_LOCALE };
  const locales = { ...(i18n.locales ?? {}) };

  const existingEntry = locales[validated];
  let translation = translationRelativePath;
  if (typeof existingEntry === 'string' || Array.isArray(existingEntry)) {
    translation = existingEntry;
  } else if (existingEntry && typeof existingEntry === 'object' && 'translation' in existingEntry) {
    translation = existingEntry.translation;
  }

  // `subPath` and `baseHref` are mutually exclusive in Angular's schema;
  // `subPath: ''` produces flat output at `dist/web/browser/` with `<base href="/">`.
  locales[validated] = {
    translation,
    subPath: '',
  };

  projectMetadata.i18n = {
    ...i18n,
    locales,
  };

  const buildTarget = projectMetadata.architect?.build;
  if (!buildTarget?.options) {
    throw new Error('apps/web/angular.json is missing projects.web.architect.build.options.');
  }

  const productionConfig = buildTarget.configurations?.production ?? {};
  const buildOptions = {
    ...structuredClone(buildTarget.options),
    ...structuredClone(productionConfig),
    localize: [validated],
  };

  return { projectMetadata, buildOptions };
}

/**
 * Builds the Tauri `--config` JSON overlay for a target locale.
 *
 * Returns `null` for the default English locale so `npm run build:desktop`
 * produces the exact `glassbeetle` / `com.glassbeetle.app` bundle as before.
 * For any non-English locale, overrides `productName` and `identifier` with
 * the normalized lowercase locale slug so two locale builds produce distinct
 * installers and can be installed side by side without overwriting each other.
 *
 * @param {string} locale
 * @param {{ productName?: string; identifier?: string }} [baseConfig]
 * @returns {{ productName: string; identifier: string } | null}
 */
export function buildTauriLocaleOverlay(locale, baseConfig = {}) {
  const validated = validateLocaleTag(locale);
  if (isSourceLocale(validated)) {
    return null;
  }

  const slug = validated.toLowerCase();
  const baseProductName = baseConfig.productName || DEFAULT_PRODUCT_NAME;
  const baseIdentifier = baseConfig.identifier || DEFAULT_IDENTIFIER;

  return {
    productName: `${baseProductName}-${slug}`,
    identifier: `${baseIdentifier}.${slug}`,
  };
}
