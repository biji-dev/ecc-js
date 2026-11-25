---
name: postgres-traps
description: "Use when granting, revoking or auditing PostgreSQL privileges (has_table_privilege, has_column_privilege, REVOKE ... FROM PUBLIC, ALTER DEFAULT PRIVILEGES, partitioned tables, MAINTAIN, pg_read_all_data, NOINHERIT roles), scanning a schema through information_schema or nspname LIKE 'pg_%', writing a tstzrange EXCLUDE or a bounded-range CHECK, a live test file hanging while every backend sits idle, psql -c rolling back a statement, or configuring node-postgres (pg, pg-pool): a check in pool.on('connect') or verify that let the first query through, TLS to an IP host, PGSSLMODE or PGOPTIONS leaking in, a server asking for a cleartext password, a pool 'error' that crashes Node. Measured on PostgreSQL 16 to 18.6, pg 8.23.0, pg-pool 3.14.0 and postgres.js 3.4.9."
when_to_use: "Writing or reviewing any GRANT, REVOKE or ALTER DEFAULT PRIVILEGES, or a check that claims a role reaches only a declared set; a schema-wide scan that reports clean; a range column, EXCLUDE or range CHECK; a pg.Pool configuration, TLS option or per-connection check; a live database test that hangs or a probe whose result depends on the runtime."
metadata:
  origin: ecc-js
  version: 1
  packages:
    - pg
    - pg-pool
    - postgres
  tested:
    pg: ["8.23.0"]
    pg-pool: ["3.14.0"]
    postgres: ["3.4.9"]
---

# postgres-traps

PostgreSQL and its Node drivers, where a check, a revoke or a connection setting
is correct about what it examined and wrong about the property it claims. Server
facts were measured on running clusters: privileges on 18.6, catalog scans on 17,
ranges on 18, node-postgres on 16. Driver facts on pg 8.23.0, pg-pool 3.14.0 and
postgres.js 3.4.9 (`postgres` on npm), under Node 26.5 and Bun 1.3.6.
Re-measure on an upgrade.

drizzle facts (generate, migrate, the drizzle-wrapped client) are in
`drizzle-traps`; Bun's TLS and test-runner behaviour in `bun-traps`.

## When to Use

- Writing or reviewing any `GRANT`, `REVOKE` or `ALTER DEFAULT PRIVILEGES`.
- Building a check that claims a role reaches only a declared set of tables,
  especially one asserting a tenant or identity boundary.
- A revoke "succeeded" and changed nothing; a column-scoped grant is not holding.
- A schema-wide scan or invariant check reports zero findings.
- Adding a range column, an `EXCLUDE` constraint or a range `CHECK`.
- Configuring `pg.Pool` for a database that is not local: TLS, credentials,
  `PG*` variables, session settings, a per-connection check.
- A live database test hangs, or a probe gives different answers on Node and Bun.

## How It Works

Each trap gives the wrong belief, the fact, the one-line proof and the fix.
Sub-topics with a reference file are indexed here by their fact; open the file
for the proof and the fix.

### Privileges: [references/privileges.md](references/privileges.md)

| # | Fact |
|---|------|
| P1 | A table-wide grant on a partitioned **parent** is a second route around a column-scoped partition: access checks only the ACL of the relation the query names. |
| P2 | `has_table_privilege` is false for a role holding only column grants; use `has_column_privilege` per column, minus the table-wide case. |
| P3 | Since PostgreSQL 17 there are eight table privileges; a scan over the classic seven loses a MAINTAIN-only relation entirely. |
| P4 | `ALL FUNCTIONS IN SCHEMA` skips procedures; `ALL ROUTINES` covers both. |
| P5 | A per-schema `ALTER DEFAULT PRIVILEGES ... REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC` succeeds and changes nothing, and extensions re-grant. |
| P6 | A per-schema default-privilege REVOKE of a named role's per-schema grant does work. |
| P7 | `pg_default_acl` is invisible to any scan of existing objects. |
| P8 | Sequences have their own vocabulary: `has_table_privilege(..., 'USAGE')` raises; `SELECT` on one leaks `last_value`. |
| P9 | A `NOINHERIT` membership: `has_table_privilege` says false, `SET ROLE` reads the table. |
| P10 | Only three predefined roles reach every table, and a `pg\_%` role filter also hides grants to the other thirteen. |
| P11 | `has_any_column_privilege` rejects TRUNCATE, and `AND` does not guarantee evaluation order. |

### Ranges and EXCLUDE: [references/ranges.md](references/ranges.md)

| # | Fact |
|---|------|
| R1 | `-infinity` and `infinity` bounds are not NULL, so `lower(...) IS NOT NULL` admits a range that overlaps everything. |
| R2 | An `EXCLUDE` constraint is invisible to the ORM, the type checker and unit tests; only a catalog test comparing its full definition guards it. |
| R3 | Through a client passed to `drizzle()`, `upper()`/`lower()` of a range come back as strings; compare in SQL. |
| R4 | Range input with zod 4.5.4: an object-level `.refine` runs on raw input after a field failed and `safeParse` throws; `z.coerce.date` accepts `null` and zone-less strings. |

### node-postgres: [references/node-postgres.md](references/node-postgres.md)

| # | Fact |
|---|------|
| N1 | `pool.on('connect')` cannot refuse a checkout: the caller's first statement is written as soon as the check answers. |
| N2 | pg-pool's `verify` reads the requester's timeout once: a timed-out caller is told "timeout" and its statement still runs. |
| N3 | pg-pool's `onConnect` runs after the idle listener and with the connect timer cleared (read from source). |
| N4 | pg sends no TLS server name to an IP host: Node checks `localhost`, Bun checks nothing. |
| N5 | pg answers a cleartext password request from any server (read from source). |
| N6 | Empty or falsy config fields are filled from `PG*` variables; `PGSSLMODE=no-verify` turns verification off. |
| N7 | A pool's own startup `options` displaces `PGOPTIONS`. |
| N8 | A pool `'error'` with no listener crashes Node and is silent under Bun. |

The fix for N1 to N3 is a `pg.Client` subclass whose `connect(callback)` answers
pg-pool only after the check; the reference lists the six details that each
break it silently, among them refusing when the socket closes during the check
and bounding the check with the gate's own timer.

### Catalog scans

#### C1. `information_schema.columns` is privilege-filtered and relkind-limited

- **Belief:** `information_schema.columns` lists every column.
- **Fact:** its definition keeps a column only when the connecting role owns
  the relation or holds a column privilege on it, so what you see depends on
  who you are. It also keeps only `relkind` `r`, `v`, `f`, `p`: materialized
  views (`m`) and composite types (`c`) are excluded by construction.
- **Proof:** the same query on PostgreSQL 17 counted 70 public and 159 vendor
  columns as the migrator, 33 and 94 as the application role: a completeness
  scan connected as the application role covered 45% less and said nothing.
- **Fix:** scan `pg_attribute` joined to `pg_class` and `pg_namespace`
  (Examples), or assert the connecting role's privilege before trusting
  `information_schema`.

#### C2. `nspname NOT LIKE 'pg_%'` excludes more schemas than you think

- **Belief:** the pattern excludes the system schemas.
- **Fact:** `_` is a single-character wildcard in `LIKE`, so `pg_%` also
  matches `pgboss`, `pgaudit`, `pgbouncer`: any schema starting `pg` plus one
  character.
- **Proof:** `select 'pgboss' like 'pg_%'` is `t`; `select 'pgboss' like 'pg\_%'` is `f`.
- **Fix:** an explicit exclusion list
  (`not in ('pg_catalog', 'pg_toast', 'information_schema')`), with
  `pg_is_other_temp_schema(oid)` for temp schemas, and **fail on an
  unrecognised schema** rather than skipping it.

### psql and postgres.js

#### S1. `psql -c "a; b"` is one implicit transaction

- **Belief:** each statement in a `-c` string stands alone.
- **Fact:** if `b` errors, `a` is rolled back, DDL included. A statement sharing
  a `-c` string with a failing `SELECT` reads as "the statement does not work".
- **Proof:** this nearly recorded a false measurement of P6.
- **Fix:** run each statement you are measuring in its own invocation.

#### S2. A postgres.js query is lazy, and `bun test`'s `expect().rejects` never settles it

- **Belief:** ``await expect(sql`insert ...`).rejects.toThrow()`` asserts a refusal.
- **Fact:** a tagged-template query is lazy and is not a plain promise. Handed
  to `bun test`'s `expect(...).rejects` it hangs the whole file with no output.
- **Proof:** postgres.js 3.4.9 under Bun 1.3.6: the file hung while
  `pg_stat_activity` showed both connections `idle` in `ClientRead`.
- **Fix:** catch the error and return its message (`bun-traps`, the bun test
  reference, has the helper). When a live suite hangs, read `pg_stat_activity`
  first: every backend `idle` in `ClientRead` means the database is done and
  the hang is in JavaScript.

## Examples

Every column, whoever is connected (C1):

```sql
select n.nspname, c.relname, a.attname
  from pg_attribute a
  join pg_class c on c.oid = a.attrelid
  join pg_namespace n on n.oid = c.relnamespace
 where a.attnum > 0 and not a.attisdropped
   and c.relkind in ('r','v','m','f','p','c');
```

Every grantee on every table and every column, predefined roles and PUBLIC
included (P10). A column-only grant lives in `pg_attribute.attacl`, not in
`relacl` (P2):

```sql
select c.oid::regclass as relation, null::name as column_name, x.grantee, x.privilege_type
  from pg_class c, aclexplode(c.relacl) x
 where c.relkind in ('r','p','v','m','f')
   and x.grantee <> c.relowner          -- grantee 0 is PUBLIC
union all
select c.oid::regclass, a.attname, x.grantee, x.privilege_type   -- column grants (P2)
  from pg_class c
  join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped,
       aclexplode(a.attacl) x
 where c.relkind in ('r','p','v','m','f')
   and x.grantee <> c.relowner;
```

Proof (PostgreSQL 18.1, a throwaway cluster): after
`grant select (secret) on audit_table to audit_reader`,
`has_column_privilege` was true; the `relacl` half alone returned no row for
`audit_table`, and the query above returned `audit_table | secret | audit_reader | SELECT`.

A trustworthy scan asserts its own coverage: per-surface counts against a
measured floor, and an unrecognised case that fails rather than skips.
