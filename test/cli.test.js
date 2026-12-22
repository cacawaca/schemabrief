import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const BIN = fileURLToPath(new URL('../bin/schemabrief.js', import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'schemabrief-'));
after(() => rmSync(dir, { recursive: true, force: true }));
const run = (args, input = '') => spawnSync(process.execPath, [BIN, ...args], { input, encoding: 'utf8' });

test('exit codes', () => {
  const sql = 'CREATE TABLE users (id int PRIMARY KEY);';
  assert.equal(run(['--help']).status, 0);
  assert.match(run(['--version']).stdout, /^\d+\.\d+\.\d+\n$/);
  for (const args of [[], ['--nope'], ['-', '-r'], ['-', '--json', '--mermaid'], ['-', '-t', 'nope']]) assert.equal(run(args, sql).status, 2, args.join(' '));
  const missing = run([join(dir, 'missing.sql')]);
  assert.equal(missing.status, 2);
  assert.match(missing.stderr, /^Cannot read .*missing\.sql: no such file\n$/);
  assert.equal(run(['-'], 'SELECT 1;').status, 1);
  assert.equal(run(['-'], `${sql} CREATE TABLE b (5 = 5);`).status, 1);
  assert.deepEqual([run(['-'], sql).status, run(['-'], sql).stdout], [0, 'users(id pk)\n']);
});

test('a folder of migrations: natural order, no down files, no node_modules', () => {
  const folder = join(dir, 'миграции');
  mkdirSync(join(folder, 'node_modules'), { recursive: true });
  writeFileSync(join(folder, '10_add.up.sql'), 'ALTER TABLE users ADD COLUMN email text;');
  writeFileSync(join(folder, '10_add.down.sql'), 'DROP TABLE users;');
  writeFileSync(join(folder, '2_users.sql'), Buffer.from('\ufeffCREATE TABLE users (id int PRIMARY KEY);\r\nGO\r\n', 'utf16le'));
  writeFileSync(join(folder, 'node_modules', 'x.sql'), 'CREATE TABLE no (id int);');
  assert.equal(run([folder]).stdout, 'users(id pk, email? text)\n');
});
