#!/usr/bin/env node

/**
 * Builds `@glassbeetle/web` into a flat `apps/web/dist/web/browser/` bundle
 * ready for Tauri's `frontendDist`.
 *
 * - Default (`en`, or no locale specified): runs `ng build`, identical to
 *   `npm run build -w @glassbeetle/web`.
 * - Non-English locale (e.g. `--locale de` or `GLASSBEETLE_LOCALE=de`):
 *   verifies `apps/web/src/locale/messages.<locale>.xlf` exists and compiles
 *   that single locale with `@angular/build`'s `buildApplication` using an
 *   in-memory `i18n` config (`subPath: ''`). No tracked files (`angular.json`)
 *   are modified on disk, and the resulting bundle is emitted flat at
 *   `apps/web/dist/web/browser/index.html` with `<html lang="<locale>">` and
 *   `<base href="/">`.
 *
 * Usage:
 *   node scripts/build-web.mjs
 *   node scripts/build-web.mjs --locale de
 *   GLASSBEETLE_LOCALE=de node scripts/build-web.mjs
 */

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import {
  ANGULAR_JSON_PATH,
  LOCALE_DIR,
  REPO_ROOT,
  WEB_DIR,
  buildProjectMetadataForLocale,
  parseLocaleArg,
  resolveTranslationFile,
} from './locale-build.mjs';

/**
 * Minimal Architect-compatible logger forwarding to stdout/stderr.
 */
function createConsoleLogger() {
  const logger = {
    debug() {},
    info(message) {
      if (message) console.log(message);
    },
    warn(message) {
      if (message) console.warn(message);
    },
    error(message) {
      if (message) console.error(message);
    },
    fatal(message) {
      if (message) console.error(message);
    },
    createChild() {
      return logger;
    },
  };
  return logger;
}

/**
 * Runs the standard English `ng build` via the `@glassbeetle/web` workspace.
 *
 * @param {string[]} passthroughArgs
 */
function runDefaultEnglishBuild(passthroughArgs) {
  const npmArgs = ['run', 'build', '-w', '@glassbeetle/web'];
  if (passthroughArgs.length > 0) {
    npmArgs.push('--', ...passthroughArgs);
  }

  const result = spawnSync('npm', npmArgs, {
    cwd: REPO_ROOT,
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });

  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }
}

/**
 * Builds a single non-English locale flat into `apps/web/dist/web/browser/`
 * using `@angular/build`'s `buildApplication`.
 *
 * @param {string} locale
 */
export async function buildLocalizedWeb(locale) {
  const translation = resolveTranslationFile(locale, LOCALE_DIR);
  if (!translation) {
    runDefaultEnglishBuild([]);
    return;
  }

  const angularJson = JSON.parse(readFileSync(ANGULAR_JSON_PATH, 'utf8'));
  const { projectMetadata, buildOptions } = buildProjectMetadataForLocale(
    angularJson,
    locale,
    translation.relativePath,
  );

  const webRequire = createRequire(join(WEB_DIR, 'package.json'));
  const { buildApplication } = webRequire('@angular/build');

  const teardowns = [];
  const context = {
    workspaceRoot: WEB_DIR,
    target: {
      project: 'web',
      target: 'build',
      configuration: 'production',
    },
    logger: createConsoleLogger(),
    async getProjectMetadata(projectName) {
      if (projectName !== 'web') {
        throw new Error(`Unexpected Angular project "${projectName}".`);
      }
      return projectMetadata;
    },
    addTeardown(teardown) {
      teardowns.push(teardown);
    },
  };

  console.log(
    `[build-web] Building localized @glassbeetle/web for "${locale}" from ${translation.relativePath}...`,
  );

  let succeeded = false;
  try {
    for await (const result of buildApplication(buildOptions, context)) {
      succeeded = Boolean(result?.success);
    }
  } finally {
    for (const teardown of teardowns.reverse()) {
      await teardown();
    }
  }

  if (!succeeded) {
    throw new Error(`Localized Angular build failed for locale "${locale}".`);
  }

  const expectedIndex = join(WEB_DIR, 'dist', 'web', 'browser', 'index.html');
  if (!existsSync(expectedIndex)) {
    throw new Error(
      `Localized build completed without producing ${expectedIndex}; Tauri cannot load a bundle without a root index.html.`,
    );
  }

  console.log(`[build-web] Wrote flat "${locale}" bundle to ${join(WEB_DIR, 'dist', 'web', 'browser')}`);
}

const isMain =
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href;

if (isMain) {
  try {
    const { locale, isDefault, passthroughArgs } = parseLocaleArg(
      process.argv.slice(2),
      process.env,
    );

    if (isDefault) {
      runDefaultEnglishBuild(passthroughArgs);
    } else {
      if (passthroughArgs.length > 0) {
        throw new Error(
          `Unexpected extra arguments for localized web build: ${passthroughArgs.join(' ')}`,
        );
      }
      await buildLocalizedWeb(locale);
    }
  } catch (err) {
    writeSync(
      2,
      `[build-web] ${err instanceof Error ? err.message : String(err)}\n`,
    );
    process.exit(1);
  }
}
