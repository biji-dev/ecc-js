---
name: drizzle-traps
description: "Use when running drizzle-kit generate or migrate (db:generate, db:migrate) on Postgres, or enumerating a drizzle schema in code, and: a generated migration fails with 'type ... does not exist' after adding a pgEnum the schema does not export, the next generate emits duplicate CREATE TYPEs, a CHECK in the generated SQL holds $1 placeholders or lost a backslash, a GRANT/REVOKE migration gets no snapshot, an EXCLUDE constraint is invisible to generate, migrate fails with 'unsafe use of new value' (55P04) only on an upgrading database, an edited applied migration changes nothing, on a postgres.js client passed to drizzle() a Date fails at Bind in unsafe() or a raw timestamptz comes back as a string, or is(column, PgEnumColumn) misses an enum. Measured on drizzle-orm 0.45.2 and drizzle-kit 0.31.10."
when_to_use: "Right after drizzle-kit generate and before applying anything; writing a CHECK, an enum change, a privilege-only or hand-written migration; editing a file under the migrations folder; calling unsafe() or a raw query on a client passed to drizzle(); or writing code that walks a drizzle schema and is trusted as complete."
metadata:
  origin: ecc-js
  version: 1
  packages:
    - drizzle-kit
    - drizzle-orm
  tested:
    drizzle-orm: ["0.45.2"]
    drizzle-kit: ["0.31.10"]
---

# drizzle-traps

drizzle-kit's diff and drizzle-orm's migrator, runtime and schema objects, where
the output looks complete and is not. Measured on drizzle-orm 0.45.2 and
drizzle-kit 0.31.10 against PostgreSQL 17 and 18 with postgres.js 3.4.9, unless
a trap says otherwise. Two traps predate the recorded drizzle-kit version and
say so. Re-measure on an upgrade.

Postgres-side facts (privileges, ranges, catalog scans) are in `postgres-traps`.

## When to Use

- Right after `drizzle-kit generate`, before applying anything.
- Adding `pgEnum`s or enum values, or writing a `check()` in a drizzle schema.
- Hand-writing a migration: GRANT/REVOKE, an `EXCLUDE` constraint, any DDL drizzle does not model.
- `migrate` fails on an upgrading database and passed on a fresh one.
- Editing a migration file that has already been applied anywhere.
- Calling `unsafe()` or a raw query on a postgres.js client that was passed to `drizzle()`.
- Writing code that walks a drizzle schema barrel (an invariant check, a lint,
  a docs generator) whose clean result is trusted as complete.

## How It Works

Each trap: the wrong belief, the fact, the proof, the fix.

### drizzle-kit generate: what the diff and the snapshot miss

#### 1. A new `pgEnum` the schema does not export gets no `CREATE TYPE`

- **Belief:** generate emits the DDL for every new `pgEnum` a column uses.
- **Fact:** on drizzle-kit 0.31.10, generate emits an enum only when the schema
  file exports it. A column using an unexported enum gets its `ADD COLUMN` (or
  its `CREATE TABLE`) with no `CREATE TYPE`, and the snapshot's `enums` map
  gains nothing. Exported, the same enum gets both.
- **Proof:** a probe on drizzle-kit 0.31.10 with drizzle-orm 0.45.2, generating
  a second migration that adds `risk: risk('risk')` to an existing table:
  exported, `CREATE TYPE "public"."risk_level" AS ENUM('low', 'high')` before
  the `ADD COLUMN` and the enum in the snapshot; unexported, only
  `ALTER TABLE "items" ADD COLUMN "risk" "risk_level"` and `"enums": {}`; a new
  table using an unexported enum, only its `CREATE TABLE` and `"enums": {}`.
  An earlier run (2026-09, drizzle-kit version and the enum's export not
  recorded) failed at apply with `type "risk_level" does not exist`, and the
  next generate, diffing against a snapshot that declared no enums, emitted
  duplicate `CREATE TYPE`s that abort on any database that applied the
  hand-fixed file.
- **Fix:** export every `pgEnum` from the schema files drizzle-kit reads, then
  generate; do not hand-edit the output to add the type. After every generate
  that adds enums, check **both** artifacts: the `.sql` (each new enum's
  `CREATE TYPE` before the first column that uses it) and
  `meta/NNNN_snapshot.json` (its `enums` map declares every enum the tables
  reference: `"public.<name>": { "name": "<name>", "schema": "public", "values": [...] }`).
  A regeneration silently discards hand-edits, so re-verify after every one.

#### 2. A value interpolated into `check()` becomes a `$n` placeholder in the DDL

- **Belief:** `${CONSTANT}` inside a `check()`'s `sql` template renders the literal.
- **Fact:** every interpolated JS value is a bind parameter. Generate writes
  `CHECK ("key" IN ($1, $2, $3))` or `CHECK (0 <= x AND x <= $1)` into the
  `.sql` **and the same placeholder form into the snapshot**. DDL cannot bind
  parameters, so the migration fails at apply, and fixing only the `.sql`
  leaves the snapshot desynced.
- **Proof:** a `sql.join` of literals and a numeric constant both emitted
  placeholders (drizzle-orm 0.45.2, drizzle-kit 0.31.10).
- **Fix:** inline numeric literals in the template text. For a list, use
  `sql.raw` over a compile-time frozen tuple (Examples), with a test that the
  literals carry no quote character. After generating, grep the `.sql` and the
  snapshot's `checkConstraints` value for the literals.

#### 3. A backslash in a `sql` template is gone before drizzle sees it

- **Belief:** `` sql`${col} ~ '^\+[1-9][0-9]{1,14}$'` `` emits the regex as written.
- **Fact:** the emitted `.sql` read `'^+[1-9]...'`, an invalid regex that
  Postgres rejects only at INSERT time; the DDL applies cleanly. `\+` in a
  JavaScript template literal cooks to `+`, and drizzle-orm's `sql` tag builds
  its chunks from the cooked strings, not `strings.raw`.
- **Proof:** measured in generated SQL (2026-10);
  ``node -p 'JSON.stringify(`^\+`)'`` prints `"^+"`; drizzle-orm 0.45.2
  `sql/sql.js` pushes `strings[i]`.
- **Fix:** spell the metacharacter as a class, `'^[+][1-9][0-9]{1,14}$'`, which
  survived generate, snapshot and regenerate intact. Grep the emitted `.sql`
  for the literal you meant after writing any regex CHECK.

#### 4. A privilege-only migration gets no snapshot

- **Belief:** a hand-written GRANT/REVOKE migration slots into the chain.
- **Fact:** GRANT/REVOKE is not modelled. Generate reports "No schema changes"
  and writes neither `.sql` nor snapshot, so the next generate diffs against
  the previous snapshot as if your migration never existed.
- **Proof:** measured on the drizzle-orm migrator against PostgreSQL 18.6.
- **Fix:** hand-build `meta/NNNN_snapshot.json` from its predecessor with a
  fresh `id` and `prevId` set to the predecessor's `id`, and add the
  `_journal.json` entry. Verify with generate reporting no changes afterwards.

#### 5. drizzle cannot express `EXCLUDE`, and then cannot see it

- **Belief:** the schema and generate keep every constraint in sync.
- **Fact:** pg-core has no exclusion builder, so an `EXCLUDE` constraint is
  hand-written in migration SQL. Generate neither recreates nor drops it, and
  nothing in the TypeScript build knows it exists: drop it and typecheck, lint
  and every unit test stay green.
- **Proof:** `Object.keys(pgCore).filter((k) => /exclu/i.test(k))` returns `[]`;
  the builders are `check, foreignKey, index, primaryKey, unique, uniqueIndex`
  (drizzle-orm 0.45.2).
- **Fix:** a live test that reads the constraint's full definition from the
  catalogue; see `postgres-traps`, `references/ranges.md`.

#### 6. Delete-and-regenerate loops duplicate journal entries

- **Belief:** deleting a migration and its journal entry, regenerating and
  restoring hand-edits is a clean redo.
- **Fact:** each cycle risks re-appending a stale entry, or the generator's
  fresh tag, beside the restored one. A duplicated tag makes migrate fail on
  an already-migrated database with a spurious error that names a different
  file, such as `enum label "<x>" already exists` (42710).
- **Proof:** six regenerations of one migration (2026-10) produced a duplicate tag.
- **Fix:** before trusting a regenerated chain, assert the journal's entry
  count equals its count of distinct tags, and that the last tag is yours
  (Examples).

### drizzle-orm migrator

#### 7. `migrate()` applies the whole pending batch in one transaction

- **Belief:** putting `ALTER TYPE ... ADD VALUE` in an earlier migration file
  lets a later file use the new value.
- **Fact:** `migrate()` wraps every pending migration in one
  `session.transaction` (`pg-core/dialect.cjs`). On a **fresh** database the
  enum is created in that same transaction, and Postgres allows the values of a
  type created in the current transaction, so it passes. On an **upgrading**
  database the enum was committed earlier, and adding a value and then parsing
  a statement that names it in one transaction fails with
  `unsafe use of new value` (55P04).
- **Proof:** two migrations passed every rebuild from empty and failed the
  first upgrade apply (drizzle-orm 0.45.2).
- **Fix:** no statement in the batch may spell the new literal at parse time.
  Write the CHECK against the existing values (`status NOT IN ('archived', 'void')`
  on a closed enum) instead of `status = 'refunded'`. Function and trigger
  bodies are strings resolved at execution, after commit, so they may spell
  it. Test the upgrade path, not only a rebuild from empty.

#### 8. Applied migrations are byte-frozen, and the migrator will not tell you

- **Belief:** editing an applied migration (even a comment) is harmless, or is re-checked.
- **Fact:** the migrator applies only journal entries newer than the last one
  applied; it keys on the journal timestamp, not the file hash. An edit
  re-applies and re-verifies nothing, and the hash recorded in
  `drizzle.__drizzle_migrations` silently stops matching the file.
- **Proof:** measured on drizzle-orm 0.45.2: an audit comparing applied hashes
  to the tree was the first thing to notice.
- **Fix:** do not edit an applied migration; change the schema with a new,
  forward migration. A rollback works only from the newest applied migration
  down: `migrate()` reads the single newest `created_at` in
  `drizzle.__drizzle_migrations` and applies every journal entry whose `when`
  is later (`pg-core/dialect.js`, `migrate`). Deleting the row of an older
  migration while a later row remains applies nothing, and the objects you
  rolled back stay missing. To redo migration N, roll back N and every
  migration after it, newest first, as the migrator in one transaction (drop
  each one's objects, recreate what it replaced, delete its row); migrate then
  applies N and everything after it fresh.
- **Proof of the cutoff:** a probe calling drizzle-orm 0.45.2's
  `PgDialect.migrate()` over three migrations: with the newest row deleted it
  applied the newest; with only the middle row deleted it applied nothing;
  with the middle and the newest rows deleted it applied both.
- **Check:** compare `shasum -a 256 <file>` with the `hash` of that file's row
  (`select hash, created_at from drizzle.__drizzle_migrations order by created_at`,
  matched on the journal's `when`). The only honest check of an edited
  migration is a rebuild from an empty database.

### drizzle-orm runtime

#### 9. `drizzle(client)` replaces the postgres.js client's parsers and serializers

- **Belief:** the postgres.js client you passed to `drizzle()` still behaves
  like a bare `postgres()` client.
- **Fact:** `drizzle-orm/postgres-js` sets the client's parser **and**
  serializer for timestamptz, timestamp, date, time and their arrays (OIDs
  1184, 1114, 1082, 1083, 1182, 1185, 1115, 1231) to `(val) => val`. On that
  same client: a `Date` passed to `unsafe(text, [date])` reaches the Bind phase
  unserialized and fails with `The "string" argument must be of type string...`;
  and a raw select of a timestamptz expression, such as `upper(period)` of a
  `tstzrange`, returns a string, so `.toISOString` on it is `undefined`. Only
  drizzle's own column mapping produces `Date`s. A bare `postgres()` client
  binds the `Date`; text parameters pass on both; drizzle's typed queries are
  unaffected.
- **Proof:** drizzle-orm 0.45.2 with postgres 3.4.9 against a live database:
  the `unsafe` Bind failure, and `typeof upper(...)` read as `string`. The
  replacement is in `postgres-js/driver.js`, `construct()`.
- **Fix:** bind timestamps as UTC ISO 8601 strings, which Postgres resolves
  from the comparison context; compare timestamps in SQL rather than in
  JavaScript; and test every new `unsafe()` or raw query with time values
  against a real database, not only its SQL text. If raw `Date`s are needed,
  use a separate bare client.

### drizzle-orm schema objects: where an enumeration sees less

All four produce zero findings and no error (drizzle-orm 0.45.2, read against
the installed `.d.ts` and run).

#### 10. `is(column, PgEnumColumn)` never matches an object-form enum

- **Belief:** `is(column, PgEnumColumn)` finds every enum column.
- **Fact:** `pgEnum` has two overloads. The array form builds `PgEnumColumn`;
  the object form builds `PgEnumObjectColumn`, which extends `PgColumn`
  directly, a sibling, not a subclass. `is()` walks the prototype chain
  comparing `entityKind`, so it never matches.
- **Proof:** `pgEnum('risk', ['a', 'b'])` gives `is(...) === true`;
  `pgEnum('risk', { A: 'a' })` gives `false`.
- **Fix:** read the `enum` property structurally (Examples). It holds the
  `pgEnum` itself, which is a **function** carrying `enumName`, `enumValues`
  and `schema`, for both overloads: a `typeof === 'object'` test rejects
  every enum.

#### 11. `getSQLType()` returns the bare enum name, never schema-qualified

- **Fact:** it is the DDL type string, which happens to equal the enum name:
  `pgSchema('audit').enum('risk', ...)` and a public `risk` both return `"risk"`.
  Used as a dedupe key, the second enum's labels are silently discarded.
- **Fix:** key on `column.enum.schema` plus `column.enum.enumName`; both enum
  classes declare `enumName`, `enumValues` and `schema`.

#### 12. Enum arrays hide the enum one level down

- **Fact:** `myEnum('c').array()` yields a `PgArray` whose `baseColumn` carries
  the enum. A direct class check misses it.
- **Fix:** unwrap `baseColumn` before inspecting.

#### 13. `getTableConfig()` reaches enums only through attached columns

- **Fact:** an enum exported from the schema barrel with no column yet still
  emits its `CREATE TYPE`, but no table walk finds it.
- **Fix:** enumerate the barrel's exports with `isPgEnum()` as well, and assert
  per-surface counts against a known floor so an empty walk fails.

## Examples

A CHECK list that renders literals, not placeholders (trap 2):

```ts
export const KINDS = ['a', 'b'] as const                    // frozen at compile time, no quotes
export const KINDS_SQL = KINDS.map((k) => `'${k}'`).join(', ')
check('kind_in_vocabulary', sql`${t.kind} IN (${sql.raw(KINDS_SQL)})`)
```

`sql.raw` over anything not frozen at compile time is injection. Keep the tuple
and the test that checks it for quote characters in the same file, so the idiom
cannot be copied half.

Journal sanity after any regeneration loop (trap 6):

```bash
node -e "const t=require('./drizzle/meta/_journal.json').entries.map(e=>e.tag);if(new Set(t).size!==t.length)throw new Error('duplicate journal tag');console.log('last:',t.at(-1))"
```

An enum finder that survives both enum shapes and arrays (traps 10 to 12):

```ts
function enumOf(column: unknown): { name: string; schema: string; values: readonly string[] } | null {
  if (typeof column !== 'object' || column === null) return null
  const base = (column as { baseColumn?: unknown }).baseColumn
  if (base !== undefined) return enumOf(base)                  // unwrap PgArray
  const declared = (column as { enum?: unknown }).enum         // the pgEnum itself: a function carrying its fields
  if (typeof declared !== 'function' && (typeof declared !== 'object' || declared === null)) return null
  const { enumName, enumValues, schema } = declared as unknown as Record<string, unknown>
  if (typeof enumName !== 'string' || !Array.isArray(enumValues)) return null
  return { name: enumName, schema: typeof schema === 'string' ? schema : 'public', values: enumValues as string[] }
}
```

Run on drizzle-orm 0.45.2, it returned the enum for an array-form, an
object-form and a `pgSchema('audit')` enum column, for array-form and
object-form enum arrays, and `null` for `text` and `integer` columns.
