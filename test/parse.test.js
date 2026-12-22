import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compact, mermaid, parseSql, toPlain } from '../src/index.js';

const brief = (sql, options) => compact(parseSql(sql), options);
const is = (sql, expected) => assert.equal(brief(sql), expected);

test('the example from the README', () => {
  is(`CREATE TABLE teams (id serial PRIMARY KEY);
      CREATE TABLE users (id int PRIMARY KEY, email text NOT NULL UNIQUE, team_id int NOT NULL REFERENCES teams, bio text);`,
  'teams(id pk)\nusers(id pk, email text unique, team_id -> teams.id, bio? text)');
});

test('table-level constraints, composite keys and a self reference', () => {
  is(`CREATE TABLE a (x int, y int, up_x int, up_y int, code text,
        CONSTRAINT pk PRIMARY KEY (x, y), CONSTRAINT u UNIQUE (code), UNIQUE (y, code),
        CONSTRAINT fk FOREIGN KEY (up_x, up_y) REFERENCES a (x, y) ON DELETE SET NULL);`,
  'a(x int, y int, up_x? int, up_y? int, code? text unique, pk(x, y), unique(y, code), (up_x, up_y) -> a(x, y))');
});

test('identifiers in every quoting style', () => {
  is('CREATE TABLE "Order Items" ("the id" int PRIMARY KEY, "say ""hi""" text);', '"Order Items"("the id" pk, "say "hi""? text)');
  is('CREATE TABLE `db`.`t` (`key` varchar(20) NOT NULL, `select` int(11), KEY `idx` (`key`(10)));', 'db.t(key varchar(20), select? int)');
  is('CREATE TABLE [dbo].[Users]([Id] [int] IDENTITY(1,1) NOT NULL, [Full Name] [nvarchar](max) NULL, CONSTRAINT [PK] PRIMARY KEY CLUSTERED ([Id] ASC) WITH (PAD_INDEX = OFF) ON [PRIMARY]) ON [PRIMARY]\nGO\n',
    'Users(Id pk, "Full Name"? nvarchar(max))');
  is('CREATE TABLE клиенты (имя text NOT NULL, tags text[], grid int[3][3], codes varchar(5)[]);', 'клиенты(имя text, tags? text[], grid? int[][], codes? varchar(5)[])');
});

test('columns called key, index, check-like words are not constraints', () => {
  is('CREATE TABLE s (key varchar(20) NOT NULL, index int, "primary" bool, period int, comment text);', 's(key varchar(20), index? int, primary? bool, period? int, comment? text)');
});

test('comments and strings cannot fake a statement', () => {
  is(`-- CREATE TABLE no1 (id int);
      /* CREATE TABLE no2 (id int); /* nested */ CREATE TABLE no3 (id int); */
      INSERT INTO x VALUES ('it''s; CREATE TABLE no4 (id int);');
      CREATE TABLE yes (id int, -- the id, really
        note text DEFAULT 'a, b); CREATE TABLE no5 (id int)' NOT NULL);`, 'yes(id? int, note text)');
  is("CREATE TABLE `t` (a varchar(9) DEFAULT 'it\\'s; ok', b int NOT NULL) ENGINE=InnoDB; CREATE TABLE u (id int);", 't(a? varchar(9), b int)\nu(id? int)');
  is("CREATE TABLE t (path text DEFAULT 'C:\\'); CREATE TABLE u (id int);", 't(path? text)\nu(id? int)');
});

test('function bodies are skipped in every dialect', () => {
  const after = 'CREATE TABLE t (id int PRIMARY KEY);';
  is(`CREATE FUNCTION f() RETURNS void AS $body$ BEGIN CREATE TABLE no (id int); END; $body$ LANGUAGE plpgsql; ${after}`, 't(id pk)');
  is(`CREATE TRIGGER tr AFTER INSERT ON x FOR EACH ROW BEGIN UPDATE y SET a = CASE WHEN 1 THEN 2 END; IF a THEN CREATE TABLE no (id int); END IF; END; ${after}`, 't(id pk)');
  is(`DELIMITER //\nCREATE PROCEDURE p() BEGIN CREATE TABLE no (id int); END//\nDELIMITER ;\n${after}`, 't(id pk)');
  is(`CREATE PROCEDURE p AS\nBEGIN\nBEGIN TRAN; CREATE TABLE no (id int); COMMIT;\nEND\nGO\n${after}\nGO\n`, 't(id pk)');
  is(`CREATE PROC p AS SELECT 1; CREATE TABLE #tmp (id int);\nGO\n${after}`, 't(id pk)');
});

test('an unbalanced BEGIN does not swallow the rest of the file', () => {
  is('CREATE TRIGGER tr AFTER INSERT ON x BEGIN SELECT 1; CREATE TABLE t (id int PRIMARY KEY);', 't(id pk)');
});

test('pg_dump: COPY data, psql commands, constraints and defaults added later', () => {
  is(`\\connect shop
CREATE TABLE public.users (id integer NOT NULL, email character varying(255), at timestamp with time zone DEFAULT now() NOT NULL);
COPY public.users (id, email) FROM stdin;
1\tit's; CREATE TABLE no (id int);
2\t$$ "
\\.
ALTER TABLE ONLY public.users ALTER COLUMN id SET DEFAULT nextval('public.users_id_seq'::regclass);
ALTER TABLE ONLY public.users ADD CONSTRAINT users_pkey PRIMARY KEY (id);
CREATE UNIQUE INDEX users_email ON public.users USING btree (email);
CREATE TABLE public.posts (user_id integer NOT NULL);
ALTER TABLE ONLY public.posts ADD CONSTRAINT fk FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;`,
  'users(id pk, email? varchar(255) unique, at timestamptz)\nposts(user_id -> users.id)');
});

test('partial and expression indexes do not make a column unique', () => {
  is('CREATE TABLE t (a int, b text); CREATE UNIQUE INDEX i ON t (a) WHERE b IS NULL; CREATE UNIQUE INDEX j ON t (lower(b)); CREATE INDEX k ON t (a);', 't(a? int, b? text)');
});

test('enums: types, MySQL enum, and CHECK lists', () => {
  is("CREATE TYPE public.mood AS ENUM ('sad', 'very happy'); CREATE TABLE t (m public.mood NOT NULL);", "t(m mood)\nenum mood: sad | very happy");
  is("CREATE TABLE t (e enum('a','b c') NOT NULL, s set('x','y'));", "t(e a|'b c', s? set(x|y))");
  is("CREATE TABLE t (s text CHECK (s IN ('new','done')));", 't(s? new|done)');
  is("CREATE TABLE t (s varchar NOT NULL, CONSTRAINT c CHECK (((s)::text = ANY ((ARRAY['a'::character varying, 'b'::character varying])::text[]))));", 't(s a|b)');
});

test('a CHECK that is not a plain list of values is ignored', () => {
  for (const check of ["s IN ('a') OR n > 1", "s NOT IN ('a')", "lower(s) IN ('a')", "s <> 'a'", "s IN ('a') AND n IN ('b')"]) {
    is(`CREATE TABLE t (s text, n int, CHECK (${check}));`, 't(s? text, n? int)');
  }
});

test('migrations: add, drop, rename, change type', () => {
  is(`CREATE TABLE users (id int PRIMARY KEY, name text, old text, team int);
      CREATE TABLE teams (id int PRIMARY KEY);
      ALTER TABLE users ADD COLUMN IF NOT EXISTS email varchar(50) NOT NULL DEFAULT '' , DROP COLUMN old, ADD CONSTRAINT f FOREIGN KEY (team) REFERENCES teams (id);
      ALTER TABLE users RENAME COLUMN team TO team_id;
      ALTER TABLE teams RENAME COLUMN id TO team_no;
      ALTER TABLE teams RENAME TO groups;
      ALTER TABLE users ALTER COLUMN name TYPE varchar(100), ALTER COLUMN name SET NOT NULL;
      CREATE TABLE gone (id int); DROP TABLE IF EXISTS gone CASCADE;`,
  'users(id pk, name varchar(100), team_id? -> groups.team_no, email varchar(50))\ngroups(team_no pk)');
  is('CREATE TABLE `t` (id int(11) NOT NULL, a int); ALTER TABLE `t` ADD PRIMARY KEY (`id`), ADD KEY `x` (`a`); ALTER TABLE `t` MODIFY `id` bigint(20) unsigned NOT NULL AUTO_INCREMENT, CHANGE a b varchar(5) NOT NULL;', 't(id pk, b varchar(5))');
  is('CREATE TABLE t (id int); ALTER TABLE t ADD a int NOT NULL, b nvarchar(5); ALTER TABLE t WITH CHECK ADD CONSTRAINT f FOREIGN KEY(a) REFERENCES t (id);', 't(id? int, a -> t.id, b? nvarchar(5))');
});

test('the "down" half of a migration file is not applied', () => {
  is('-- +goose Up\nCREATE TABLE a (id int);\n-- +goose Down\nDROP TABLE a;\n', 'a(id? int)');
  is('-- migrate:up\nCREATE TABLE a (id int);\n-- migrate:down\nDROP TABLE a;\n-- migrate:up\nCREATE TABLE b (id int);\n', 'a(id? int)\nb(id? int)');
});

test('partitions are left out, CREATE TABLE AS and views are named', () => {
  const schema = parseSql(`CREATE TABLE m (id int, at date) PARTITION BY RANGE (at);
    CREATE TABLE m_1 PARTITION OF m FOR VALUES FROM ('2024-01-01') TO ('2025-01-01');
    CREATE TABLE m_2 (id int, at date); ALTER TABLE ONLY m ATTACH PARTITION m_2 FOR VALUES FROM (1) TO (2);
    CREATE TABLE copy AS SELECT * FROM m; CREATE OR REPLACE VIEW v AS SELECT 1;`);
  assert.equal(schema.partitions, 2);
  assert.equal(compact(schema), 'm(id? int, at? date)\ncopy() -- columns come from a query\nviews (columns not analysed): v');
});

test('comments on request', () => {
  const sql = "CREATE TABLE t (id int PRIMARY KEY, a int COMMENT 'in cents') COMMENT='Money'; CREATE TABLE u (b text); COMMENT ON COLUMN u.b IS 'it''s b'; COMMENT ON TABLE u IS 'U';";
  assert.equal(brief(sql, { comments: true }), "t(id pk, a? int /* in cents */) -- Money\nu(b? text /* it's b */) -- U");
  assert.doesNotMatch(brief(sql), /cents|Money/);
});

test('same table name in two schemas', () => {
  is('CREATE TABLE auth.users (id uuid PRIMARY KEY); CREATE TABLE public.users (id int PRIMARY KEY, auth_id uuid REFERENCES auth.users);', 'auth.users(id uuid pk)\nusers(id pk, auth_id? -> auth.users.id)');
});

test('a reference to a table that is not in the script keeps its type', () => {
  is('CREATE TABLE a (b_id uuid REFERENCES b (id));', 'a(b_id? uuid -> b.id)');
});

test('select: named tables with neighbours in both directions, one step far', () => {
  const schema = parseSql(`CREATE TABLE teams (id int PRIMARY KEY); CREATE TABLE users (id int PRIMARY KEY, team_id int REFERENCES teams);
    CREATE TABLE posts (id int PRIMARY KEY, user_id int REFERENCES users); CREATE TABLE likes (post_id int REFERENCES posts); CREATE TABLE logs (id int);`);
  const names = (...args) => schema.select(...args).map((t) => t.display);
  assert.deepEqual(names(['USERS']), ['users']);
  assert.deepEqual(names(['users'], true), ['teams', 'users', 'posts']);
  assert.throws(() => schema.select(['user']), /No table "user"\. Similar: users/);
});

test('unreadable table is a warning with its line, the others survive', () => {
  const schema = parseSql('CREATE TABLE a (id int);\n\nCREATE TABLE b (id int, 5 = 5);\nCREATE TABLE c (id int);');
  assert.deepEqual(schema.warnings, ['input:3: cannot read a column of b near "5"']);
  assert.match(compact(schema), /^c\(/m);
});

test('mermaid: cardinality, keys, and names its grammar cannot hold', () => {
  const out = mermaid(parseSql('CREATE TABLE "my teams" (id int PRIMARY KEY, "2 names" numeric(10,2)); CREATE TABLE u (id int PRIMARY KEY REFERENCES "my teams", boss int REFERENCES u, t int NOT NULL REFERENCES "my teams");'));
  assert.equal(out, `erDiagram
  "my teams" {
    int id PK
    numeric _2_names
  }
  "u" {
    int id PK, FK
    int boss FK
    int t FK
  }
  "my teams" ||--o| "u" : "id"
  "u" |o--o{ "u" : "boss"
  "my teams" ||--o{ "u" : "t"`);
});

test('plain data for --json', () => {
  const { tables } = toPlain(parseSql('CREATE TABLE a (id int PRIMARY KEY, b_id int REFERENCES b);'));
  assert.deepEqual(tables[0].foreignKeys, [{ columns: ['b_id'], table: 'b', references: null, known: false }]);
  assert.equal(tables[0].columns[0].nullable, false);
});
