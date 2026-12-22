/**
 * Unit tests for `scripts/locale-build.mjs` (issue #433).
 */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';

import {
  ANGULAR_JSON_PATH,
  LOCALE_ENV_VAR,
  SOURCE_LOCALE,
  TAURI_CONF_PATH,
  buildProjectMetadataForLocale,
  buildTauriLocaleOverlay,
  discoverAvailableLocales,
  parseLocaleArg,
  resolveTranslationFile,
  validateLocaleTag,
} from './locale-build.mjs';

const tempDirs = [];

function createTempDir() {
  const dir = mkdtempSync(join(tmpdir(), 'glassbeetle-locale-build-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop(), { recursive: true, force: true });
  }
});

describe('locale-build', () => {
  describe('parseLocaleArg', () => {
    it('defaults to English when neither CLI flag nor env var is provided', () => {
      assert.deepEqual(parseLocaleArg([], {}), {
        locale: SOURCE_LOCALE,
        isDefault: true,
        passthroughArgs: [],
      });
    });

    it('reads --locale <tag> and --locale=<tag> and preserves passthrough args', () => {
      assert.deepEqual(parseLocaleArg(['--locale', 'de', '--bundles', 'dmg'], {}), {
        locale: 'de',
        isDefault: false,
        passthroughArgs: ['--bundles', 'dmg'],
      });

      assert.deepEqual(parseLocaleArg(['--no-sign', '--locale=pt-BR'], {}), {
        locale: 'pt-BR',
        isDefault: false,
        passthroughArgs: ['--no-sign'],
      });
    });

    it('falls back to GLASSBEETLE_LOCALE and lets CLI flag override env var', () => {
      assert.deepEqual(parseLocaleArg([], { [LOCALE_ENV_VAR]: 'fr' }), {
        locale: 'fr',
        isDefault: false,
        passthroughArgs: [],
      });

      assert.deepEqual(parseLocaleArg(['--locale', 'de'], { [LOCALE_ENV_VAR]: 'fr' }), {
        locale: 'de',
        isDefault: false,
        passthroughArgs: [],
      });
    });

    it('treats explicit "en" as default English, while regional English variants stay localized', () => {
      assert.deepEqual(parseLocaleArg(['--locale', 'en'], {}), {
        locale: 'en',
        isDefault: true,
        passthroughArgs: [],
      });

      assert.deepEqual(parseLocaleArg(['--locale', 'en-GB'], {}), {
        locale: 'en-GB',
        isDefault: false,
        passthroughArgs: [],
      });
    });

    it('rejects missing values and malformed or path-traversal locale tags', () => {
      assert.throws(() => parseLocaleArg(['--locale'], {}), /--locale requires/);
      assert.throws(() => parseLocaleArg(['--locale='], {}), /--locale= requires/);
      assert.throws(() => parseLocaleArg(['--locale', '../etc'], {}), /Invalid locale/);
      assert.throws(() => parseLocaleArg(['--locale', 'de/en'], {}), /Invalid locale/);
      assert.throws(() => validateLocaleTag('123'), /Invalid locale/);
      assert.throws(() => validateLocaleTag(''), /non-empty/);
    });
  });

  describe('discoverAvailableLocales & resolveTranslationFile', () => {
    it('discovers translated messages.<locale>.xlf files and ignores messages.xlf', () => {
      const dir = createTempDir();
      writeFileSync(join(dir, 'messages.xlf'), '<xliff/>', 'utf8');
      writeFileSync(join(dir, 'messages.fr.xlf'), '<xliff/>', 'utf8');
      writeFileSync(join(dir, 'messages.de-CH.xlf'), '<xliff/>', 'utf8');
      writeFileSync(join(dir, 'README.md'), 'ignore', 'utf8');

      assert.deepEqual(discoverAvailableLocales(dir), ['de-CH', 'fr']);
    });

    it('returns null for source locale "en" and resolves existing translation files', () => {
      const dir = createTempDir();
      writeFileSync(join(dir, 'messages.de.xlf'), '<xliff/>', 'utf8');

      assert.equal(resolveTranslationFile('en', dir), null);
      assert.deepEqual(resolveTranslationFile('de', dir), {
        absolutePath: join(dir, 'messages.de.xlf'),
        relativePath: 'src/locale/messages.de.xlf',
      });
    });

    it('throws an actionable error when a locale translation file is missing', () => {
      const emptyDir = createTempDir();
      assert.throws(
        () => resolveTranslationFile('de', emptyDir),
        /No translation files exist in apps\/web\/src\/locale\//,
      );

      const partialDir = createTempDir();
      writeFileSync(join(partialDir, 'messages.fr.xlf'), '<xliff/>', 'utf8');
      assert.throws(
        () => resolveTranslationFile('de', partialDir),
        /Available translation files: fr/,
      );
    });
  });

  describe('buildProjectMetadataForLocale', () => {
    it('injects the locale with subPath "" and production localize option without mutating angular.json', () => {
      const angularJson = JSON.parse(readFileSync(ANGULAR_JSON_PATH, 'utf8'));
      const snapshot = JSON.stringify(angularJson);

      const { projectMetadata, buildOptions } = buildProjectMetadataForLocale(
        angularJson,
        'de',
        'src/locale/messages.de.xlf',
      );

      assert.equal(JSON.stringify(angularJson), snapshot, 'input angularJson must not be mutated');
      assert.deepEqual(projectMetadata.i18n.locales.de, {
        translation: 'src/locale/messages.de.xlf',
        subPath: '',
      });
      assert.deepEqual(buildOptions.localize, ['de']);
      assert.equal(buildOptions.outputHashing, 'all');
      assert.equal(buildOptions.outputPath, 'dist/web');
    });

    it('replaces any pre-configured baseHref with subPath "" so output stays flat for Tauri', () => {
      const angularJson = JSON.parse(readFileSync(ANGULAR_JSON_PATH, 'utf8'));
      angularJson.projects.web.i18n.locales = {
        de: {
          translation: 'src/locale/custom-de.xlf',
          baseHref: '/de/',
        },
      };

      const { projectMetadata } = buildProjectMetadataForLocale(
        angularJson,
        'de',
        'src/locale/messages.de.xlf',
      );

      assert.deepEqual(projectMetadata.i18n.locales.de, {
        translation: 'src/locale/custom-de.xlf',
        subPath: '',
      });
      assert.equal('baseHref' in projectMetadata.i18n.locales.de, false);
    });
  });

  describe('buildTauriLocaleOverlay', () => {
    it('returns null for English so default desktop builds stay unchanged', () => {
      const tauriConf = JSON.parse(readFileSync(TAURI_CONF_PATH, 'utf8'));
      assert.equal(buildTauriLocaleOverlay('en', tauriConf), null);
    });

    it('produces distinct productName and identifier per locale so artifacts never collide', () => {
      const tauriConf = JSON.parse(readFileSync(TAURI_CONF_PATH, 'utf8'));
      const deOverlay = buildTauriLocaleOverlay('de', tauriConf);
      const ptOverlay = buildTauriLocaleOverlay('pt-BR', tauriConf);

      assert.deepEqual(deOverlay, {
        productName: 'glassbeetle-de',
        identifier: 'com.glassbeetle.app.de',
      });
      assert.deepEqual(ptOverlay, {
        productName: 'glassbeetle-pt-br',
        identifier: 'com.glassbeetle.app.pt-br',
      });

      assert.notEqual(deOverlay.productName, tauriConf.productName);
      assert.notEqual(deOverlay.identifier, tauriConf.identifier);
      assert.notEqual(deOverlay.productName, ptOverlay.productName);
      assert.notEqual(deOverlay.identifier, ptOverlay.identifier);
    });
  });
});
