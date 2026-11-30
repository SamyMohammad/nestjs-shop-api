// Fails when a migration contains a statement that breaks the release that is still running:
// during a deploy the old code and the new schema meet (expand first, contract in a later release).
//
//   node scripts/check-migrations.mjs [migrations directory]
//
// A contract step is allowed when its file says why:   -- contract-approved: <reason>
import { readdirSync, readFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const APPROVAL = /^--\s*contract-approved:\s*(\S.*?)\s*$/;

// Blanks out comments, string literals and quoted names, so that only SQL keywords can match.
// Line breaks are kept for the line numbers. Dollar-quoted bodies are deliberately kept: a DO
// block runs what is inside it.
function strip(sql) {
  let code = '';
  let approval;
  const blank = (text) => text.replace(/[^\n]/g, ' ');
  // One token per match: line comment, start of a block comment, E'...' string (backslash
  // escapes), '...' string, "quoted name". Everything between two tokens is code.
  const token =
    /(--[^\n]*)|(\/\*)|(\b[eE]'(?:\\[\s\S]|''|[^'\\])*(?:'|$))|('(?:''|[^'])*(?:'|$))|("(?:""|[^"])*(?:"|$))/g;
  let end = 0;
  for (let match = token.exec(sql); match; match = token.exec(sql)) {
    const [text, lineComment, blockStart, , , quotedName] = match;
    code += sql.slice(end, match.index);
    if (blockStart) {
      // Postgres block comments nest.
      let depth = 1;
      const marks = /\/\*|\*\//g;
      marks.lastIndex = token.lastIndex;
      let mark;
      while (depth > 0 && (mark = marks.exec(sql))) depth += mark[0] === '/*' ? 1 : -1;
      const close = depth === 0 ? marks.lastIndex : sql.length;
      code += blank(sql.slice(match.index, close));
      token.lastIndex = close;
    } else if (lineComment) {
      approval ??= APPROVAL.exec(lineComment.trimEnd())?.[1];
      code += blank(text);
    } else if (quotedName) {
      // Still a name, but never a keyword.
      code += `_q_${blank(text).replace(/ /g, '')}`;
    } else {
      code += `''${blank(text).replace(/ /g, '')}`;
    }
    end = token.lastIndex;
  }
  return { code: code + sql.slice(end), approval };
}

// Rules that apply to any statement.
const ANYWHERE = [
  ['DROP TABLE', /\bDROP\s+TABLE\b/gi],
  ['RENAME', /\bRENAME\b/gi],
  ['SET NOT NULL', /\bSET\s+NOT\s+NULL\b/gi],
  ['TRUNCATE', /\bTRUNCATE\b/gi],
];

// Rules for the clauses of ALTER TABLE.
const IN_ALTER_TABLE = [
  // The word COLUMN is optional, so every DROP counts unless it drops something else.
  ['DROP COLUMN', /\bDROP\s+(?!(?:CONSTRAINT|DEFAULT|NOT\s+NULL|EXPRESSION|IDENTITY)\b)/gi],
  ['ALTER COLUMN TYPE', /\bALTER\s+(?:COLUMN\s+)?(?!TABLE\b)[\w$]+\s+(?:SET\s+DATA\s+)?TYPE\b/gi],
];

export function checkSql(sql) {
  const { code, approval } = strip(sql);
  const found = [];
  const search = (rules, text, offset) => {
    for (const [rule, pattern] of rules) {
      for (const match of text.matchAll(pattern)) found.push({ rule, index: offset + match.index });
    }
  };

  search(ANYWHERE, code, 0);
  // Each ALTER TABLE up to the end of its statement.
  for (const statement of code.matchAll(/\bALTER\s+TABLE\b[^;]*/gi)) {
    search(IN_ALTER_TABLE, statement[0], statement.index);
  }

  const violations = found
    .sort((a, b) => a.index - b.index)
    .map(({ rule, index }) => ({ rule, line: code.slice(0, index).split('\n').length }));
  return { violations, approval };
}

function main(directory) {
  let files;
  try {
    files = readdirSync(directory, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => join(directory, entry.name, 'migration.sql'))
      .sort();
  } catch (error) {
    console.error(`cannot read ${directory}: ${error.message}`);
    return 1;
  }
  if (files.length === 0) {
    console.error(`no migrations found in ${directory}`);
    return 1;
  }

  let failures = 0;
  for (const file of files) {
    const name = `${basename(resolve(file, '..'))}/migration.sql`;
    const { violations, approval } = checkSql(readFileSync(file, 'utf8'));
    if (violations.length === 0) continue;
    if (approval) {
      console.log(`${name} approved: ${approval}`);
      continue;
    }
    for (const { rule, line } of violations) console.error(`${name}:${line} ${rule}`);
    failures += violations.length;
  }

  if (failures > 0) {
    console.error(
      `${failures} destructive statement(s). Ship it as a later contract step, and add ` +
        '"-- contract-approved: <reason>" to that migration file.',
    );
    return 1;
  }
  console.log(`${files.length} migration(s) checked: no unapproved destructive statements.`);
  return 0;
}

// Run as a command, not when a test imports it.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const defaultDirectory = fileURLToPath(new URL('../prisma/migrations', import.meta.url));
  process.exitCode = main(process.argv[2] ?? defaultDirectory);
}
