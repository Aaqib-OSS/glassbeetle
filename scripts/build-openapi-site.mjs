#!/usr/bin/env node

/**
 * Assembles the static OpenAPI documentation site published to GitHub Pages.
 *
 * Uses the `swagger-ui-dist` bundle already installed alongside `@nestjs/swagger`
 * so the published viewer matches `/api/docs` with zero external CDN requests
 * and zero extra dependencies. The exported `openapi.json` is copied verbatim
 * into the site root so tooling can fetch it directly at `<pages-url>/openapi.json`.
 *
 * Usage:
 *   node scripts/build-openapi-site.mjs
 *   node scripts/build-openapi-site.mjs --input apps/api/openapi.json --output apps/api/openapi-site
 */

import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const REPO_ROOT = resolve(__dirname, '..');

export const DEFAULT_INPUT_PATH = join(REPO_ROOT, 'apps', 'api', 'openapi.json');
export const DEFAULT_OUTPUT_DIR = join(REPO_ROOT, 'apps', 'api', 'openapi-site');

export const SWAGGER_UI_ASSETS = [
  'swagger-ui.css',
  'index.css',
  'swagger-ui-bundle.js',
  'swagger-ui-standalone-preset.js',
  'favicon-32x32.png',
  'favicon-16x16.png',
];

function escapeHtml(text) {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

/**
 * Validates that the exported file is a well-formed OpenAPI 3.x document.
 *
 * @param {string} inputPath
 * @returns {{ openapi: string; info: { title: string }; paths: Record<string, unknown> }}
 */
export function readAndValidateOpenApiDocument(inputPath) {
  if (!existsSync(inputPath)) {
    throw new Error(
      `OpenAPI document not found at ${inputPath}. Run 'npm run openapi:export -w @glassbeetle/api' first.`,
    );
  }

  let parsed;
  try {
    parsed = JSON.parse(readFileSync(inputPath, 'utf8'));
  } catch (err) {
    throw new Error(
      `Failed to parse OpenAPI document at ${inputPath}: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`OpenAPI document at ${inputPath} must be a JSON object.`);
  }

  if (typeof parsed.openapi !== 'string' || !parsed.openapi.startsWith('3.')) {
    throw new Error(
      `OpenAPI document at ${inputPath} has unexpected 'openapi' version: ${String(parsed.openapi)}`,
    );
  }

  if (typeof parsed.info?.title !== 'string' || parsed.info.title.length === 0) {
    throw new Error(`OpenAPI document at ${inputPath} is missing 'info.title'.`);
  }

  if (
    !parsed.paths ||
    typeof parsed.paths !== 'object' ||
    Array.isArray(parsed.paths) ||
    Object.keys(parsed.paths).length === 0
  ) {
    throw new Error(`OpenAPI document at ${inputPath} contains no paths.`);
  }

  return parsed;
}

/**
 * Resolves the installed `swagger-ui-dist` package directory from `@glassbeetle/api`.
 */
export function resolveSwaggerUiDistDir() {
  const apiRequire = createRequire(join(REPO_ROOT, 'apps', 'api', 'package.json'));
  return dirname(apiRequire.resolve('swagger-ui-dist/package.json'));
}

/**
 * Generates the static Swagger UI site and copies `openapi.json` into `outputDir`.
 *
 * @param {{ inputPath?: string; outputDir?: string; swaggerUiDistDir?: string }} [options]
 */
export function buildOpenApiSite(options = {}) {
  const inputPath = resolve(options.inputPath ?? DEFAULT_INPUT_PATH);
  const outputDir = resolve(options.outputDir ?? DEFAULT_OUTPUT_DIR);
  const swaggerUiDistDir = options.swaggerUiDistDir ?? resolveSwaggerUiDistDir();

  const document = readAndValidateOpenApiDocument(inputPath);

  rmSync(outputDir, { recursive: true, force: true });
  mkdirSync(outputDir, { recursive: true });

  for (const asset of SWAGGER_UI_ASSETS) {
    const sourcePath = join(swaggerUiDistDir, asset);
    if (!existsSync(sourcePath)) {
      throw new Error(`Expected Swagger UI asset not found: ${sourcePath}`);
    }
    copyFileSync(sourcePath, join(outputDir, asset));
  }

  copyFileSync(inputPath, join(outputDir, 'openapi.json'));

  const pageTitle = escapeHtml(`${document.info.title} — OpenAPI Reference`);
  const indexHtml = `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${pageTitle}</title>
    <link rel="stylesheet" type="text/css" href="./swagger-ui.css" />
    <link rel="stylesheet" type="text/css" href="./index.css" />
    <link rel="icon" type="image/png" href="./favicon-32x32.png" sizes="32x32" />
    <link rel="icon" type="image/png" href="./favicon-16x16.png" sizes="16x16" />
    <style>
      .swagger-ui .topbar .download-url-wrapper {
        display: none;
      }
    </style>
  </head>
  <body>
    <div id="swagger-ui"></div>
    <script src="./swagger-ui-bundle.js" charset="UTF-8"></script>
    <script src="./swagger-ui-standalone-preset.js" charset="UTF-8"></script>
    <script src="./swagger-initializer.js" charset="UTF-8"></script>
  </body>
</html>
`;

  // Glassbeetle is a loopback-only desktop API, so "Try it out" requests
  // against the static Pages origin cannot reach a live server.
  const initializerJs = `window.onload = function () {
  window.ui = SwaggerUIBundle({
    url: './openapi.json',
    dom_id: '#swagger-ui',
    deepLinking: true,
    supportedSubmitMethods: [],
    presets: [
      SwaggerUIBundle.presets.apis,
      SwaggerUIStandalonePreset,
    ],
    plugins: [
      SwaggerUIBundle.plugins.DownloadUrl,
    ],
    layout: 'StandaloneLayout',
  });
};
`;

  writeFileSync(join(outputDir, 'index.html'), indexHtml, 'utf8');
  writeFileSync(join(outputDir, 'swagger-initializer.js'), initializerJs, 'utf8');
  writeFileSync(join(outputDir, '.nojekyll'), '', 'utf8');

  return {
    inputPath,
    outputDir,
    pathCount: Object.keys(document.paths).length,
    title: document.info.title,
  };
}

/**
 * Parses `--input` and `--output` CLI flags.
 *
 * @param {string[]} argv
 */
export function parseArgs(argv) {
  let inputPath = DEFAULT_INPUT_PATH;
  let outputDir = DEFAULT_OUTPUT_DIR;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--input') {
      if (!argv[i + 1]) {
        throw new Error('--input requires a file path');
      }
      inputPath = argv[++i];
    } else if (arg === '--output') {
      if (!argv[i + 1]) {
        throw new Error('--output requires a directory path');
      }
      outputDir = argv[++i];
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return { inputPath, outputDir };
}

const isMain =
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href;

if (isMain) {
  try {
    const args = parseArgs(process.argv.slice(2));
    const result = buildOpenApiSite(args);
    console.log(
      `[build-openapi-site] Built ${result.outputDir} (${result.pathCount} paths from ${result.inputPath})`,
    );
  } catch (err) {
    writeSync(
      2,
      `[build-openapi-site] ${err instanceof Error ? err.message : String(err)}\n`,
    );
    process.exit(1);
  }
}
