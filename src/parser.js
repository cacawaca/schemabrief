import { Lexer } from './lexer.js';
import { Cursor, splitByComma } from './cursor.js';
import { Schema } from './schema.js';

// Words that end the type of a column.
const AFTER_TYPE = new Set(['CONSTRAINT', 'NOT', 'NULL', 'DEFAULT', 'PRIMARY', 'UNIQUE', 'REFERENCES', 'CHECK', 'COLLATE', 'GENERATED', 'AS',
  'IDENTITY', 'AUTO_INCREMENT', 'AUTOINCREMENT', 'COMMENT', 'ON', 'KEY', 'CHARSET', 'ENCODE', 'STORAGE', 'COMPRESSION', 'ROWGUIDCOL', 'SPARSE',
  'INVISIBLE', 'VISIBLE', 'VIRTUAL', 'STORED', 'PERSISTED', 'SRID', 'FOREIGN', 'FIRST', 'AFTER', 'DEFERRABLE', 'INITIALLY', 'ENABLE', 'DISABLE', 'USING', 'OPTIONS', 'MASKED', 'HIDDEN']);
const TABLE_CONSTRAINT = new Set(['CONSTRAINT', 'PRIMARY', 'UNIQUE', 'FOREIGN', 'CHECK', 'EXCLUDE', 'INDEX', 'KEY', 'FULLTEXT', 'SPATIAL', 'LIKE', 'PERIOD']);

/**
 * Read one or more SQL scripts in order and return the schema they end up with.
 * @param {string | { name: string, text: string }[]} sources
 * @returns {Schema}
 */
export function parseSql(sources) {
  const schema = new Schema();
  for (const { name, text } of typeof sources === 'string' ? [{ name: 'input', text: sources }] : sources) {
    const lexer = new Lexer(withoutDownMigrations(text));
    for (let tokens = lexer.statement(); tokens; tokens = lexer.statement()) {
      if (!tokens.length) continue;
      try {
        parseStatement(new Cursor(tokens), schema);
      } catch (error) {
        if (!(error instanceof SqlProblem)) throw error;
        schema.warnings.push(`${name}:${tokens[0].line}: ${error.message}`);
      }
    }
  }
  return schema;
}

class SqlProblem extends Error {}

// goose, dbmate and sql-migrate keep the way back in the same file. It would undo everything.
function withoutDownMigrations(text) {
  return text.replace(/^--[ \t]*(?:\+goose Down|\+migrate Down|migrate:down)\b[^]*?(?=^--[ \t]*(?:\+goose Up|\+migrate Up|migrate:up)\b|$(?![^]))/gim, (s) => s.replace(/[^\n]+/g, ''));
}

function parseStatement(c, schema) {
  if (c.take('CREATE')) return parseCreate(c, schema);
  if (c.take('ALTER', 'TABLE')) return parseAlter(c, schema);
  if (c.take('COMMENT', 'ON')) return parseComment(c, schema);
  if (c.take('DROP', 'TABLE')) {
    c.take('IF', 'EXISTS');
    for (const part of splitByComma(c.tokens.slice(c.i))) schema.dropTable(new Cursor(part).name());
    return undefined;
  }
  if (c.take('EXEC', 'SP_RENAME') || c.take('RENAME', 'TABLE')) return renameTables(c, schema);
  return undefined;
}

// MySQL: RENAME TABLE a TO b, c TO d. (SQL Server's sp_rename takes strings and is left alone.)
function renameTables(c, schema) {
  for (const part of splitByComma(c.tokens.slice(c.i))) {
    const p = new Cursor(part);
    const from = p.name();
    if (from && p.take('TO')) schema.renameTable(from, p.name());
  }
}

function parseCreate(c, schema) {
  c.take('OR', 'REPLACE');
  c.take('OR', 'ALTER');
  while (c.takeAny('GLOBAL', 'LOCAL', 'TEMP', 'TEMPORARY', 'UNLOGGED', 'EXTERNAL', 'FOREIGN', 'VIRTUAL', 'MATERIALIZED', 'RECURSIVE'));
  if (c.take('TABLE')) return parseCreateTable(c, schema);
  if (c.take('TYPE') || c.take('DOMAIN')) return parseCreateType(c, schema);
  if (c.tokens.slice(1, 14).some((t) => t.up === 'INDEX')) return parseCreateIndex(c, schema);
  const view = c.tokens.slice(0, 14).findIndex((t) => t.up === 'VIEW');
  if (view > 0 && !c.tokens.slice(1, view).some((t) => ['TRIGGER', 'FUNCTION', 'PROCEDURE'].includes(t.up))) {
    c.i = view + 1;
    c.take('IF', 'NOT', 'EXISTS');
    schema.addView(c.name());
  }
  return undefined;
}

function parseCreateType(c, schema) {
  const name = c.name();
  if (!name || !c.take('AS', 'ENUM')) return;
  schema.addEnum(name, (c.group() ?? []).filter((t) => t.type === 'string').map((t) => t.text));
}

function parseCreateIndex(c, schema) {
  const unique = c.tokens.slice(1, 4).some((t) => t.up === 'UNIQUE');
  const on = c.tokens.findIndex((t) => t.up === 'ON');
  if (!unique || on < 0) return;
  c.i = on + 1;
  c.take('ONLY');
  const table = schema.table(c.name());
  if (c.take('USING')) c.skip();
  const columns = plainColumns(c.group());
  // A partial index does not make the column unique, and neither does one on an expression.
  if (table && columns && !c.tokens.slice(c.i).some((t) => t.up === 'WHERE')) table.addUnique(columns);
}

function parseCreateTable(c, schema) {
  c.take('IF', 'NOT', 'EXISTS');
  const name = c.name();
  if (!name) throw new SqlProblem('CREATE TABLE without a readable name');
  if (/^[#@]/.test(name.at(-1))) return; // temporary table inside a script
  if (c.take('PARTITION', 'OF')) { schema.partitions++; return; }
  if (c.take('USING')) { schema.addTable(name).note = 'virtual table'; return; }
  if (schema.table(name, true) && c.tokens.slice(0, 8).some((t, i, all) => t.up === 'IF' && all[i + 1]?.up === 'NOT')) return;
  const table = schema.addTable(name);
  if (c.up() === 'LIKE') { copyColumns(c, table, schema); return; } // MySQL: CREATE TABLE a LIKE b
  const body = c.group();
  if (!body || ['SELECT', 'WITH'].includes(body[0]?.up)) { table.note = 'columns come from a query'; return; }
  for (const part of splitByComma(body)) {
    const item = new Cursor(part);
    if (isTableConstraint(item)) parseTableConstraint(item, table, schema);
    else parseColumn(item, table);
  }
  if (!table.columns.length) table.note = 'no columns found';
  parseTableOptions(c, table, schema);
}

function parseTableOptions(c, table, schema) {
  for (; !c.done; c.skip()) {
    if (c.take('INHERITS')) table.note = `inherits ${splitByComma(c.group() ?? []).map((p) => schema.display(new Cursor(p).name())).join(', ')}`;
    if (c.up() === 'COMMENT') {
      const value = c.peek(1)?.up === '=' ? c.peek(2) : c.peek(1);
      if (value?.type === 'string') table.comment = value.text;
    }
  }
}

function copyColumns(c, table, schema) {
  c.take('LIKE');
  const source = schema.table(c.name());
  if (source) table.columns.push(...source.columns.map((col) => ({ ...col, pk: false, unique: false, ref: null })));
}

// KEY and CHECK can also be column names; quotes or a following type tell them apart.
function isTableConstraint(c) {
  if (c.peek()?.type !== 'word' || !TABLE_CONSTRAINT.has(c.up())) return false;
  if (['CONSTRAINT', 'PRIMARY', 'FOREIGN', 'EXCLUDE', 'LIKE'].includes(c.up())) return true;
  const next = c.peek(1);
  if (c.up() === 'PERIOD') return next?.up === 'FOR';
  if (c.up() === 'CHECK' || c.up() === 'UNIQUE') return true;
  // `KEY idx_name (cols)` or `INDEX (cols)`, but not `key varchar(20)` or `index int`.
  if (next?.up === '(') return true;
  if (!c.tokens.some((t) => t.up === '(')) return false;
  const inside = new Cursor(c.tokens.slice(c.tokens.findIndex((t) => t.up === '('))).group();
  return inside[0]?.type !== 'number' && inside[0]?.type !== 'string';
}

function parseTableConstraint(c, table, schema) {
  if (c.take('CONSTRAINT')) {
    if (!['PRIMARY', 'UNIQUE', 'FOREIGN', 'CHECK', 'EXCLUDE'].includes(c.up()) || c.peek(1)?.up === 'PRIMARY') c.name();
  }
  if (c.take('LIKE')) { c.i--; copyColumns(c, table, schema); return; }
  if (c.take('PRIMARY', 'KEY')) {
    const columns = firstColumnGroup(c);
    if (columns) table.setPrimaryKey(columns);
  } else if (c.take('UNIQUE')) {
    const columns = firstColumnGroup(c);
    if (columns) table.addUnique(columns);
  } else if (c.take('FOREIGN', 'KEY')) {
    if (c.isName()) c.name(); // MySQL: FOREIGN KEY index_name (cols)
    const columns = plainColumns(c.group());
    if (c.take('REFERENCES') && columns) table.addForeignKey(columns, reference(c));
  } else if (c.take('CHECK')) applyCheck(c.group(), table);
}

// Skips what may stand before the list: KEY, an index name, CLUSTERED, USING BTREE, NULLS NOT DISTINCT.
function firstColumnGroup(c) {
  while (!c.done && c.up() !== '(') c.i++;
  return plainColumns(c.group());
}

function reference(c) {
  const table = c.name();
  if (!table) return null;
  return { table, columns: c.up() === '(' ? plainColumns(c.group()) : null };
}

// Column names from (a, b DESC, c(10)); null when there is an expression.
function plainColumns(tokens) {
  if (!tokens) return null;
  const names = splitByComma(tokens).map((part) => {
    const c = new Cursor(part);
    const name = c.isName() && c.tokens[c.i++].text;
    if (c.up() === '(' && c.peek(1)?.type === 'number') c.group();
    return name && (c.done || c.peek().type === 'word') ? name : null;
  });
  return names.length && names.every(Boolean) ? names : null;
}

function parseColumn(c, table) {
  if (!c.isName()) throw new SqlProblem(`cannot read a column of ${table.display} near "${c.peek().text}"`);
  const column = table.addColumn(c.tokens[c.i++].text);
  column.type = parseType(c, column);
  parseColumnOptions(c, column, table);
  return column;
}

function parseType(c, column) {
  let type = '';
  const start = c.i;
  while (!c.done) {
    const token = c.peek();
    if (token.up === '(') {
      const inside = c.group();
      if (/^(enum|set)$/i.test(type) && inside.every((t) => t.type === 'string' || t.up === ',')) {
        column.values = inside.filter((t) => t.type === 'string').map((t) => t.text);
        column.isSet = /^set$/i.test(type);
      }
      type += `(${inside.map((t) => (t.type === 'string' ? `'${t.text}'` : t.text)).join('')})`;
      continue;
    }
    if (token.type === 'word' && AFTER_TYPE.has(token.up)) break;
    if (token.up === 'CHARACTER' && c.i > start) break; // text CHARACTER SET utf8
    if (token.type === 'punct' && token.up !== '.' && token.up !== '[]') break;
    if (!['word', 'quoted', 'punct', 'number'].includes(token.type)) break;
    const glue = type === '' || token.type === 'punct' || type.endsWith('.') ? '' : ' ';
    type += glue + token.text;
    c.i++;
  }
  return shortType(type);
}

const TYPE_NAMES = [
  [/^character varying|^varying character|^char varying/, 'varchar'], [/^national character varying/, 'nvarchar'], [/^character(?=\(|$)/, 'char'],
  [/^timestamp(\(\d+\))? without time zone/, 'timestamp$1'], [/^timestamp(\(\d+\))? with time zone/, 'timestamptz$1'],
  [/^time(\(\d+\))? without time zone/, 'time$1'], [/^time(\(\d+\))? with time zone/, 'timetz$1'],
  [/^double precision/, 'double'], [/^integer/, 'int'], [/^boolean/, 'bool'],
  // Display width of MySQL integers says nothing about the data, except tinyint(1), which means boolean.
  [/^((?:small|medium|big)?int|tinyint(?!\(1\)))\(\d+\)/, '$1'], [/^(enum|set)\(.*\)$/, '$1'], [/^(pg_catalog|public|sys)\./, ''],
];

function shortType(type) {
  const lower = /^[A-Z\d\s_(),.[\]]+$/i.test(type) ? type.toLowerCase() : type;
  return TYPE_NAMES.reduce((t, [pattern, to]) => t.replace(pattern, to), lower).replace(/ (?=\()/g, '');
}

function parseColumnOptions(c, column, table) {
  while (!c.done) {
    if (c.take('CONSTRAINT')) c.name();
    else if (c.take('NOT', 'NULL')) column.nullable = false;
    else if (c.take('PRIMARY', 'KEY')) table.setPrimaryKey([column.name]);
    else if (c.take('UNIQUE')) { c.take('KEY'); column.unique = true; }
    else if (c.take('REFERENCES')) { const ref = reference(c); if (ref) table.addForeignKey([column.name], ref); }
    else if (c.take('CHECK')) applyCheck(c.group(), table);
    else if (c.take('COMMENT')) { if (c.peek()?.type === 'string') column.comment = c.tokens[c.i++].text; }
    else if (c.take('DEFAULT')) skipDefault(c);
    else if (c.take('ON')) c.i += 2; // ON DELETE CASCADE, ON UPDATE CURRENT_TIMESTAMP, ON CONFLICT IGNORE
    else if (c.take('GENERATED') || c.take('AS')) column.generated = !c.tokens.slice(c.i).some((t) => t.up === 'IDENTITY');
    else if (c.takeAny('IDENTITY', 'AUTO_INCREMENT', 'AUTOINCREMENT')) column.nullable = false;
    else c.skip();
  }
}

// DEFAULT NULL and DEFAULT 'x' must not be read as options of the column.
function skipDefault(c) {
  c.skip();
  while (['(', '::', '[]', '.', '+', '-', '*', '/', '|'].includes(c.up())) {
    const isGroup = c.up() === '(';
    c.skip();
    if (!isGroup && !c.done && c.peek().type !== 'punct') c.skip();
  }
}

/** CHECK (status IN ('a', 'b')) and pg_dump's CHECK (status = ANY (ARRAY['a'::text, ...])) are enums in disguise. */
function applyCheck(tokens, table) {
  if (!tokens || tokens.some((t) => ['OR', 'AND', 'NOT', 'LIKE', '<', '>'].includes(t.up))) return;
  const isList = tokens.some((t) => t.up === 'IN') || (tokens.some((t) => t.up === 'ANY') && tokens.some((t) => t.up === 'ARRAY'));
  const values = tokens.filter((t) => t.type === 'string').map((t) => t.text);
  const first = tokens.find((t) => t.type === 'word' || t.type === 'quoted');
  const column = first && table.column(first.text);
  // After the column only words of the pattern and type names behind :: may appear.
  const known = tokens.every((t, i) => t === first || t.type !== 'word' || ['IN', 'ANY', 'ARRAY'].includes(t.up) || tokens[i - 1]?.up === '::' || t.up === 'VARYING');
  if (isList && values.length && column && known) column.values = values;
}

function parseAlter(c, schema) {
  c.take('IF', 'EXISTS');
  c.take('ONLY');
  const name = c.name();
  const table = schema.table(name);
  if (!table) return; // for example a partition, or a table made elsewhere
  let previous = null;
  for (const part of splitByComma(c.tokens.slice(c.i))) previous = alterAction(new Cursor(part), table, schema, previous);
}

function alterAction(c, table, schema, previous) {
  if (c.take('WITH')) c.i++; // SQL Server: WITH CHECK ADD CONSTRAINT
  if (c.take('ADD')) return addAction(c, table, schema);
  if (c.take('ATTACH', 'PARTITION')) return schema.dropPartition(c.name());
  if (c.take('DROP')) return dropAction(c, table);
  if (c.take('RENAME')) return renameAction(c, table, schema);
  if (c.takeAny('MODIFY', 'CHANGE')) return modifyAction(c, table);
  if (c.take('ALTER')) return alterColumn(c, table);
  // SQL Server: ADD a int, b int. The second part has no ADD of its own.
  if (previous === 'add' && c.isName()) return addAction(c, table, schema);
  return null;
}

function addAction(c, table, schema) {
  if (isTableConstraint(c)) { parseTableConstraint(c, table, schema); return 'add'; }
  c.take('COLUMN');
  c.take('IF', 'NOT', 'EXISTS');
  if (c.up() === '(') {
    for (const part of splitByComma(c.group())) {
      const item = new Cursor(part);
      if (isTableConstraint(item)) parseTableConstraint(item, table, schema);
      else parseColumn(item, table);
    }
    return null;
  }
  if (c.take('DEFAULT') || c.take('PARTITION')) return null; // SQL Server: ADD DEFAULT (0) FOR col
  if (c.isName() && c.tokens.length > c.i) parseColumn(c, table);
  return 'add';
}

function dropAction(c, table) {
  if (c.takeAny('CONSTRAINT', 'INDEX', 'KEY', 'FOREIGN', 'CHECK', 'PARTITION')) return null; // names of constraints are not tracked
  if (c.take('PRIMARY')) { table.setPrimaryKey([]); return null; }
  c.take('COLUMN');
  c.take('IF', 'EXISTS');
  if (c.isName()) table.dropColumn(c.peek().text);
  return null;
}

function renameAction(c, table, schema) {
  if (c.take('TO') || c.take('AS')) schema.renameTable(table.name, [...table.name.slice(0, -1), c.name()?.at(-1)]);
  else if (!c.takeAny('CONSTRAINT', 'INDEX', 'KEY')) {
    c.take('COLUMN');
    const [from] = c.name() ?? [];
    if (c.take('TO') && c.isName()) schema.renameColumn(table, from, c.peek().text);
  }
  return null;
}

function modifyAction(c, table) {
  const isChange = c.tokens[c.i - 1].up === 'CHANGE';
  c.take('COLUMN');
  const old = table.column(c.peek()?.text);
  if (!old) return null;
  if (isChange) { c.i++; table.renameColumn(old, c.peek().text); }
  c.i++;
  Object.assign(old, { nullable: true, values: null, isSet: false, comment: null });
  old.type = parseType(c, old);
  parseColumnOptions(c, old, table);
  if (table.primaryKey.includes(old.name)) old.nullable = false;
  return null;
}

function alterColumn(c, table) {
  if (c.take('CONSTRAINT') || c.take('INDEX')) return null;
  c.take('COLUMN');
  const column = c.isName() && table.column(c.tokens[c.i++].text);
  if (!column) return null;
  if (c.take('SET', 'NOT', 'NULL')) column.nullable = false;
  else if (c.take('DROP', 'NOT', 'NULL')) column.nullable = true;
  else if (c.take('SET', 'DATA', 'TYPE') || c.take('TYPE')) column.type = parseType(c, column);
  else if (!['SET', 'DROP', 'ADD', 'RESTART', 'RESET'].includes(c.up())) { // SQL Server: ALTER COLUMN name nvarchar(50) NOT NULL
    column.type = parseType(c, column);
    column.nullable = !c.take('NOT', 'NULL');
  }
  return null;
}

function parseComment(c, schema) {
  const kind = c.takeAny('TABLE', 'COLUMN');
  const name = kind && c.name();
  if (!name || !c.take('IS') || c.peek()?.type !== 'string') return;
  const { text } = c.peek();
  if (kind === 'TABLE') { const table = schema.table(name); if (table) table.comment = text; return; }
  const column = schema.table(name.slice(0, -1))?.column(name.at(-1));
  if (column) column.comment = text;
}
