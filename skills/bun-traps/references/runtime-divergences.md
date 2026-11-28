# Bun and Node diverge under node:http, tls, events and timers

Measured on Bun 1.3.6 against Node 22 to 26.5, with a `node:http` server
(`@hono/node-server` 2.1.5) and vitest 3.2.7. Each row of the original
comparison was green on one runtime and broken on the other, in a service that
ships on Bun while its suites had only run on Node. Each trap: the wrong
belief, the fact, the proof, the fix. Re-measure all of it on a runtime upgrade.

| Behaviour | Node | Bun 1.3.6 |
|---|---|---|
| `server.close(cb)` after a kept-alive connection carried a request answered after an `await`, body unread | calls back when the connections close | never calls back |
| `Connection: close` on a kept-alive response | closes the connection after it | only asks the client; the socket stays open |
| The socket handed to `'upgrade'` | its `'error'` listener removed: a write to a reset client is an uncaught `EPIPE` | errors swallowed; a `400` you write is not sent |
| No `'upgrade'` listener | not measured | request never answered; holds a stop open |
| `'error'` emitted with no listener inside a socket's `'data'` handler (a pg pool's, among them) | uncaught exception | handed to the socket's `'error'` listener when it has one; outside that handler, uncaught as on Node |
| `timer.hasRef()` after the timer fired | unchanged | `false` |
| TLS `ca` | replaces the default store: pins the root | added to the bundled roots and to the env-named stores |
| `tls.connect({ socket })` with no `servername` | checks the certificate against `localhost` | checks no name |

## D1. `server.close(cb)` may never call back on Bun

- **Belief:** a graceful stop can await `server.close`'s callback.
- **Fact:** on Bun, once a kept-alive connection has carried a request answered
  after an `await` with its body unread, the callback never comes.
  `Connection: close` on the response does not help: Bun only asks the client,
  and the socket stays open.
- **Proof:** a row of the two-runtime comparison: the stop hung on Bun 1.3.6
  and completed on Node.
- **Fix:** bound the stop by its own timers and close connections yourself.
  Keep both timers referenced: unreferenced, the process drained out mid-stop
  with exit 0 and no pool ended.

  ```ts
  // a sketch: delay, withTimeout and inFlightDone are yours
  server.close()                              // stop accepting; never await its callback
  server.closeIdleConnections()
  await Promise.race([inFlightDone, delay(DRAIN_MS)])
  server.closeAllConnections()                // what closes a kept-alive socket on Bun
  await withTimeout(pool.end(), CLOSE_MS)     // pg-pool's end waits for every checked-out client
  ```

## D2. The `'upgrade'` socket: a crash on Node, silence on Bun

- **Belief:** a server with no WebSocket support can ignore Upgrade requests,
  and a refusal written to the socket reaches the client.
- **Fact:** Node removes the socket's own `'error'` listener before handing it
  to `'upgrade'`, so a write to a client that reset raises an uncaught `EPIPE`
  and exits the process. Bun swallows the error and does not send a `400` you
  write; the socket just closes. With no `'upgrade'` listener, Bun never
  answers the request, and it holds a stop open.
- **Proof:** on Node, 5 of 5 resets in a unit test and 3 of 3 live exited 1; on
  Bun, 600 of 600 resets survived.
- **Fix:** always listen for `'upgrade'`, and for the socket's errors before
  writing to it:

  ```ts
  server.on('upgrade', (_req, socket) => {
    socket.on('error', () => {})              // Node removed its own; a reset would end the process
    socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n')
  })
  ```

  Prove it **on Node**: reset the client before the server writes
  (`client.resetAndDestroy()`) and assert the server still answers. Bun passes
  with the listener gone.

## D3. A throw inside a socket's `'data'` handler: uncaught on Node, handed to the socket on Bun

- **Belief:** a probe that runs clean under Bun shows the code handles errors.
- **Fact:** Bun 1.3.6 does not swallow unhandled `'error'`s in general. A plain
  EventEmitter emitting `'error'` with no listener, synchronously, from a
  timer or from a socket's `'close'` handler, exits 1 on Bun as on Node. What
  differs is an exception thrown inside a `net.Socket` `'data'` handler: Bun
  hands it to that socket's `'error'` listeners when it has one, and Node
  leaves it uncaught. pg reads the server's messages in such a handler
  (`pg-protocol`, `stream.on('data', ...)`) and always listens for its socket's
  `'error'`, so a pg pool's `'error'` with no pool listener is uncaught on Node
  and silent on Bun.
- **Proof:** a pg pool whose idle client's backend was terminated: uncaught
  under Node v26.5.0, silent under Bun 1.3.6, so a Bun-run probe falsely
  reported "silent". Re-run on Bun 1.3.6 and Node 26.12: the pg case exited 0
  on Bun and 1 on Node; `new EventEmitter().emit('error', ...)` exited 1 on
  both, synchronously, in a timer and in a socket `'close'` handler; the same
  emit in a socket `'data'` handler exited 1 on Bun without a socket
  `'error'` listener and 0 with one, which received the exception.
- **Fix:** attach `'error'` listeners everywhere, and run probes under the
  production runtime. A test that proves a crash raised inside a socket's
  data path (a pg pool's `'error'` among them) is a Node test: skip it on Bun
  and name the reason. Keep other crash tests on both runtimes.

## D4. `timer.hasRef()` is `false` on Bun once the timer has fired

- **Belief:** `hasRef()` reports whether you unreferenced the timer.
- **Fact:** after the timer fires, Bun reports `false`; Node is unchanged.
- **Proof:** a row of the two-runtime comparison (Bun 1.3.6, Node 22 to 26.5).
- **Fix:** read a timer while it is pending, or track its state yourself.

## D5. A TLS `ca` does not pin a root on Bun

- **Belief:** `{ ca }` limits trust to that root, as on Node.
- **Fact:** Bun **adds** `ca` to its bundled roots and to whatever
  `NODE_EXTRA_CA_CERTS`, `SSL_CERT_FILE` and `SSL_CERT_DIR` name, all read with
  no flag.
- **Proof:** measured for a root those variables name; inferred, not measured,
  for the bundled public roots.
- **Fix:** before sending a credential, check the chain against the root
  yourself; or make sure none of the three variables is set and accept the
  bundled roots; or use a name no public root will certify.

## D6. `tls.connect({ socket })` with no `servername` checks no name on Bun

- **Belief:** `rejectUnauthorized: true` verifies the server's identity.
- **Fact:** with no `servername`, Node checks the certificate against
  `localhost` and Bun checks no name at all. node-postgres connects this way
  to an IP host (`postgres-traps`, node-postgres reference, N4).
- **Proof:** measured on both runtimes; through pg, a stand-in server with a
  certificate for another name, signed by the trusted root, was accepted.
- **Fix:** connect TLS by name, never by IP address, wherever the
  certificate's name matters: neither runtime checks the name you meant.
