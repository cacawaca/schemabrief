const DEFAULT_SCHEMAS = new Set(['public', 'dbo', 'main']);
const same = (a, b) => a?.toLowerCase() === b?.toLowerCase();

export class Table {
  constructor(name) {
    this.name = name; // ['public', 'users']
    this.columns = [];
    this.primaryKey = [];
    this.uniques = [];
    this.foreignKeys = []; // { columns, ref: { table: string[], columns: string[] | null } }
    this.comment = null;
    this.note = null;
  }

  get display() { return this.name.filter((part, i) => i === this.name.length - 1 || !DEFAULT_SCHEMAS.has(part.toLowerCase())).join('.'); }

  column(name) { return this.columns.find((c) => c.name === name) ?? this.columns.find((c) => same(c.name, name)); }

  addColumn(name) {
    const existing = this.column(name);
    if (existing) return existing; // ADD COLUMN IF NOT EXISTS
    const column = { name, type: '', nullable: true, unique: false, generated: false, values: null, isSet: false, comment: null };
    this.columns.push(column);
    return column;
  }

  // Constraints may spell a column in another case than its definition.
  #names(columns) { return columns.map((name) => this.column(name)?.name ?? name); }

  setPrimaryKey(columns) {
    this.primaryKey = this.#names(columns);
    for (const name of this.primaryKey) { const c = this.column(name); if (c) c.nullable = false; }
  }

  addUnique(columns) {
    const names = this.#names(columns);
    if (names.length === 1 && this.column(names[0])) this.column(names[0]).unique = true;
    else if (!this.uniques.some((u) => u.join('\0') === names.join('\0'))) this.uniques.push(names);
  }

  addForeignKey(columns, ref) {
    if (!ref) return;
    const names = this.#names(columns);
    this.foreignKeys = this.foreignKeys.filter((fk) => fk.columns.join('\0') !== names.join('\0'));
    this.foreignKeys.push({ columns: names, ref });
  }

  dropColumn(name) {
    const column = this.column(name);
    if (!column) return;
    this.columns.splice(this.columns.indexOf(column), 1);
    this.primaryKey = this.primaryKey.filter((n) => n !== column.name);
    this.uniques = this.uniques.filter((u) => !u.includes(column.name));
    this.foreignKeys = this.foreignKeys.filter((fk) => !fk.columns.includes(column.name));
  }

  renameColumn(column, to) {
    const swap = (names) => names.map((n) => (n === column.name ? to : n));
    this.primaryKey = swap(this.primaryKey);
    this.uniques = this.uniques.map(swap);
    for (const fk of this.foreignKeys) fk.columns = swap(fk.columns);
    column.name = to;
  }
}

export class Schema {
  #byName = new Map(); // lower-case name without schema -> tables; large dumps look tables up thousands of times

  constructor() {
    this.tables = [];
    this.enums = new Map();
    this.views = [];
    this.partitions = 0;
    this.warnings = [];
  }

  /** Find a table by its name parts. A missing schema name matches when only one table has that name. */
  table(name, exact = false) {
    if (!name?.at(-1)) return null;
    const candidates = this.#byName.get(name.at(-1).toLowerCase()) ?? [];
    const schemaOf = (parts) => (parts.length > 1 ? parts.at(-2).toLowerCase() : null);
    const wanted = schemaOf(name);
    const isDefault = (s) => s === null || DEFAULT_SCHEMAS.has(s);
    const found = candidates.filter((t) => schemaOf(t.name) === wanted || (isDefault(schemaOf(t.name)) && isDefault(wanted)));
    if (found.length) return found.find((t) => t.name.at(-1) === name.at(-1)) ?? found[0];
    return !exact && candidates.length === 1 && (wanted === null || schemaOf(candidates[0].name) === null) ? candidates[0] : null;
  }

  display(name) { return this.table(name)?.display ?? new Table(name ?? ['?']).display; }

  addTable(name) {
    const table = new Table(name);
    const existing = this.table(name, true);
    if (existing) { this.tables[this.tables.indexOf(existing)] = table; this.#unindex(existing); } else this.tables.push(table);
    this.#index(table);
    return table;
  }

  #index(table) {
    const key = table.name.at(-1).toLowerCase();
    this.#byName.set(key, [...(this.#byName.get(key) ?? []), table]);
  }

  #unindex(table) {
    const key = table.name.at(-1).toLowerCase();
    this.#byName.set(key, this.#byName.get(key).filter((t) => t !== table));
  }

  dropTable(name) {
    const table = this.table(name, true);
    if (!table) return;
    this.tables.splice(this.tables.indexOf(table), 1);
    this.#unindex(table);
  }

  dropPartition(name) {
    const table = this.table(name);
    if (table) { this.partitions++; this.dropTable(table.name); }
    return null;
  }

  renameTable(from, to) {
    const table = this.table(from);
    if (!table || !to?.at(-1)) return;
    for (const other of this.tables) for (const { ref } of other.foreignKeys) if (this.table(ref.table) === table) ref.table = to;
    this.#unindex(table);
    table.name = to;
    this.#index(table);
  }

  renameColumn(table, from, to) {
    const column = table.column(from);
    if (!column) return;
    for (const other of this.tables) {
      for (const { ref } of other.foreignKeys) if (ref.columns && this.table(ref.table) === table) ref.columns = ref.columns.map((n) => (same(n, from) ? to : n));
    }
    table.renameColumn(column, to);
  }

  addEnum(name, values) { this.enums.set(new Table(name).display, values); }

  addView(name) { if (name) this.views.push(new Table(name).display); }

  /** Every foreign key with both ends resolved; `REFERENCES teams` means the primary key of teams. */
  relations() {
    return this.tables.flatMap((from) => from.foreignKeys.map(({ columns, ref }) => {
      const to = this.table(ref.table);
      const target = ref.columns?.map((n) => to?.column(n)?.name ?? n) ?? (to?.primaryKey.length === columns.length ? to.primaryKey : null);
      return { from, columns, to, toName: this.display(ref.table), toColumns: target };
    }));
  }

  /** A smaller schema with the named tables, and with their direct foreign key neighbours if asked. */
  select(names, withRelated = false) {
    const chosen = new Set(names.map((name) => {
      const table = this.table(name.split('.'));
      if (!table) throw new UnknownTable(name, this.tables.map((t) => t.display));
      return table;
    }));
    if (withRelated) {
      const seeds = new Set(chosen);
      for (const { from, to } of this.relations()) {
        if (seeds.has(from) && to) chosen.add(to);
        if (to && seeds.has(to)) chosen.add(from);
      }
    }
    return this.tables.filter((t) => chosen.has(t));
  }
}

export class UnknownTable extends Error {
  constructor(name, all) {
    const wanted = name.toLowerCase();
    const near = all.filter((t) => t.toLowerCase().includes(wanted) || wanted.includes(t.toLowerCase())).slice(0, 5);
    super(`No table "${name}". ${near.length ? `Similar: ${near.join(', ')}` : `There are ${all.length} tables${all.length <= 20 ? `: ${all.join(', ')}` : ''}`}`);
    this.name = 'UnknownTable';
  }
}
