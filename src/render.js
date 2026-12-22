const quoteName = (name) => (/^[\p{L}_][\p{L}\p{N}_$.]*$/u.test(name) ? name : `"${name}"`);
const INTEGER_KEY = /^(?:(?:small|medium|big|tiny)?int|(?:small|big)?serial|int[248]|serial[248]|number|)(?: unsigned)?(?: identity)?$/;
const list = (names) => names.map(quoteName).join(', ');

/** One line per table: users(id pk, email text unique, team_id? -> teams.id) */
export function compact(schema, { tables = schema.tables, comments = false } = {}) {
  const relations = schema.relations();
  const lines = tables.map((table) => renderTable(table, relations.filter((r) => r.from === table), comments));
  const types = new Set(tables.flatMap((t) => t.columns.map((c) => c.type.replace(/\[\]$/, '').toLowerCase())));
  for (const [name, values] of schema.enums) if (types.has(name.toLowerCase())) lines.push(`enum ${quoteName(name)}: ${values.join(' | ')}`);
  if (tables === schema.tables && schema.views.length) lines.push(`views (columns not analysed): ${schema.views.map(quoteName).join(', ')}`);
  return lines.join('\n');
}

function renderTable(table, relations, comments) {
  const single = new Map(relations.filter((r) => r.columns.length === 1).map((r) => [r.columns[0], r]));
  const parts = table.columns.map((c) => renderColumn(c, table, single.get(c.name), comments));
  if (table.primaryKey.length > 1) parts.push(`pk(${list(table.primaryKey)})`);
  for (const columns of table.uniques) parts.push(`unique(${list(columns)})`);
  for (const r of relations) if (r.columns.length > 1) parts.push(`(${list(r.columns)}) -> ${target(r)}`);
  const note = [table.note, comments && table.comment && oneLine(table.comment)].filter(Boolean).join('; ');
  return `${quoteName(table.display)}(${parts.join(', ')})${note ? ` -- ${note}` : ''}`;
}

function renderColumn(column, table, relation, comments) {
  const isKey = table.primaryKey.length === 1 && table.primaryKey[0] === column.name;
  const words = [quoteName(column.name) + (column.nullable ? '?' : '')];
  if (column.values) {
    const values = column.values.map((v) => (/^[\p{L}\p{N}_.:-]+$/u.test(v) ? v : `'${v}'`)).join('|');
    words.push(column.isSet ? `set(${values})` : values);
  // A reference has the type of its target, and an integer key goes without saying.
  } else if (column.type && !(relation?.to) && !(isKey && INTEGER_KEY.test(column.type))) words.push(column.type);
  if (isKey) words.push('pk');
  else if (column.unique) words.push('unique');
  if (column.generated) words.push('generated');
  if (relation) words.push(`-> ${target(relation)}`);
  if (comments && column.comment) words.push(`/* ${oneLine(column.comment)} */`);
  return words.join(' ');
}

function target({ toName, toColumns }) {
  if (!toColumns) return quoteName(toName);
  return toColumns.length === 1 ? `${quoteName(toName)}.${quoteName(toColumns[0])}` : `${quoteName(toName)}(${list(toColumns)})`;
}

const oneLine = (text) => text.replace(/\s+/g, ' ').replaceAll('*/', '* /').trim();

/** Mermaid erDiagram. Its grammar allows few characters in types and attribute names, so those are simplified. */
export function mermaid(schema, { tables = schema.tables } = {}) {
  const word = (text, fallback) => text.replace(/[^\p{L}\p{N}_]+/gu, '_').replace(/^_+(?=\p{L})|_+$/gu, '').replace(/^(?=\p{N})/u, '_') || fallback;
  const entity = (name) => `"${name.replaceAll('"', "'")}"`;
  const relations = schema.relations().filter((r) => tables.includes(r.from) && r.to && tables.includes(r.to));
  const lines = ['erDiagram'];
  for (const table of tables) {
    const foreign = new Set(table.foreignKeys.flatMap((fk) => fk.columns));
    lines.push(`  ${entity(table.display)} {`);
    for (const c of table.columns) {
      const keys = [table.primaryKey.includes(c.name) && 'PK', foreign.has(c.name) && 'FK', c.unique && 'UK'].filter(Boolean).join(', ');
      lines.push(`    ${word(c.values ? 'enum' : c.type.replace(/\(.*?\)/g, '').replace(/\[\]/g, '_array'), 'any')} ${word(c.name, 'column')}${keys ? ` ${keys}` : ''}`);
    }
    lines.push('  }');
  }
  for (const { from, to, columns } of relations) {
    const own = columns.map((name) => from.column(name));
    const optional = own.some((c) => c?.nullable);
    const isUnique = columns.length === 1 ? own[0]?.unique || (from.primaryKey.length === 1 && from.primaryKey[0] === columns[0]) : from.primaryKey.join() === columns.join();
    lines.push(`  ${entity(to.display)} ${optional ? '|o' : '||'}--${isUnique ? 'o|' : 'o{'} ${entity(from.display)} : ${entity(columns.join(', '))}`);
  }
  return lines.join('\n');
}

export function toPlain(schema, { tables = schema.tables } = {}) {
  const relations = schema.relations();
  return {
    tables: tables.map((t) => ({
      name: t.display,
      columns: t.columns.map(({ name, type, nullable, unique, generated, values, isSet, comment }) => ({ name, type, nullable, unique, generated, values, isSet, comment })),
      primaryKey: t.primaryKey,
      uniques: t.uniques,
      foreignKeys: relations.filter((r) => r.from === t).map((r) => ({ columns: r.columns, table: r.toName, references: r.toColumns, known: Boolean(r.to) })),
      comment: t.comment,
      note: t.note,
    })),
    enums: Object.fromEntries(schema.enums),
    views: schema.views,
    warnings: schema.warnings,
  };
}
