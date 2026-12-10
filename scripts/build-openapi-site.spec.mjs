/**
 * Unit tests for `scripts/build-openapi-site.mjs` (issue #164).
 */
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';

import {
  SWAGGER_UI_ASSETS,
  buildOpenApiSite,
  parseArgs,
  readAndValidateOpenApiDocument,
} from './build-openapi-site.mjs';

const tempDirs = [];

function createTempDir() {
  const dir = mkdtempSync(join(tmpdir(), 'glassbeetle-openapi-site-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop(), { recursive: true, force: true });
  }
});

describe('build-openapi-site', () => {
  it('bundles Swagger UI assets, verbatim openapi.json, and .nojekyll', () => {
    const root = createTempDir();
    const specPath = join(root, 'openapi.json');
    const outDir = join(root, 'site');
    const rawSpec = `${JSON.stringify(
      {
        openapi: '3.0.0',
        info: { title: 'Glassbeetle API', version: '1' },
        paths: {
          '/health': { get: { summary: 'Health check' } },
        },
      },
      null,
      2,
    )}\n`;
    writeFileSync(specPath, rawSpec, 'utf8');

    const result = buildOpenApiSite({ inputPath: specPath, outputDir: outDir });

    assert.equal(result.pathCount, 1);
    assert.equal(result.title, 'Glassbeetle API');
    assert.equal(readFileSync(join(outDir, 'openapi.json'), 'utf8'), rawSpec);
    assert.equal(existsSync(join(outDir, '.nojekyll')), true);

    for (const asset of SWAGGER_UI_ASSETS) {
      assert.equal(
        existsSync(join(outDir, asset)),
        true,
        `expected asset ${asset} to be copied`,
      );
    }

    const html = readFileSync(join(outDir, 'index.html'), 'utf8');
    assert.match(html, /Glassbeetle API — OpenAPI Reference/);
    assert.match(html, /swagger-ui-bundle\.js/);
    assert.match(html, /swagger-initializer\.js/);

    const initializer = readFileSync(join(outDir, 'swagger-initializer.js'), 'utf8');
    assert.match(initializer, /url:\s*'\.\/openapi\.json'/);
    assert.match(initializer, /supportedSubmitMethods:\s*\[\]/);
  });

  it('rejects a missing OpenAPI document', () => {
    const root = createTempDir();
    assert.throws(
      () => readAndValidateOpenApiDocument(join(root, 'missing.json')),
      /OpenAPI document not found/,
    );
  });

  it('rejects malformed JSON', () => {
    const root = createTempDir();
    const specPath = join(root, 'broken.json');
    writeFileSync(specPath, '{not json', 'utf8');

    assert.throws(
      () => readAndValidateOpenApiDocument(specPath),
      /Failed to parse OpenAPI document/,
    );
  });

  it('rejects documents without OpenAPI 3.x version or paths', () => {
    const root = createTempDir();
    const badVersionPath = join(root, 'v2.json');
    writeFileSync(
      badVersionPath,
      JSON.stringify({ openapi: '2.0', info: { title: 'Test' }, paths: { '/': {} } }),
      'utf8',
    );
    assert.throws(
      () => readAndValidateOpenApiDocument(badVersionPath),
      /unexpected 'openapi' version/,
    );

    const emptyPathsPath = join(root, 'empty.json');
    writeFileSync(
      emptyPathsPath,
      JSON.stringify({ openapi: '3.0.0', info: { title: 'Test' }, paths: {} }),
      'utf8',
    );
    assert.throws(
      () => readAndValidateOpenApiDocument(emptyPathsPath),
      /contains no paths/,
    );
  });

  it('parses --input and --output flags and rejects unknown flags', () => {
    const parsed = parseArgs(['--input', 'a.json', '--output', 'out']);
    assert.deepEqual(parsed, { inputPath: 'a.json', outputDir: 'out' });

    assert.throws(() => parseArgs(['--unknown']), /Unknown argument/);
    assert.throws(() => parseArgs(['--input']), /--input requires a file path/);
  });
});
