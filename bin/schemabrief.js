#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { UnknownTable, compact, decode, mermaid, parseSql, readSources, toPlain } from '../src/index.js';

const USAGE = `schemabrief - a database schema in as few tokens as possible

Usage:
  schemabrief <file.sql | folder> ...   read SQL scripts in the given order; folders in natural file order
  schemabrief -                         read stdin, for example from pg_dump --schema-only

Options:
  -t, --tables <a,b>    only these tables
  -r, --with-related    with --tables: also the tables linked to them by a foreign key
  -c, --comments        include table and column comments
  --mermaid             print a Mermaid ER diagram
  --json                machine-readable output
  -q, --quiet           no size summary on stderr
  -v, --version, -h, --help

Reading the result: "?" after a name means NULL is allowed, "->" is a foreign key (the column has the type
of its target), a|b|c are the allowed values, and an integer primary key is just "pk".

Exit codes: 0 ok, 1 no tables found or some could not be read, 2 bad usage, unknown table or unreadable file.
`;

class UsageError extends Error {}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      tables: { type: 'string', short: 't', multiple: true, default: [] }, 'with-related': { type: 'boolean', short: 'r' }, comments: { type: 'boolean', short: 'c' },
      mermaid: { type: 'boolean' }, json: { type: 'boolean' }, quiet: { type: 'boolean', short: 'q' },
      help: { type: 'boolean', short: 'h' }, version: { type: 'boolean', short: 'v' },
    },
  });
  if (values.version) { console.log(JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version); return 0; }
  if (values.help) { process.stdout.write(USAGE); return 0; }
  if (!positionals.length) throw new UsageError('Give a .sql file, a folder, or - for stdin.');
  if (values.mermaid && values.json) throw new UsageError('--mermaid and --json exclude each other.');
  const names = values.tables.join(',').split(',').map((s) => s.trim()).filter(Boolean);
  if (values['with-related'] && !names.length) throw new UsageError('--with-related needs --tables.');

  const sources = [];
  for (const path of positionals) sources.push(...(path === '-' ? [{ name: 'stdin', text: await readStdin() }] : readSources(path)));
  const schema = parseSql(sources);
  for (const warning of schema.warnings) console.error(`Warning: ${warning}`);
  if (!schema.tables.length) { console.error('No CREATE TABLE statements found.'); return 1; }

  const tables = names.length ? schema.select(names, values['with-related']) : schema.tables;
  const options = { tables, comments: values.comments };
  const output = values.json ? JSON.stringify(toPlain(schema, options), null, 2) : values.mermaid ? mermaid(schema, options) : compact(schema, options);
  process.stdout.write(`${output}\n`);
  if (!values.quiet) summarize(schema, tables, sources, output);
  return schema.warnings.length ? 1 : 0;
}

function summarize(schema, tables, sources, output) {
  const n = (x) => x.toLocaleString('en-US');
  const tokens = (bytes) => `~${n(Math.ceil(bytes / 4))}`;
  const before = sources.reduce((sum, s) => sum + Buffer.byteLength(s.text), 0);
  const count = tables.length === schema.tables.length ? n(tables.length) : `${n(tables.length)} of ${n(schema.tables.length)}`;
  const partitions = schema.partitions ? `, ${n(schema.partitions)} partitions left out` : '';
  console.error(`${count} table${schema.tables.length === 1 ? '' : 's'}${partitions}: ${tokens(before)} tokens -> ${tokens(Buffer.byteLength(output))} (estimate: bytes / 4)`);
}

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return decode(Buffer.concat(chunks));
}

process.stdout.on('error', (error) => { if (error.code === 'EPIPE') process.exit(0); throw error; });

try {
  process.exitCode = await main();
} catch (error) {
  if (error.code?.startsWith('ERR_PARSE_ARGS') || error instanceof UsageError) console.error(`${error.message}\n\n${USAGE}`);
  else if (error instanceof UnknownTable) console.error(error.message);
  else if (error.syscall) console.error(`Cannot read ${error.path ?? 'stdin'}: ${error.code === 'ENOENT' ? 'no such file' : error.code}`);
  else console.error(error);
  process.exitCode = 2;
}
