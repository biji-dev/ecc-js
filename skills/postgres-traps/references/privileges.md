# Postgres privileges: where the grant is wider than it reads

Measured on PostgreSQL 18.6 against a running cluster, with pg-boss 12.30's
schema as the partitioned case. Each trap: the wrong belief, the fact, the
proof, the fix. The common failure: a check that enumerates by name, or a
revoke that names the obvious object, is correct about what it examined and
wrong about the property it claims. Trap P1 was a live cross-tenant read under
a passing test.

Roles below: `app_user` (the application), `job_worker` (a worker that issues
DDL), and the owner.

## P1. A grant on a partitioned parent is checked instead of the partition's

- **Belief:** column-scoping a partition limits what a role can read from it.
- **Fact:** access checks the ACL of **the relation named in the query**:
  through the parent, only the parent's; on the partition directly, only the
  partition's. A table-wide grant on the parent does not undo the column grant;
  it adds an independent route, and the careful grant beside it reads as if it
  were the only one.
- **Proof:**

  ```sql
  GRANT SELECT ("id"), INSERT ON pgboss.job_common TO app_user;  -- careful
  GRANT SELECT, INSERT           ON pgboss.job        TO app_user;  -- undoes it
  -- as app_user: select data from pgboss.job_common  -> ERROR: permission denied
  -- as app_user: select data from pgboss.job         -> every row, every tenant
  ```

- **Fix:** audit parents and partitions as separate relations, and never grant
  table-wide on a parent whose partitions are column-scoped.

## P2. `has_table_privilege` cannot see column-level grants

- **Belief:** an allowlist built on `has_table_privilege` sees every grant.
- **Fact:** `GRANT SELECT (secret_token) ON accounts TO app_user` leaves
  `has_table_privilege('app_user', 'accounts', 'SELECT')` **false**.
- **Proof:** measured on 18.6 as above.
- **Fix:** use `has_column_privilege` per column, and subtract the table-wide
  case or every column reports true:

  ```sql
  select a.attname
  from pg_attribute a
  where a.attrelid = $rel and a.attnum > 0 and not a.attisdropped
    and has_column_privilege($role, $rel, a.attnum, $priv)
    and not has_table_privilege($role, $rel, $priv)
  ```

  `DELETE`, `TRUNCATE` and `MAINTAIN` are table-only: asking
  `has_column_privilege` for them raises.

## P3. There are eight table privileges since PostgreSQL 17, not seven

- **Belief:** SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER is the full list.
- **Fact:** `MAINTAIN` (VACUUM, ANALYZE, CLUSTER, REINDEX, REFRESH) is the
  eighth. A scan over the classic seven does not mislabel a MAINTAIN-only
  grant: the relation **disappears from the enumeration**, because no
  privilege matched.
- **Proof:**

  ```
  GRANT MAINTAIN ON public.orders TO job_worker;
  seven-privilege scan for job_worker on orders     ->  nothing
  has_table_privilege('job_worker','orders','MAINTAIN') ->  true
  ```

- **Fix:** include `MAINTAIN` in every privilege scan on 17 and later. The
  behaviour of the name on a server before 17 was not measured; guard it with
  `current_setting('server_version_num')::int >= 170000`.

## P4. `ALL FUNCTIONS` does not include procedures

- **Belief:** `REVOKE ALL ON ALL FUNCTIONS IN SCHEMA s FROM PUBLIC` covers every routine.
- **Fact:** procedures are not functions here.
- **Proof:** after the `ALL FUNCTIONS` form, a procedure in the same schema was
  still `EXECUTE`-able by an unprivileged role.
- **Fix:** `REVOKE ALL ON ALL ROUTINES IN SCHEMA s FROM PUBLIC;` covers both.

## P5. A per-schema default-privilege revoke cannot remove the PUBLIC EXECUTE a function is born with

- **Belief:** `ALTER DEFAULT PRIVILEGES IN SCHEMA s REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC`
  stops new functions in `s` being executable by everyone.
- **Fact:** the statement succeeds and does nothing: no `pg_default_acl` row is
  written, and a new function is still PUBLIC-executable. A `GRANT` then
  `REVOKE` to force a row writes the row, and the new function is still
  PUBLIC-executable. The PostgreSQL docs say why: per-schema default privileges
  are **added** to the global defaults and cannot remove a privilege granted
  globally (PUBLIC EXECUTE on functions is a global default).
- **Proof:** both forms measured on 18.6: a function created afterwards still
  had a NULL ACL, that is, PUBLIC-executable.
- **Consequence:** a `CREATE EXTENSION` or `ALTER EXTENSION ... UPDATE`
  re-grants what a schema-wide `REVOKE` removed. Such a revoke is a
  point-in-time statement, not a rule.
- **Fix:** re-run the schema-wide revoke after every extension change and back
  it with a check. The global form, `ALTER DEFAULT PRIVILEGES FOR ROLE <creator>
  REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC` (no `IN SCHEMA`), is the documented
  way to change the default for one creating role; it was **not** measured here.

## P6. A per-schema default-privilege REVOKE of a named role's per-schema grant does work

- **Belief (from P5):** default privileges cannot be revoked.
- **Fact:** P5 is specific to PUBLIC EXECUTE on functions, a global default. A
  per-schema revoke reverses an earlier per-schema grant.
- **Proof:**

  ```sql
  ALTER DEFAULT PRIVILEGES FOR ROLE job_worker IN SCHEMA pgboss
    REVOKE SELECT, INSERT ON TABLES FROM app_user;
  -- the pg_default_acl row disappears; tables job_worker creates arrive owner-only
  ```

- **Fix:** do not generalise P5 into "default privileges cannot be revoked".

## P7. `pg_default_acl` is invisible to any check that enumerates objects

- **Belief:** a scan of every existing table's ACL shows every grant.
- **Fact:** a default privilege grants nothing until something is created under
  it, so no object scan can see it. It is the only widening that reaches
  production without a migration: a worker that issues DDL at runtime turns one
  `ALTER DEFAULT PRIVILEGES` into a standing grant on every table it will ever
  create, reviewed by nobody.
- **Proof:** measured on a running 18.6 cluster.
- **Fix:** pin the table itself:

  ```sql
  select pg_get_userbyid(defaclrole), n.nspname, d.defaclobjtype, d.defaclacl
  from pg_default_acl d left join pg_namespace n on n.oid = d.defaclnamespace
  ```

## P8. Sequences have their own privilege vocabulary

- **Belief:** `has_table_privilege` covers sequences.
- **Fact:** `has_table_privilege(role, seq, 'USAGE')` **raises**. Sequences take
  `has_sequence_privilege` with `USAGE`, `SELECT` or `UPDATE`, and
  `relkind = 'S'` is outside the usual `('r','p','v','m','f')` filter.
  `SELECT` on a sequence exposes `last_value`, a row-count oracle for whatever
  it numbers.
- **Proof:** measured on a running 18.6 cluster.
- **Fix:** scan sequences separately with `has_sequence_privilege`.

## P9. `has_table_privilege` follows only memberships that inherit; `SET ROLE` does not need that

- **Belief:** `has_table_privilege(r, t, 'SELECT')` false means `r` cannot read `t`.
- **Fact:** on PostgreSQL 16 and later a membership's INHERIT option defaults
  to the member role's own INHERIT attribute, and SET defaults to true. A role
  created `NOINHERIT` and given `GRANT pg_read_all_data TO r` (or a grant of any
  privileged role) reports `has_table_privilege` **false** while
  `pg_has_role(r, 'pg_read_all_data', 'SET')` is **true**, and after `SET ROLE`
  it reads the table.
- **Proof:** measured on 18.6: the NOINHERIT role passed an allowlist built on
  `has_table_privilege` and read the table after `SET ROLE`.
- **Fix:** add a membership arm to the check:
  `pg_has_role(r.oid, g.oid, 'MEMBER')` (any membership, whatever its INHERIT
  and SET options) against every role `g` that is a superuser, owns the table,
  or holds the privilege.

## P10. Three predefined roles reach every table, and a `pg_%` filter hides grants to the rest

- **Belief:** filtering `rolname not like 'pg\_%'` drops only the built-in super-readers.
- **Fact:** of 18.6's sixteen `pg_*` roles, only `pg_read_all_data` (SELECT),
  `pg_write_all_data` (INSERT, UPDATE, DELETE) and `pg_maintain` (MAINTAIN)
  hold privileges on tables without a grant. The filter also hides an explicit
  `GRANT SELECT ON t TO pg_monitor`.
- **Proof:** measured on a running 18.6 cluster.
- **Fix:** walk the access lists directly, `aclexplode(c.relacl)` and
  `aclexplode(att.attacl)`, and list every grantee other than the owner;
  grantee `0` is PUBLIC.

## P11. `has_any_column_privilege` rejects TRUNCATE, and `AND` does not promise order

- **Belief:** `p = any(column_privileges) and has_any_column_privilege(...)`
  never calls the function for TRUNCATE.
- **Fact:** `has_any_column_privilege(role, table, 'TRUNCATE')` raises
  `unrecognized privilege type`, and PostgreSQL does not guarantee the
  evaluation order of `AND`.
- **Proof:** the raise measured on 18.6; the ordering is the documented rule.
- **Fix:**
  `CASE WHEN p = any(column_privileges) THEN has_any_column_privilege(...) ELSE false END`.
