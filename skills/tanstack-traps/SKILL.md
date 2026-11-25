---
name: tanstack-traps
description: "Use when working with TanStack Query v5 (@tanstack/react-query) or TanStack Router / Start file-based routes, and: a query in an error state still shows the stale error after invalidateQueries() and a fresh mount, a QueryCache onError handler loops refetching, sign-out sends a route guard to the wrong screen, void mutateAsync() logs an unhandled rejection, or a new dot-named route file (parent.$id.child.tsx) renders its parent page and the screen ends in a 'fetch failed' error boundary instead of a routing error. Measured on @tanstack/react-query 5.103.2, @tanstack/react-router 1.170 and @tanstack/react-start 1.168."
when_to_use: "Building a mutation whose success must refresh session or workspace state, a global QueryCache error handler, a sign-out flow, a mutate vs mutateAsync call site, or adding a TanStack Router file route next to an existing page."
metadata:
  origin: ecc-js
  version: 1
  packages:
    - "@tanstack/react-query"
    - "@tanstack/query-core"
    - "@tanstack/react-router"
    - "@tanstack/react-start"
    - "@tanstack/router-plugin"
  tested:
    "@tanstack/react-query": ["5.103.2"]
    "@tanstack/query-core": ["5.103.2"]
    "@tanstack/react-router": ["1.170"]
    "@tanstack/react-start": ["1.168"]
---

# tanstack-traps

TanStack Query and Router behaviours that each cost a live debugging round.
Query facts were measured against `@tanstack/react-query` and
`@tanstack/query-core` 5.103.2 in a browser smoke run; router facts against
TanStack Start 1.168 with Router 1.170 in a two-route app. Re-measure on an
upgrade.

## When to Use

- A mutation's success must refresh a query that may be in an error state
  (session, current user, active workspace).
- Writing a global error handler on the `QueryCache`.
- Implementing sign-out or any session-ending flow.
- Choosing between `mutate` and `mutateAsync` at a call site.
- Adding a file route whose name extends an existing page's
  (`orders.$orderId.receipt.tsx` beside `orders.$orderId.tsx`).
- A page ends in the router's error boundary reading "fetch failed" right
  after a route was added.

## How It Works

Each trap: the wrong belief, the fact, the proof, the fix.

### TanStack Query v5

#### 1. An invalidated query in an error state can stay an error on the next mount

- **Belief:** `invalidateQueries()` then navigating to a page that uses the
  query shows fresh data.
- **Fact:** `invalidateQueries()` marks queries stale and refetches only those
  with **active observers**. A query whose cached state is an error and which
  had no observer at invalidate time (its component was unmounted) was still
  read as the cached error after a fresh mount.
- **Proof:** after a successful "switch workspace" mutation, navigating to the
  guarded route bounced back on a stale 401 while the current-user endpoint
  answered 200 on the wire (5.103.2). The exact mount path was not isolated:
  in query-core 5.103.2 `shouldLoadOnMount` skips an errored query with no data
  only when `retryOnMount` resolves false, which react-query sets under
  `suspense` or `throwOnError` until an error boundary resets; a guard that
  reads the cache outside an observer gets no mount fetch at all.
- **Fix:** when a mutation's success must refresh a query that may be an error,
  `await queryClient.refetchQueries({ queryKey })` (an active fetch) before
  navigating, not `invalidateQueries()` alone.

#### 2. A `QueryCache` `onError` that invalidates the failing query's own key loops

- **Belief:** a global "on 401, refetch the current user" handler is safe.
- **Fact:** if the current-user query's own 401 also triggers it, the cycle is
  error, invalidate, refetch, error, forever.
- **Proof:** found in a live smoke round against 5.103.2.
- **Fix:** exclude the query itself:
  `if (error instanceof Unauthorized && query.queryKey[0] !== 'currentUser') ...`

#### 3. After sign-out, `invalidateQueries()` races, `clear()` leaves a mounted guard on the old user, and `initialData` survives `resetQueries()`

- **Belief:** invalidating or clearing everything on sign-out sends the guard
  to sign-in.
- **Fact:** a query that has previous data keeps `status: 'success'` **during**
  a refetch (query-core's fetch state). After an invalidating sign-out, the
  current-user and organization queries race their refetches, and a guard
  reading "user error + organizations success" mid-race routes to the wrong
  screen. `queryClient.clear()` only removes queries from the cache: it does
  not notify their observers, so a guard that stays mounted keeps rendering
  the old user's `success` result until something re-renders it.
  `resetQueries()` returns every query to its initial state, notifies its
  observers and refetches the active ones. For a query with no `initialData`
  option the guard sees `pending`, then the query's own 401, and never the old
  session's `success`. The initial state of a query built with `initialData`
  **is** that data, so `resetQueries()` brings the old user back as
  `success` during the refetch and keeps it in `data` after the 401. The
  option also re-seeds a query that an observer rebuilds after
  `removeQueries()` or `clear()`, so those bring the old user back too.
- **Proof:** in a live smoke round against 5.103.2, with invalidation the
  guard's destination depended on which refetch finished first. A probe
  (`@tanstack/react-query` 5.103.2, React 19.3.0, jsdom; user query 401 at
  20 ms, organizations at 60 ms) rendering a mounted guard through sign-out:
  `invalidateQueries()` rendered `user success/fetching, orgs success/fetching`,
  then `user error, orgs success/fetching`; `clear()` rendered nothing new and
  stayed on `home(user-1)` with the cache already empty; `resetQueries()`
  rendered `pending/fetching` for both, then `user error, orgs pending`, then
  both `error`, with the cached user gone. A guard mounted after `clear()`
  behaved like `resetQueries()`. The same probe with the user query seeded:
  `placeholderData: keepPreviousData`, a `setQueryData` before mount, and a
  `hydrate()` of a dehydrated server client all behaved like the unseeded
  query under `resetQueries()`; `initialData` rendered
  `user success/fetching data=user-1`, then `user error data=user-1`, and
  left the old user cached. `removeQueries()` on the session key followed by
  `resetQueries()`, and `clear()` followed by a remount, both put the old user
  back as `success` with no refetch (the probe sets `staleTime: Infinity`),
  and the guard went to `no-organization`.
- **Fix:** sign-out awaits `resetQueries()`, and the session query carries no
  `initialData` option: seed it with `setQueryData` or hydration instead. Use
  `clear()` only where the guard mounts after it (the sign-out remounts the
  guarded tree). A workspace switch wants invalidation, because its data
  survives the switch.

#### 4. `mutateAsync` rejections are yours to catch

- **Belief:** `void mutateAsync(vars)` is a fire-and-forget `mutate`.
- **Fact:** `mutateAsync` rethrows on failure, so `void mutateAsync(...)` is a
  floating rejection: a console error on the ordinary failure path (a mistyped
  one-time code).
- **Proof:** a console error on every wrong-code submission in a live smoke
  round (5.103.2). The rethrow is `mutateAsync`'s documented difference from
  `mutate`; the trap is reading it as optional.
- **Fix:** use `mutate(vars, { onSuccess })` for the same sequencing, with
  errors surfacing through the mutation state; or `await` `mutateAsync` inside
  a `try`.

### TanStack Router file routes

#### 5. A dot-child of a leaf route renders its parent, and fails as "fetch failed"

- **Belief:** `orders.$orderId.receipt.tsx` beside the page
  `orders.$orderId.tsx` adds a sibling page at `/orders/$orderId/receipt`.
- **Fact:** the dot convention nests. The generated tree mounts the new route
  as a **child** of the page (`getParentRoute: () => OrdersOrderIdRoute`,
  `path: '/receipt'`), and a page that renders no `<Outlet/>` can never render
  its children. Both URLs serve the parent page. The failure is misdirected:
  SSR matches the parent and ships its HTML, hydration's client-side match
  disagrees, and the screen resolves to the router's error boundary reading
  **"fetch failed"**, which reads as a network or server bug.
- **Proof:** Start 1.168 with Router 1.170: both `/orders/X` and
  `/orders/X/receipt` served the parent page, and the child component was
  unreachable.
- **Fix:** the trailing-underscore form, `orders.$orderId_.receipt.tsx`. The
  `_` ends the layout scope: the route keeps the URL
  `/orders/$orderId/receipt` but mounts independently (in the measured app the
  generator wired its parent to the root and rewrote the file's
  `createFileRoute` id to `/orders/$orderId_/receipt`). When the child should
  really nest, turn the page into a layout: move its component to
  `orders.$orderId.index.tsx` and let `orders.$orderId.tsx` render `<Outlet/>`.
- **The tell:** in `routeTree.gen.ts`, the new route's `getParentRoute` names a
  page rather than a layout.

## Examples

Refresh a possibly-errored query before navigating:

```ts
const switchWorkspace = useMutation({
  mutationFn: api.setActiveWorkspace,
  onSuccess: async () => {
    await queryClient.refetchQueries({ queryKey: ['currentUser'] })  // not invalidateQueries alone
    navigate({ to: '/' })
  },
})
```

Sign-out:

```ts
await api.signOut()
await queryClient.resetQueries()   // mounted observers back to pending, then each refetch's 401
```

This holds only while the session query has no `initialData` option (trap 3):
with one, the reset restores the seeded user as `success`.

Testing a new route (trap 5): assert the child page's own text in a real
browser. `curl` alone is not enough, because SSR serves the parent's HTML for
the child's URL and nothing turns red until the component's own text is
asserted after hydration.
