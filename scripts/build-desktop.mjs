#!/usr/bin/env node

/**
 * Orchestrates the full Glassbeetle desktop build:
 *   1. Compiles `@glassbeetle/api`
 *   2. Packages the self-contained API sidecar (`scripts/build-sidecar.mjs`)
 *   3. Runs `tauri build` (which triggers `beforeBuildCommand` to compile the
 *      matching web bundle and bundles the desktop installer)
 *
 * Without a locale argument (or with `en`), produces the exact default English
 * `glassbeetle` (`com.glassbeetle.app`) application.
 *
 * With `--locale <tag>` (or `GLASSBEETLE_LOCALE=<tag>`), validates that
 * `apps/web/src/locale/messages.<tag>.xlf` exists up front, passes
 * `GLASSBEETLE_LOCALE=<tag>` to `tauri build`'s `beforeBuildCommand`, and
 * applies a Tauri `--config` overlay giving the localized build a distinct
 * `productName` (`glassbeetle-<tag>`) and `identifier`
 * (`com.glassbeetle.app.<tag>`) so multiple locale builds do not overwrite
 * each other's artifacts.
 *
 * Usage:
 *   npm run build:desktop
 *   npm run build:desktop -- --locale de
 *   GLASSBEETLE_LOCALE=de npm run build:desktop
 *   npm run build:desktop -- --locale de --bundles dmg
 */

import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, writeSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import {
  DESKTOP_DIR,
  LOCALE_DIR,
  LOCALE_ENV_VAR,
  REPO_ROOT,
  TAURI_CONF_PATH,
  buildTauriLocaleOverlay,
  parseLocaleArg,
  resolveTranslationFile,
} from './locale-build.mjs';

function runCommand(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: options.cwd ?? REPO_ROOT,
    env: options.env ?? process.env,
    stdio: 'inherit',
    shell: options.shell ?? false,
  });

  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }
}

function resolveTauriCliBin() {
  const desktopRequire = createRequire(join(DESKTOP_DIR, 'package.json'));
  const pkgPath = desktopRequire.resolve('@tauri-apps/cli/package.json');
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
  const binRel = typeof pkg.bin === 'string' ? pkg.bin : pkg.bin?.tauri;
  if (!binRel) {
    throw new Error('Could not resolve @tauri-apps/cli binary from package.json.');
  }
  return resolve(dirname(pkgPath), binRel);
}

function main() {
  const { locale, isDefault, passthroughArgs } = parseLocaleArg(
    process.argv.slice(2),
    process.env,
  );

  // Fail fast on missing or invalid translations before compiling API + Rust.
  resolveTranslationFile(locale, LOCALE_DIR);

  const tauriConf = JSON.parse(readFileSync(TAURI_CONF_PATH, 'utf8'));
  const overlay = buildTauriLocaleOverlay(locale, tauriConf);

  if (isDefault) {
    console.log('[build-desktop] Building default English desktop bundle (glassbeetle)...');
  } else {
    console.log(
      `[build-desktop] Building "${locale}" desktop bundle (${overlay.productName}, ${overlay.identifier})...`,
    );
  }

  // 1. Build API
  runCommand('npm', ['run', 'build', '-w', '@glassbeetle/api'], {
    cwd: REPO_ROOT,
    shell: process.platform === 'win32',
  });

  // 2. Build sidecar binary (language-agnostic)
  runCommand(process.execPath, [join(REPO_ROOT, 'scripts', 'build-sidecar.mjs')], {
    cwd: REPO_ROOT,
  });

  // 3. Run Tauri build (triggers beforeBuildCommand -> scripts/build-web.mjs)
  const tauriCliPath = resolveTauriCliBin();
  const tauriArgs = [tauriCliPath, 'build'];
  const childEnv = { ...process.env };
  let tempOverlayDir = null;

  try {
    if (overlay) {
      tempOverlayDir = mkdtempSync(join(tmpdir(), 'glassbeetle-tauri-locale-'));
      const overlayPath = join(tempOverlayDir, `tauri.${locale.toLowerCase()}.conf.json`);
      writeFileSync(overlayPath, `${JSON.stringify(overlay, null, 2)}\n`, 'utf8');
      tauriArgs.push('--config', overlayPath);
      childEnv[LOCALE_ENV_VAR] = locale;
    } else {
      delete childEnv[LOCALE_ENV_VAR];
    }

    tauriArgs.push(...passthroughArgs);

    runCommand(process.execPath, tauriArgs, {
      cwd: DESKTOP_DIR,
      env: childEnv,
    });
  } finally {
    if (tempOverlayDir) {
      rmSync(tempOverlayDir, { recursive: true, force: true });
    }
  }
}

const isMain =
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href;

if (isMain) {
  try {
    main();
  } catch (err) {
    writeSync(
      2,
      `[build-desktop] ${err instanceof Error ? err.message : String(err)}\n`,
    );
    process.exit(1);
  }
}
