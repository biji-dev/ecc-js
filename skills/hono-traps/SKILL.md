---
name: hono-traps
description: "Use when a Hono error handler, middleware or route replaces a response (c.res = ..., app.onError, notFound, HTTPException), when a header or Set-Cookie set before a throw shows up on the error response, when a response a handler returned or assigned to c.res is ignored or a 404 replaces it, when an outer middleware reads the wrong c.error after app.route() mounts a sub-app, when overlapping route prefixes run each other's handlers or a wider route answers for a narrower one, or when an HTTPException leaks an error message to the client. Measured on hono 4.13.12: the c.res setter copies the old response's headers and cookies, c.json() and c.text() start from headers set with c.header() before any response existed, a response a middleware returns after next() is ignored while an error handler's return is applied, a sub-app runs inside its own onError, and matching routes run in registration order until one returns without calling next()."
when_to_use: "Writing or reviewing a Hono onError, notFound or HTTPException path, a middleware that replaces c.res after next(), sub-app mounting with app.route(), or a route-prefix layout; most of all where a response header or cookie carries a session or a tenant."
metadata:
  origin: ecc-js
  version: 1
  packages:
    - hono
  tested:
    hono: ["4.13.12"]
---

# hono-traps

Facts about Hono that contradict the obvious reading of its API. Each was
measured on hono 4.13.12 served by `@hono/node-server` 2.1.5, with unit tests
and by reading `dist/context.js`, `dist/compose.js` and `dist/hono-base.js`.
Re-read those three files, and re-run the proofs under Examples, on any hono
upgrade: a release can fix a trap, and an unversioned trap becomes a false claim.

## When to Use

- Writing an `app.onError`, a `notFound` handler, or code that throws `HTTPException`.
- A middleware that replaces `c.res` after `await next()`.
- A cookie or header set before a throw appears on the error response.
- A handler's returned response is not what the client receives.
- Mounting sub-apps with `app.route(prefix, subApp)`, or an outer layer that reads `c.error`.
- Two route groups share a prefix (`/admin` beside `/admin/users`).

## How It Works

Each trap: the wrong belief, the fact, the proof, the fix.

### Replacing a response

#### 1. Assigning `c.res` copies the response it replaces

- **Belief:** `c.res = next` swaps one response for another.
- **Fact:** when a response already exists, the setter copies every header
  except `content-type` from the old response onto the new one. For
  `set-cookie` it deletes the new response's cookies and appends the old
  response's in their place (`context.js`).
- **Also:** headers set with `c.header()` or `setCookie()` **before** any
  response existed are kept on the context (`#preparedHeaders`), and
  `c.json()`, `c.text()` and `c.body()` start every new response from them
  (`#newResponse` in `context.js`; run for `c.json()`). `c.res = undefined`
  drops the old response but not those headers.
- **Proof:** a cookie set before a throw rode on the 500 in a unit test, and on
  a 409 in review. A header naming another tenant rides the same way. A probe
  on 4.13.12, with a session cookie and an `X-Tenant` set before the throw:
  an `onError` that drops `c.res` and answers with `c.json(...)` still sent
  both, from a middleware before `next()`, from a lone handler, and from a
  handler whose response a later layer threw over; one that answers with
  `new Response(...)` sent neither in all three; without `c.res = undefined`
  the `new Response(...)` still carried both in the third.
- **Fix:** assign `c.res = undefined` first, then install a replacement built
  with `new Response(...)` and only the headers you choose, not with the
  context's `c.json()`, `c.text()` or `c.body()`. Do this before every error,
  404 or `HTTPException` response.

#### 2. A middleware's response returned after `next()` is ignored; an error handler's is applied

- **Belief:** whatever a handler or middleware returns becomes the response.
- **Fact:** it depends on the dispatch path.
  - With middleware in front of the route, `compose` applies a returned
    response only while `finalized` is false (`compose.js`). Any assignment to
    `c.res`, `undefined` included, sets it, and so does `compose` applying the
    route's return. A middleware that returns before `next()` is applied. One
    that returns after `next()` is ignored. One that sets `c.res = undefined`
    and then returns sends an empty 200 that still carries the headers set
    with `c.header()` (trap 1). A route handler that assigns `c.res` and
    returns another response sends the assigned one.
  - The error handler's return is always applied. `compose` assigns it under
    its error flag, through the setter, which copies the old response's
    headers unless the handler dropped `c.res` first (trap 1). A lone
    handler's error goes to `#handleError`, which returns it directly
    (`hono-base.js`).
  - A lone handler (no middleware matched) has its return used directly,
    even when it assigned `c.res` to something else. A lone synchronous
    handler that assigns `c.res` and returns nothing sends a 404: the
    dispatcher falls to the not-found handler on an `undefined` return
    (`hono-base.js`). An async one falls back to `c.res`.
- **Proof:** a probe on 4.13.12 recorded status, body and `Set-Cookie` per case:
  - A middleware that returned before `next()` sent the replacement.
  - One that returned after `next()` sent the route's body.
  - One that cleared `c.res` and then returned sent a 200 with an empty body
    and the route's cookie.
  - One that cleared and assigned `c.res` sent the replacement.
  - A lone handler that assigned one response and returned another sent the
    returned one; behind a pass-through middleware it sent the assigned one.
  - An `onError` that only returned `new Response(...)` sent it in three
    layouts: a lone handler, a route behind middleware, and a later layer
    throwing over a response. In the last layout, without
    `c.res = undefined`, it also carried the old response's cookie.
  - A route handler that assigned a 418 to `c.res` and returned nothing sent
    404 when alone and synchronous, and 418 when async or behind middleware.
    With `return c.res` after the assignment it sent 418 on all four paths. A
    middleware that cleared and assigned `c.res` after `next()` sent 418 with
    or without `return c.res`, alone and in front of a route.
- **Fix:** whatever replaces the response assigns it to `c.res` and then
  returns `c.res`. That works on every path above: the assignment wins where
  `compose` ignores the return, and the return wins on the lone-handler path.
  A middleware that replaces the response after `next()` drops `c.res` first
  (`c.res = undefined`, trap 1); returning alone does nothing there. An error
  handler does the same. A route handler never assigns one response and
  returns another.

### Errors and mounting

#### 3. `app.route(prefix, subApp)` runs a sub-app inside its own error handler

- **Belief:** an error thrown in a mounted sub-app reaches the outer app as thrown.
- **Fact:** each route of a sub-app with a non-default `onError` is wrapped in
  `compose([], app.errorHandler)` (`hono-base.js`). A second error raised there
  overwrites `c.error`.
- **Proof:** an outer layer reading `c.error` saw the second error, not the first.
- **Fix:** where an outer layer reads `c.error`, do not mount groups with
  `app.route()`. Register them on a narrow router you control: the route
  methods only, with no `onError`, `use` or `route`.

#### 4. Matching routes run in registration order, and only `next()` runs the next one

- **Belief:** the most specific route handles the request.
- **Fact:** the router returns every matching handler in registration order,
  and `compose` runs the first. A handler that returns without calling
  `next()` ends the chain, so a wider pattern registered first (`/admin/*`,
  `/admin/:id`) answers for a narrower route registered later
  (`/admin/users`), which never runs. A handler that calls `next()` dispatches
  the next match, runs around it, and reads `c.error` after it.
- **Proof:** `compose.js` (4.13.12) dispatches index `i + 1` only from the
  `next` it passes in. A probe on `/admin/users`: a returning `/admin/*`
  registered first ran alone; registered second, it never ran; `/admin/:id`
  registered first answered; an `app.all('/admin/*')` that awaited `next()`
  ran before and after `/admin/users` and read its error from `c.error`. In
  review, with `/admin` beside `/admin/users`, one group's handler wrapped the
  other's in that last way.
- **Fix:** register a specific route before any wider pattern that also
  matches it. Where a group's handler or middleware calls `next()` around its
  routes and reads `c.error`, refuse at boot a second group whose prefix
  overlaps it. Keep paths to literal segments and `:name` parameters.

#### 5. An `HTTPException` at 500 or above sends its message to the client

- **Belief:** `HTTPException` is a safe way to answer with an error status.
- **Fact:** the exception's `message` becomes the response body.
- **Proof:** `new HTTPException(500, { message: e.message })` sent a database
  error's text to the client.
- **Fix:** treat an `HTTPException` at 500 or above as an error, not a chosen
  answer: log the detail and send a fixed body.

## Examples

An error handler that drops the old response and builds its own without the
context's helpers:

```ts
app.onError((err, c) => {
  report(err)                      // detail goes to the log, never to the body
  c.res = undefined                // drop the old response first, or its headers and cookies are copied
  c.res = new Response(JSON.stringify({ code: 'internal' }), {   // not c.json(): it reuses headers set before
    status: 500,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  })
  return c.res                     // an error handler's return is applied too (trap 2)
})
```

On hono 4.13.12 this handler sent no `Set-Cookie` and no `X-Tenant` in the
three layouts of trap 1's probe; the same handler answering with `c.json()`
sent both in all three.

Proofs to keep in the suite:

- Set a cookie in a middleware before `next()`, throw in the handler, and
  assert the error response carries no `Set-Cookie`. Answer with `c.json()`
  instead and watch the test fail.
- Set a cookie in a handler that returns, throw from a middleware after
  `next()`, and assert the same. Remove the `c.res = undefined` line and watch
  the test fail.
- Where a group calls `next()` around its routes, mount a second group under
  its prefix and assert boot refuses it.
- Throw an error whose message holds a marker string and assert the 500 body
  does not contain it.
