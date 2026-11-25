# Ranges, EXCLUDE constraints and range input

Measured on PostgreSQL 18 with postgres.js 3.4.9, drizzle-orm 0.45.2, zod 4.5.4
and Bun 1.3.6. Each trap: the wrong belief, the fact, the proof, the fix. What
they share: none raises anything you would notice. An `undefined`, a constraint
no build turns red over, a `CHECK` that admits the exact row it exists to refuse.

Names below are neutral: a `booking` table with a `resource_id` and a
`tstzrange` column `period`.

## R1. `-infinity` and `infinity` are not NULL, so the obvious bounded-range CHECK admits them

- **Belief:** `lower(period) IS NOT NULL AND upper(period) IS NOT NULL` rejects
  unbounded ranges.
- **Fact:** an infinite bound is a value, not NULL, so `[-infinity,infinity)`
  passes the check and overlaps every booking that will ever exist.
- **Proof:**

  ```
  lower('[-infinity,infinity)'::tstzrange)          ->  -infinity
  lower('[-infinity,infinity)'::tstzrange) IS NULL  ->  false
  ```

- **Fix:** test the infinities directly, and pin the bound style, because
  `(x,y]` and `[x,y)` differ at both ends and every overlap answer assumes one
  convention:

  ```sql
  CHECK (NOT isempty(period)
     AND lower(period) IS NOT NULL AND upper(period) IS NOT NULL
     AND lower(period) > '-infinity' AND upper(period) < 'infinity'),
  CHECK (lower_inc(period) AND NOT upper_inc(period))
  ```

## R2. An EXCLUDE constraint is invisible to the ORM, the type checker and the unit tests

- **Belief:** if the schema code builds, the non-overlap rule is in place.
- **Fact:** an ORM that cannot express `EXCLUDE` (drizzle-orm 0.45.2 has no
  builder; see `drizzle-traps`) leaves it hand-written in migration SQL, where
  no diff recreates or drops it. Drop it and typecheck, lint and every unit
  test stay green while double-booking becomes possible. A constraint that lost
  its `WHERE` clause, or was rebuilt on the wrong column, keeps its name.
- **Proof:** measured on PostgreSQL 18 with drizzle-orm 0.45.2.
- **Fix:** a live test that reads the catalogue and compares the **full
  definition**, not the name. Pin the expected string next to the table
  definition, not in the test, so a schema change and its drift control cannot
  be edited apart. `pg_get_constraintdef` normalises the DDL: read the rendered
  form back once and paste that.

  ```ts
  const rows = await sql<{ name: string; definition: string }[]>`
    select conname as name, pg_get_constraintdef(oid) as definition
    from pg_constraint where conrelid = 'booking'::regclass and contype = 'x'`
  expect(rows).toHaveLength(1)
  expect(rows[0]!.definition).toBe(BOOKING_OVERLAP_DEFINITION)
  // e.g. 'EXCLUDE USING gist (resource_id WITH =, period WITH &&) WHERE ((resource_id IS NOT NULL))'
  ```

## R3. `upper()` and `lower()` read back through a drizzle-wrapped client are strings

- **Belief:** a timestamptz comes back as a `Date`, whatever expression produced it.
- **Fact:** `drizzle(client)` replaces the postgres.js client's timestamptz,
  timestamp and date parsers with `(val) => val`, so a raw query on that client
  returns `upper(period)` as a string, and `.toISOString` on it is `undefined`
  rather than throwing. Only drizzle's own column mapping turns them into `Date`s.
  The full trap, with its proof, is `drizzle-traps` trap 9.
- **Proof:** postgres.js 3.4.9 under drizzle-orm 0.45.2:
  `typeof upper('[2026-01-01,2026-01-03)'::tstzrange)` was `string`,
  value `"2026-01-03 00:00:00+00"`.
- **Fix:** compare in SQL, which is immune to driver type mapping:

  ```ts
  const [row] = await sql<{ widened: boolean }[]>`
    select upper(period) = ${expected}::timestamptz as widened
    from booking where id = ${id}`
  expect(row!.widened).toBe(true)
  ```

## R4. Range input: zod checks that throw or shift instants (zod 4.5.4)

Not a Postgres fact; kept here because it guards what reaches a range column,
and no skill covers zod.

- **Belief:** an object-level `.refine` runs only after every field parsed.
- **Fact:** it is handed the **raw input** even when a field failed, so a
  cross-field check dereferences a value the field schema already rejected, and
  `safeParse` **throws** instead of returning the issue.
- **Proof:**

  ```
  z.object({ from: Inst, to: Inst }).refine((v) => v.to.getTime() > v.from.getTime())
    .safeParse({ from: 'not a date', to: '2026-01-02T00:00:00Z' })
    ->  TypeError: v.from.getTime is not a function
  ```

- **Fix:** guard on the parsed types with an early return:

  ```ts
  export const PeriodInput = z.object({ from: Instant, to: Instant }).superRefine((value, ctx) => {
    if (!(value.from instanceof Date) || !(value.to instanceof Date)) return
    if (value.to.getTime() <= value.from.getTime()) {
      ctx.addIssue({ code: 'custom', path: ['to'], message: 'must end after it starts' })
    }
  })
  // safeParse(...).success === false, with the field's own issue
  ```

- **Also measured:** `z.coerce.date()` accepts `null` (as 1970), epoch numbers,
  and offset-less strings parsed in the **server's** time zone, so one request
  denotes different instants on hosts in different zones. Use
  `z.iso.datetime({ offset: true })` and bound the years: an extended year such
  as `+010000-01-01T00:00:00Z` otherwise reaches Postgres, fails with `22009`,
  and surfaces as a 500.
