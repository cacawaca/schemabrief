# schemabrief

![schemabrief: Your SQL schema in a few lines](docs/cover.svg)

**To write a correct query, an AI needs your tables, columns and keys, not 90 KB of `pg_dump` with sequences, owners and triggers.**

[Русская версия](README.ru.md)

The schema of [Pagila](https://github.com/devrimgunduz/pagila), a PostgreSQL sample database, narrowed to one table and its neighbours:

```console
$ schemabrief pagila-schema.sql --tables inventory --with-related
film(film_id pk, title text, description? text, release_year? year, language_id -> language.language_id, original_language_id? -> language.language_id, rental_duration smallint, rental_rate numeric(4,2), length? smallint, replacement_cost numeric(5,2), rating? mpaa_rating, last_update timestamptz, special_features? text[], fulltext tsvector, length_hours? numeric(4,2) generated)
inventory(inventory_id pk, film_id -> film.film_id, store_id -> store.store_id, last_update timestamptz)
rental(rental_id pk, rental_date timestamptz, inventory_id -> inventory.inventory_id, customer_id -> customer.customer_id, return_date? timestamptz, staff_id -> staff.staff_id, last_update timestamptz, uuid uuid unique, unique(rental_date, inventory_id, customer_id))
store(store_id pk, manager_staff_id int unique, address_id -> address.address_id, last_update timestamptz)
enum mpaa_rating: G | PG | PG-13 | R | NC-17
4 of 16 tables, 55 partitions left out: ~22,461 tokens -> ~227 (estimate: bytes / 4)
```

All 16 tables take about 630 tokens.

## Use

```bash
npx github:cacawaca/schemabrief schema.sql
npx github:cacawaca/schemabrief migrations/
pg_dump --schema-only mydb | npx github:cacawaca/schemabrief -
```

Needs Node.js 20 or newer. No dependencies, no network, no database connection: it only reads SQL text.

How to read the result (worth pasting together with it):

| Notation | Meaning |
| :- | :- |
| `email? text` | the column may be NULL; without `?` it may not |
| `id pk` | integer primary key; other types are written out: `id uuid pk` |
| `team_id -> teams.id` | foreign key; the column has the type of its target |
| `status new\|paid` | allowed values, from an enum or a `CHECK (status IN (...))` |
| `pk(a, b)`, `unique(a, b)` | keys over several columns |

## What it understands

- PostgreSQL, MySQL, SQLite and SQL Server scripts, including `pg_dump`, `mysqldump` and Management Studio exports (UTF-16, `GO`).
- Names in `"..."`, `` `...` `` and `[...]`; inline and table-level constraints; enum types; unique indexes.
- Migrations: `ALTER TABLE` with added, dropped, renamed and changed columns, `ADD CONSTRAINT`, `DROP TABLE`. A folder is read in natural order (`2_` before `10_`), skipping `*.down.sql` and the "down" sections of goose, dbmate and sql-migrate files.
- Function and trigger bodies, `COPY` data and `INSERT`s are skipped, so a dump with data works too.

## Options

| Option | Effect |
| :- | :- |
| `-t, --tables a,b` | only these tables |
| `-r, --with-related` | also tables one foreign key away, in both directions |
| `-c, --comments` | include table and column comments |
| `--mermaid` | an ER diagram that GitHub and most Markdown viewers draw |
| `--json` | everything as data |
| `-q, --quiet` | no size summary on stderr |

Exit codes: 0 ok, 1 no tables found or some could not be read, 2 bad usage, unknown table or unreadable file.

From JavaScript: `import { parseSql, compact, mermaid } from 'schemabrief'`.

## Limits

- Left out on purpose: defaults, ordinary indexes, triggers, `CHECK` rules other than a list of values, `ON DELETE` actions. If your question is about those, show the original table.
- Views are only named, and `CREATE TABLE ... AS SELECT` has no columns in the result, because that would need a full SQL engine.
- Partitions are counted, not listed. Foreign keys that exist only on partitions are not shown on the parent table.
- Dropping a unique constraint or a foreign key by name is not tracked, so a long migration history can show one that no longer exists. A fresh dump is more reliable.
- Token counts are UTF-8 bytes divided by 4, a rough estimate.

## Related

[tbls](https://github.com/k1LoW/tbls) connects to a live database and generates full documentation, also with diagrams. [sqlglot](https://github.com/tobymao/sqlglot) is a real SQL parser for Python; use it to transform queries.

<!-- family -->
## More tools

Small, no dependencies, one job each.

| | |
| :- | :- |
| **Saving tokens** | [bigreads](https://github.com/cacawaca/bigreads) · [cachebreak](https://github.com/cacawaca/cachebreak) · [codeskim](https://github.com/cacawaca/codeskim) · [ctxbill](https://github.com/cacawaca/ctxbill) · [jsonslim](https://github.com/cacawaca/jsonslim) · [abbench](https://github.com/cacawaca/abbench) |
| **Design** | [a11ypeek](https://github.com/cacawaca/a11ypeek) · [contrastfix](https://github.com/cacawaca/contrastfix) · [darkgap](https://github.com/cacawaca/darkgap) · [design-direction](https://github.com/cacawaca/design-direction) · [huekit](https://github.com/cacawaca/huekit) · [offgrid](https://github.com/cacawaca/offgrid) · [sloplook](https://github.com/cacawaca/sloplook) · [spriteproof](https://github.com/cacawaca/spriteproof) |
| **Safety** | [hiddenink](https://github.com/cacawaca/hiddenink) · [redactpipe](https://github.com/cacawaca/redactpipe) · [skillguard](https://github.com/cacawaca/skillguard) · [staylane](https://github.com/cacawaca/staylane) |
| **Code and agents** | [shiftbook](https://github.com/cacawaca/shiftbook) · [agentsync](https://github.com/cacawaca/agentsync) · [diffdesk](https://github.com/cacawaca/diffdesk) · [envgap](https://github.com/cacawaca/envgap) · [ghostimport](https://github.com/cacawaca/ghostimport) · [handoff](https://github.com/cacawaca/handoff) · [lazyscan](https://github.com/cacawaca/lazyscan) · [realapi](https://github.com/cacawaca/realapi) · [truexit](https://github.com/cacawaca/truexit) · [winwise](https://github.com/cacawaca/winwise) |
| **Building AI apps** | [anytoken](https://github.com/cacawaca/anytoken) · [fakellm](https://github.com/cacawaca/fakellm) · [jsonmend](https://github.com/cacawaca/jsonmend) · [mcpcheck](https://github.com/cacawaca/mcpcheck) · [mdchunk](https://github.com/cacawaca/mdchunk) · [minieval](https://github.com/cacawaca/minieval) · [sturdyfetch](https://github.com/cacawaca/sturdyfetch) |
| **Text and data** | [csvpeek](https://github.com/cacawaca/csvpeek) · [deslop](https://github.com/cacawaca/deslop) · [i18ngap](https://github.com/cacawaca/i18ngap) · [keepaccents](https://github.com/cacawaca/keepaccents) · [readmeproof](https://github.com/cacawaca/readmeproof) · [texttraps](https://github.com/cacawaca/texttraps) · [srtcheck](https://github.com/cacawaca/srtcheck) |
<!-- /family -->

## License

MIT
