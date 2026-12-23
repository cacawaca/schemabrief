# schemabrief

![schemabrief: схема базы данных в нескольких строках](docs/cover.svg)

**Чтобы написать правильный запрос, нейросети нужны таблицы, столбцы и ключи, а не 90 КБ вывода `pg_dump` с последовательностями, владельцами и триггерами.**

[English version](README.md)

Схема [Pagila](https://github.com/devrimgunduz/pagila), учебной базы для PostgreSQL. Берём одну таблицу и её соседей:

```console
$ schemabrief pagila-schema.sql --tables inventory --with-related
film(film_id pk, title text, description? text, release_year? year, language_id -> language.language_id, original_language_id? -> language.language_id, rental_duration smallint, rental_rate numeric(4,2), length? smallint, replacement_cost numeric(5,2), rating? mpaa_rating, last_update timestamptz, special_features? text[], fulltext tsvector, length_hours? numeric(4,2) generated)
inventory(inventory_id pk, film_id -> film.film_id, store_id -> store.store_id, last_update timestamptz)
rental(rental_id pk, rental_date timestamptz, inventory_id -> inventory.inventory_id, customer_id -> customer.customer_id, return_date? timestamptz, staff_id -> staff.staff_id, last_update timestamptz, uuid uuid unique, unique(rental_date, inventory_id, customer_id))
store(store_id pk, manager_staff_id int unique, address_id -> address.address_id, last_update timestamptz)
enum mpaa_rating: G | PG | PG-13 | R | NC-17
4 of 16 tables, 55 partitions left out: ~22,461 tokens -> ~227 (estimate: bytes / 4)
```

Все 16 таблиц занимают около 630 токенов.

## Запуск

```bash
npx github:cacawaca/schemabrief schema.sql
npx github:cacawaca/schemabrief migrations/
pg_dump --schema-only mydb | npx github:cacawaca/schemabrief -
```

Нужен Node.js 20 или новее. Зависимостей нет, к сети и к базе программа не подключается, она только читает текст SQL.

Как читать результат (эту таблицу полезно вставить в промпт вместе с ним):

| Запись | Значение |
| :- | :- |
| `email? text` | в столбце может быть NULL; без `?` не может |
| `id pk` | целочисленный первичный ключ; другой тип пишется явно: `id uuid pk` |
| `team_id -> teams.id` | внешний ключ; тип такой же, как у столбца, на который он ссылается |
| `status new\|paid` | допустимые значения из enum или `CHECK (status IN (...))` |
| `pk(a, b)`, `unique(a, b)` | ключи из нескольких столбцов |

## Что понимает

- Скрипты PostgreSQL, MySQL, SQLite и SQL Server, в том числе вывод `pg_dump`, `mysqldump` и экспорт из Management Studio (UTF-16, `GO`).
- Имена в `"..."`, `` `...` `` и `[...]`, ограничения у столбца и у таблицы, типы enum, уникальные индексы.
- Миграции: в `ALTER TABLE` столбцы добавляются, удаляются, переименовываются и меняют тип; есть `ADD CONSTRAINT` и `DROP TABLE`. Папка читается в естественном порядке (`2_` раньше `10_`), файлы `*.down.sql` и разделы отката goose, dbmate и sql-migrate пропускаются.
- Тела функций и триггеров, данные `COPY` и `INSERT` пропускаются, поэтому подойдёт и дамп с данными.

## Параметры

| Параметр | Что делает |
| :- | :- |
| `-t, --tables a,b` | только эти таблицы |
| `-r, --with-related` | и таблицы, связанные с ними напрямую внешним ключом, в обе стороны |
| `-c, --comments` | показать комментарии к таблицам и столбцам |
| `--mermaid` | ER-диаграмма, которую умеют рисовать GitHub и большинство просмотрщиков Markdown |
| `--json` | всё в виде данных |
| `-q, --quiet` | не печатать итоговую строку |

Коды возврата: 0 всё в порядке, 1 таблиц нет или какую-то не удалось прочитать, 2 неверные параметры, неизвестная таблица или файл не читается.

## Ограничения

- Намеренно опущены значения по умолчанию, обычные индексы, триггеры, условия `CHECK` сложнее списка значений и действия `ON DELETE`. Если вопрос про них, покажите исходную таблицу.
- У представлений (view) выводится только имя, а у `CREATE TABLE ... AS SELECT` нет столбцов: для этого нужен полноценный движок SQL.
- Секции (partitions) только считаются. Внешние ключи, которые есть лишь у секций, у основной таблицы не видны.
- Удаление уникальности или внешнего ключа по имени не отслеживается, поэтому после длинной истории миграций может остаться лишняя связь. Свежий дамп надёжнее.
- Число токенов это байты UTF-8, делённые на 4, то есть грубая оценка.

## Похожие инструменты

[tbls](https://github.com/k1LoW/tbls) подключается к живой базе и делает полную документацию, тоже с диаграммами. [sqlglot](https://github.com/tobymao/sqlglot) это настоящий парсер SQL для Python, он нужен для преобразования запросов.

<!-- family -->
## Другие инструменты

Маленькие, без зависимостей, каждый делает одно дело.

| | |
| :- | :- |
| **Экономия токенов** | [bigreads](https://github.com/cacawaca/bigreads) · [cachebreak](https://github.com/cacawaca/cachebreak) · [codeskim](https://github.com/cacawaca/codeskim) · [ctxbill](https://github.com/cacawaca/ctxbill) · [jsonslim](https://github.com/cacawaca/jsonslim) · [abbench](https://github.com/cacawaca/abbench) |
| **Дизайн** | [a11ypeek](https://github.com/cacawaca/a11ypeek) · [contrastfix](https://github.com/cacawaca/contrastfix) · [darkgap](https://github.com/cacawaca/darkgap) · [design-direction](https://github.com/cacawaca/design-direction) · [huekit](https://github.com/cacawaca/huekit) · [offgrid](https://github.com/cacawaca/offgrid) · [sloplook](https://github.com/cacawaca/sloplook) · [spriteproof](https://github.com/cacawaca/spriteproof) |
| **Безопасность** | [hiddenink](https://github.com/cacawaca/hiddenink) · [redactpipe](https://github.com/cacawaca/redactpipe) · [skillguard](https://github.com/cacawaca/skillguard) · [staylane](https://github.com/cacawaca/staylane) |
| **Код и агенты** | [shiftbook](https://github.com/cacawaca/shiftbook) · [agentsync](https://github.com/cacawaca/agentsync) · [diffdesk](https://github.com/cacawaca/diffdesk) · [envgap](https://github.com/cacawaca/envgap) · [ghostimport](https://github.com/cacawaca/ghostimport) · [handoff](https://github.com/cacawaca/handoff) · [lazyscan](https://github.com/cacawaca/lazyscan) · [realapi](https://github.com/cacawaca/realapi) · [truexit](https://github.com/cacawaca/truexit) · [winwise](https://github.com/cacawaca/winwise) |
| **Разработка ИИ-приложений** | [anytoken](https://github.com/cacawaca/anytoken) · [fakellm](https://github.com/cacawaca/fakellm) · [jsonmend](https://github.com/cacawaca/jsonmend) · [mcpcheck](https://github.com/cacawaca/mcpcheck) · [mdchunk](https://github.com/cacawaca/mdchunk) · [minieval](https://github.com/cacawaca/minieval) · [sturdyfetch](https://github.com/cacawaca/sturdyfetch) |
| **Тексты и данные** | [csvpeek](https://github.com/cacawaca/csvpeek) · [deslop](https://github.com/cacawaca/deslop) · [i18ngap](https://github.com/cacawaca/i18ngap) · [keepaccents](https://github.com/cacawaca/keepaccents) · [readmeproof](https://github.com/cacawaca/readmeproof) · [texttraps](https://github.com/cacawaca/texttraps) · [srtcheck](https://github.com/cacawaca/srtcheck) |
<!-- /family -->

Лицензия: MIT
