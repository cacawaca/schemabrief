// SQLite itself is the judge here: random schemas are loaded into a real database and compared with what we read.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseSql } from '../src/index.js';

const SEED = Number(process.env.SEED ?? Date.now() % 1e9);
const sqlite = await import('node:sqlite').catch(() => null); // not in Node 20

function randomizer(seed) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), state | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (n) => Math.floor(next() * n);
  return { int, pick: (list) => list[int(list.length)], chance: (p) => next() < p };
}

const NAMES = ['id', 'Name', 'user id', 'order', 'группа', 'a"b', 'x-1', 'key', 'check', 'primary', 'a,b', 'c)', "it's", '--no', 'comment'];
const TYPES = ['int', 'integer', 'varchar(20)', 'text', 'numeric(10, 2)', 'double precision', 'timestamp', ''];
const DEFAULTS = ['DEFAULT 5', "DEFAULT 'a, b); --'", 'DEFAULT (1 + (2))', 'DEFAULT NULL', "DEFAULT 'it''s'", 'DEFAULT -1', 'DEFAULT CURRENT_TIMESTAMP'];

function randomSchema(r) {
  const quote = (name) => {
    if (/^(Name|группа)$/.test(name) && r.chance(0.5)) return name;
    const style = r.int(3);
    return style === 0 ? `"${name.replaceAll('"', '""')}"` : style === 1 ? `\`${name}\`` : `[${name}]`;
  };
  const space = () => r.pick([' ', '\n  ', ' /* , ) */ ', ' -- it\'s, (\n']);
  const tables = [];
  const statements = [];
  for (let t = 0; t < 1 + r.int(4); t++) {
    const table = { name: `t${t} ${r.pick(NAMES)}`, columns: [...new Set(Array.from({ length: 1 + r.int(6) }, () => r.pick(NAMES)))] };
    tables.push(table);
    const composite = r.chance(0.3);
    const parts = table.columns.map((name, i) => {
      const options = [];
      if (!i && !composite) options.push('PRIMARY KEY');
      if (r.chance(0.4)) options.push('NOT NULL');
      if (r.chance(0.2)) options.push('UNIQUE');
      if (r.chance(0.3)) options.push(r.pick(DEFAULTS));
      if (r.chance(0.2)) { const to = r.pick(tables); options.push(`CONSTRAINT fk REFERENCES ${quote(to.name)} (${quote(r.pick(to.columns))}) ON DELETE CASCADE`); }
      // A random order of options, because SQL allows it.
      return [quote(name), r.pick(TYPES), ...options.sort(() => r.int(3) - 1)].filter(Boolean).join(space());
    });
    if (composite) parts.push(`PRIMARY KEY (${table.columns.map(quote).join(', ')})`);
    if (r.chance(0.3)) { const to = r.pick(tables); parts.push(`${r.chance(0.5) ? 'CONSTRAINT [c 1] ' : ''}FOREIGN KEY (${quote(r.pick(table.columns))}) REFERENCES ${quote(to.name)} (${quote(r.pick(to.columns))})`); }
    statements.push(`CREATE TABLE ${r.chance(0.3) ? 'IF NOT EXISTS ' : ''}${quote(table.name)} (${parts.join(`,${space()}`)});`);
  }
  return statements.join(space());
}

test('agrees with SQLite about columns, keys and references', { skip: !sqlite && 'needs node:sqlite' }, () => {
  const r = randomizer(SEED);
  for (let i = 0; i < 400; i++) {
    const sql = randomSchema(r);
    const info = `SEED=${SEED}\n${sql}`;
    const db = new sqlite.DatabaseSync(':memory:');
    db.exec(sql);
    const schema = parseSql(sql);
    assert.deepEqual(schema.warnings, [], info);
    const names = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((row) => row.name);
    assert.deepEqual(schema.tables.map((t) => t.display), names, info);
    for (const table of schema.tables) {
      const quoted = `"${table.display.replaceAll('"', '""')}"`;
      const columns = db.prepare(`PRAGMA table_info(${quoted})`).all();
      assert.deepEqual(table.columns.map((c) => c.name), columns.map((c) => c.name), info);
      assert.deepEqual(table.columns.map((c) => !c.nullable), columns.map((c) => Boolean(c.notnull || c.pk)), info);
      assert.deepEqual(table.columns.map((c) => c.type), columns.map((c) => c.type.toLowerCase().replace('integer', 'int').replace(', ', ',').replace('double precision', 'double')), info);
      assert.deepEqual(table.primaryKey, columns.filter((c) => c.pk).sort((a, b) => a.pk - b.pk).map((c) => c.name), info);
      // SQLite allows two references on one column, a brief schema shows the last one.
      const expected = new Map(db.prepare(`PRAGMA foreign_key_list(${quoted})`).all().sort((a, b) => b.id - a.id).map((f) => [f.from, `${f.table}.${f.to}`]));
      const got = new Map(schema.relations().filter((rel) => rel.from === table).map((rel) => [rel.columns[0], `${rel.toName}.${rel.toColumns[0]}`]));
      assert.deepEqual([...got].sort(), [...expected].sort(), info);
    }
    db.close();
  }
});
