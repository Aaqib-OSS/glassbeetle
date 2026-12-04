import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  MIGRATION_FILE_SEQUENCE,
  loadSqlContent,
} from './schema-migrations.js';

/**
 * The repository's `data/` directory, found from this file rather than through
 * `findDataDir()`, so the result does not depend on the runner's working
 * directory.
 */
const DATA_DIR = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../../../../data',
);

/** What a checkout runs: the file under `data/`, or `null` if there is none. */
function fileCopy(relativePath: string): string | null {
  const fullPath = join(DATA_DIR, relativePath);
  return existsSync(fullPath) ? readFileSync(fullPath, 'utf-8') : null;
}

/**
 * What a packaged build runs: with no data directory, `loadSqlContent` returns
 * the `FALLBACK_SQL` entry, or `''` when there is none.
 */
function bundledCopy(relativePath: string): string {
  return loadSqlContent(relativePath, null);
}

/** Collapses unquoted whitespace, and drops it next to `(`, `)` and `,`. */
function squash(text: string): string {
  return text.replace(/\s+/g, ' ').replace(/ ?([(),]) ?/g, '$1');
}

/**
 * A stored CREATE statement without its comments or layout, so two copies that
 * differ only in `--` notes and spacing compare equal. Quoted names and string
 * literals are kept exactly as written.
 */
function normalise(sql: string): string {
  let out = '';
  let text = '';
  let i = 0;
  while (i < sql.length) {
    const ch = sql.charAt(i);
    if (ch === '-' && sql.charAt(i + 1) === '-') {
      const end = sql.indexOf('\n', i);
      i = end === -1 ? sql.length : end;
      text += ' ';
    } else if (ch === '/' && sql.charAt(i + 1) === '*') {
      const end = sql.indexOf('*/', i + 2);
      i = end === -1 ? sql.length : end + 2;
      text += ' ';
    } else if (ch === "'" || ch === '"' || ch === '`') {
      // A doubled quote is an escaped one, not the end of the literal.
      let end = i + 1;
      while (
        end < sql.length &&
        !(sql.charAt(end) === ch && sql.charAt(end + 1) !== ch)
      ) {
        end += sql.charAt(end) === ch ? 2 : 1;
      }
      out += squash(text) + sql.slice(i, end + 1);
      text = '';
      i = end + 1;
    } else {
      text += ch;
      i += 1;
    }
  }
  return (out + squash(text)).trim();
}

interface SchemaRow {
  type: string;
  name: string;
  tbl_name: string;
  sql: string | null;
}

/** Every table, index, view and trigger, with its CREATE statement normalised. */
function schemaOf(db: Database.Database): SchemaRow[] {
  const rows = db
    .prepare(
      'SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY type, name',
    )
    .all() as SchemaRow[];
  return rows.map((row) => ({
    ...row,
    sql: row.sql === null ? null : normalise(row.sql),
  }));
}

/** Runs one copy of a file, naming the copy if SQLite refuses it. */
function run(db: Database.Database, sql: string, source: string): void {
  try {
    db.exec(sql);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`${source} does not run: ${reason}`);
  }
}

describe('FALLBACK_SQL', () => {
  it.each(MIGRATION_FILE_SEQUENCE)(
    '%s has a file under data/ and a bundled copy',
    (relativePath) => {
      expect(
        fileCopy(relativePath),
        `${relativePath} is in MIGRATION_FILE_SEQUENCE, but there is no data/${relativePath}. Add the file, and the same DDL to FALLBACK_SQL in schema-migrations.ts`,
      ).not.toBeNull();
      expect(
        bundledCopy(relativePath).trim(),
        `${relativePath} is in MIGRATION_FILE_SEQUENCE, but FALLBACK_SQL has no entry for it, so a packaged build would skip it without a word. Add it to FALLBACK_SQL in schema-migrations.ts, with the same DDL as data/${relativePath}`,
      ).not.toBe('');
    },
  );

  describe('builds the same schema as data/', () => {
    let fromFiles: Database.Database;
    let fromBundle: Database.Database;

    beforeEach(() => {
      fromFiles = new Database(':memory:');
      fromBundle = new Database(':memory:');
    });

    afterEach(() => {
      fromFiles.close();
      fromBundle.close();
    });

    it('after every file in MIGRATION_FILE_SEQUENCE', () => {
      for (const relativePath of MIGRATION_FILE_SEQUENCE) {
        run(fromFiles, fileCopy(relativePath) ?? '', `data/${relativePath}`);
        run(
          fromBundle,
          bundledCopy(relativePath),
          `FALLBACK_SQL['${relativePath}']`,
        );
        expect(
          schemaOf(fromBundle),
          `FALLBACK_SQL['${relativePath}'] and data/${relativePath} build different schemas. Change both copies together: a checkout and CI run data/, and the packaged app runs FALLBACK_SQL`,
        ).toEqual(schemaOf(fromFiles));
      }
    });
  });

  describe('the comparison', () => {
    it('ignores comments and layout', () => {
      expect(
        normalise(
          'CREATE TABLE t (\n    a   TEXT,      -- a note\n    b INTEGER /* another */\n)',
        ),
      ).toBe(normalise('CREATE TABLE t(a TEXT, b INTEGER)'));
    });

    it('keeps quoted text as written', () => {
      expect(normalise("CHECK (s IN ('a', 'b'))")).not.toBe(
        normalise("CHECK (s IN ('a', 'c'))"),
      );
      expect(normalise("DEFAULT '--  x' -- note")).toBe("DEFAULT '--  x'");
      expect(normalise("DEFAULT 'it''s' -- note")).toBe("DEFAULT 'it''s'");
    });
  });
});
