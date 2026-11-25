# node-postgres (pg, pg-pool): checkout gates and connection settings

Measured on pg 8.23.0 and pg-pool 3.14.0 against a live PostgreSQL 16, under
Node 26.5 and Bun 1.3.6. Each trap says whether it was **run** or **read from
source**. Re-read pg's `connection.js`, `client.js` and
`connection-parameters.js`, and pg-pool's `index.js`, on any upgrade.

Each trap: the wrong belief, the fact, the proof, the fix.

## Refusing a checkout

A check that must be able to **refuse** a connection before the caller's first
statement (bound to the right tenant role and `search_path`, read-only, RLS on,
replica lag) cannot live in a pool hook.

### N1. `pool.on('connect')` cannot stop the first statement

- **Belief:** a check queued in the pool's `connect` event runs before the caller's query.
- **Fact:** pg-pool emits `connect` and hands the connection over in the same
  tick. The check is queued first, but pg writes the caller's first statement
  to the socket as soon as the check's answer arrives, before anything can act
  on that answer.
- **Proof (run):** against a deliberately mis-bound connection, a read ran and
  an autocommit INSERT landed in another tenant's schema before the failed
  check destroyed the connection. Observed server-side, as a row in the other
  schema.
- **Fix:** the `Client` subclass gate below.

### N2. pg-pool's `verify` option answers a timed-out requester twice

- **Belief:** `verify` gates a checkout within the pool's timeout.
- **Fact:** it reads the requester's `timedOut` once, before the async check,
  and never again (`_acquireClient`). A requester queued behind a full pool
  whose deadline falls inside the check is told "timeout exceeded" and then its
  statement runs (`pool.query`); or the connection is orphaned with no error
  listener and `pool.end()` hangs (`pool.connect`). `verify` has no deadline of
  its own either.
- **Proof (run):** "timeout" at 601 ms and the statement ran at 667 ms; a check
  that outlived `connectionTimeoutMillis` held its caller 2024 ms against a
  400 ms limit.
- **Fix:** the `Client` subclass gate below.

### N3. pg-pool's `onConnect` runs too late to gate safely

- **Fact (read from source, not run):** it executes after pg-pool has attached
  its idle listener, so a socket error during the check is re-emitted on the
  pool (uncaught when the pool has no listener), and the connect timer is
  already cleared, so the check is unbounded.
- **Fix:** the `Client` subclass gate below.

### The gate: a `pg.Client` subclass whose `connect(callback)` answers after the check

Give the pool the documented `Client` option. pg-pool then has nothing to hand
out, and emits neither `connect` nor `acquire`, until the check passes. Six
details, each of which breaks it silently (the code is under Examples):

1. Refuse on the client's `'error'` and `'end'` while the check runs. pg-pool's
   connect timer does not wait for the check: it destroys the socket under it,
   and so does a dropped connection. A listener that only holds the error
   lets a check that passes later hand out that dead client (measured: handed
   out at 152 ms against a 25 ms deadline, `_ended: true`, first query "Client
   has encountered a connection error and is not queryable"). Remove both
   listeners just before answering success; on refusal leave them on. An
   `'error'` with no listener is an uncaught exception under Node: a dead
   process, not a refused connection.
2. Call pg-pool back exactly once. `end(cb)` calls `cb` synchronously if the
   client has already ended, otherwise on the connection's `'end'`; guard it.
3. pg calls the connect callback with `null`, not `undefined`, on success. Test
   truthiness. `!== undefined` reads every success as a failure and passes
   `null` on, which pg-pool reads as success: everything handed over unchecked.
4. Override the callback form and route the promise form through it. pg's
   promise `connect()` calls the private `_connect`, never `connect(callback)`,
   so forwarding to `super.connect()` skips the override.
5. Deliver the refusal after the refused connection has closed: pg-pool
   attaches its idle listener to a failed client and never removes it, so an
   error from a connection still open when pg-pool was called back would
   surface on the pool.
6. Bound the check with the gate's own timer, and destroy the socket when it
   fires. pg-pool's timer exists only while `connectionTimeoutMillis` is above
   zero (its default is 0), and `end()` on an idle connection waits for the
   server to close it.

What the caller hears: a refusal arrives as itself; a socket closed by
pg-pool's timer arrives as "Connection terminated due to connection timeout"
with the close (or the refusal) as `cause`; the gate's timer arrives as
"checkout check timed out". A requester queued behind a full pool that had
already timed out hears nothing more. Known cost: a statement the check left
running on the server keeps running after the gate closes the socket (in the
live run, a `pg_sleep(5)` check's backend outlived the refusal).

What it rests on:

- Documented: the `Client` pool option and `Client#connect(callback)`.
- Undocumented, held by the probes below and by tests against the real
  pg-pool: the connect timer is cleared only in the connect callback and, on
  firing, destroys `client.connection.stream`; pg-pool's own `timedOut` branch
  answers a requester whose deadline passed.
- Undocumented, read from source: pg-pool attaches its idle listener to a
  failed client and never removes it, stops counting a connection when it is
  called back, and does not end a client whose connect failed.

Prove it:

- Use a live database, the real pg-pool and a deliberately mis-bound
  connection. Observe server-side (a row that appears in the other schema),
  not the caller's return value.
- Keep a positive control: the old wiring (`pool.on('connect')`) must fail the
  same test, or a probe that has stopped reproducing the defect passes vacuously.
- Run every probe under the production runtime (N8).

## Connection settings: pin everything a connection is told

A pg connection's settings come from three places: the config you pass, the
process environment and the server. pg trusts all three.

### N4. pg sends no TLS server name to an IP host

- **Belief:** `ssl: { rejectUnauthorized: true, ca }` verifies the server.
- **Fact:** pg sets `servername` only when `net.isIP(host) === 0`
  (`connection.js`). With none, Node checks the certificate against
  `localhost` and Bun checks no name at all (`bun-traps`, runtime divergences).
- **Proof (run):** against an address, any certificate the trusted root signed
  was accepted; a stand-in server took both passwords the service held.
- **Fix:** refuse an IP host with TLS, and connect by the name the certificate holds.

### N5. pg answers a cleartext password request from any server

- **Belief:** SCRAM and channel binding keep the password off the wire.
- **Fact (read from source):** `_handleAuthCleartextPassword` sends the
  password with no check, and `enableChannelBinding` is consulted only on the
  SCRAM path (`client.js`). Whoever the client is talking to can ask for the
  password in the clear and receive it.
- **Fix:** the password is exactly as safe as the TLS identity check (N4).

### N6. Empty or falsy config fields are filled from `PG*` variables

- **Belief:** a field set to `''` or `0` in the config is what the connection uses.
- **Fact (read from source):** `val()` returns `config[key]` only when it is
  truthy, so a missing field and a falsy one alike are read from `PG<KEY>`.
  `ssl` is read from `PGSSLMODE` whenever `ssl` is undefined, and `no-verify`
  there becomes `{ rejectUnauthorized: false }` (`connection-parameters.js`).
- **Proof:** read from source. Hold it with a test: set `PGSSLMODE=no-verify`
  and a `PGOPTIONS` in the test's environment, and assert neither reaches the session.
- **Fix:** pass every field, `ssl: false` included, and refuse an empty one.

### N7. A pool's `options` displaces `PGOPTIONS`

- **Belief:** `PGOPTIONS` adds to whatever startup options the pool sends.
- **Fact:** `PGOPTIONS` is read only when the pool sends no `options` of its own.
- **Proof (run):** a test that started its session as another role through
  `PGOPTIONS` kept passing, against a session that no longer did, once the pool
  began sending startup options.
- **Fix:** pin session settings as startup `options` (they outrank a role's and
  a database's defaults), read them back on the first checkout
  (`SHOW default_transaction_isolation`) and refuse a session holding anything
  else. For per-role session state a test needs, use `ALTER ROLE ... SET`,
  which survives the pool's `options`.

### N8. A pool `'error'` with no listener: a crash under Node, silence under Bun

- **Belief:** a probe that runs clean under Bun shows the code is safe.
- **Fact:** a pooled idle client whose backend is terminated emits `'error'`
  on the pool. With no `pool.on('error')` listener that is an uncaught
  exception under Node and is swallowed under Bun.
- **Proof (run):** uncaught under Node v26.5.0, silent under Bun 1.3.6; a
  Bun-run probe falsely reported "silent". The silence is specific to where
  pg raises it, inside its socket's `'data'` handler; a plain unlistened
  `'error'` exits 1 on Bun too (`bun-traps`, runtime divergences, D3).
- **Fix:** always attach `pool.on('error', ...)`, and run every probe under the
  production runtime.

## Examples

Pool configuration that leaves nothing to the environment (from the measured
service, names neutral):

```ts
import { isIP } from 'node:net'

// Postgres splits a startup `options` value on unescaped spaces.
const PINS = { default_transaction_isolation: 'read committed', log_parameter_max_length_on_error: '0' }
const options = Object.entries(PINS)
  .map(([name, value]) => `-c ${name}=${value.replaceAll(' ', '\\ ')}`)
  .join(' ')

function poolConfig(c: { host: string; port: number; database: string; user: string; password: string; ca?: string; local: boolean }) {
  if (!c.local && isIP(c.host) !== 0) throw new Error('TLS needs the name the certificate holds, not an address')
  return {
    host: c.host, port: c.port, database: c.database, user: c.user, password: c.password,
    ssl: c.local ? false : { rejectUnauthorized: true, ...(c.ca === undefined ? {} : { ca: c.ca }) },
    options,
  }
}
```

TLS proof: serve a certificate for another name, signed by the trusted root.
Connect by address, then by name: both must be refused, the first by the
address refusal and the second by the name check.

The checkout gate, built from the six details above:

```ts
import pg from 'pg'

declare function check(client: pg.Client): Promise<void>   // yours: rejects to refuse
declare function log(err: Error): void
const CHECK_TIMEOUT_MS = 2000                               // detail 6

class GatedClient extends pg.Client {
  // types simplified; the promise form is routed through the callback form (detail 4)
  connect(callback?: (err: Error | null) => void): any {
    if (callback === undefined) {
      return new Promise((resolve, reject) => this.connect((err) => (err ? reject(err) : resolve(this))))
    }
    let answered = false
    const answer = (err: Error | null) => { if (!answered) { answered = true; callback(err) } }   // detail 2
    let refused = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const refuse = (reason: Error) => {
      if (refused || answered) return
      refused = true
      this.end(() => { clearTimeout(timer); answer(reason) })                   // detail 5: answer after the close
    }
    const closed = () => refuse(new Error('connection closed during the checkout check'))
    this.on('error', refuse)                                                     // detail 1: stays on after a refusal
    this.on('end', closed)
    super.connect((err: Error | null) => {
      if (err) return answer(err)                                                // detail 3: truthiness
      timer = setTimeout(() => {
        refuse(new Error('checkout check timed out'))
        this.connection.stream.destroy()                                         // do not wait for the server to close
      }, CHECK_TIMEOUT_MS)
      Promise.resolve().then(() => check(this)).then(
        () => {
          if (refused) return
          clearTimeout(timer)
          this.off('error', refuse)
          this.off('end', closed)
          answer(null)
        },
        (reason) => refuse(reason instanceof Error ? reason : new Error(String(reason))),
      )
    })
  }
}

const pool = new pg.Pool({ Client: GatedClient, connectionTimeoutMillis: 2000 })
pool.on('error', (err) => log(err))                                              // N8
```

Measured on pg 8.23.0 and pg-pool 3.14.0 under Node 26.12 and Bun 1.3.6, with
the class body above verbatim, against an in-memory protocol peer and a
throwaway PostgreSQL 18.1 cluster. Every case left no uncaught exception, no
pool `'error'`, a `totalCount` of 0 after a refusal, and a `pool.end()` that
returned:

- the check passed: handed out, and the first query answered;
- the check rejected (wrong `search_path`): the refusal, in 4 ms;
- the backend terminated (`pg_terminate_backend`) during the check: rejected
  at 204 ms with "terminating connection due to administrator command";
- the check's query outlived a 300 ms `connectionTimeoutMillis`: rejected at
  301 ms, "Connection terminated due to connection timeout";
- a check that never settles, with `connectionTimeoutMillis: 0` and a 300 ms
  gate timer: rejected at 304 ms, also against a peer that ignores Terminate;
- a check passing at 400 ms against a 100 ms pool deadline: rejected at 102 ms,
  where the earlier `hold`-only sketch handed out a dead client at 406 ms.

This is the probe-proven shape, not a production record: hold your own copy
with the live tests under "Prove it".
