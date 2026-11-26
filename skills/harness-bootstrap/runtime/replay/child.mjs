// harness replay: the children it starts (harness v14, slice S3, C6). [M] mechanism (ships as-is).
/**
 *   replayEnv(tmp, runtimeDir) -> { env, home, bin }
 *   runCaptured(cmd, args, { cwd, env, timeoutMs }) -> Promise<{ code, signal, out, err, timedOut }>
 *   killLive() SIGKILLs the group of every child runCaptured started that is still live
 *
 * Every child of the replay (git, both run-gates copies, the cells children and the harness CLI they
 * reach) runs with an env built here from nothing: HOME, HARNESS_HOME and HARNESS_LEASE_DIR in the
 * replay's temp dir, git's system and global config off, TMPDIR the temp dir, and PATH with a temp bin
 * first whose `harness` is `exec <node> <runtimeDir>/runtime/harness.mjs "$@"`. Nothing of the caller's
 * env passes but PATH: no NODE_*, no GIT_*, no RUN_GATES_*, no HARNESS_ROLE (DEC-40: the replay is a
 * harness check, so the caller's NODE_* is never restored).
 * runCaptured runs a child in a process group of its own (detached) and kills the group on the bound
 * and again when the child is done; timedOut is true when the bound ended it. out and err are decoded as
 * UTF-8 across chunk boundaries (a multi-byte character split between two reads is not U+FFFD). Each live child's pid is
 * kept (added at spawn, removed once its group is killed at its end), so replay's TERM, INT and HUP
 * handlers (replay.mjs) can kill every group with killLive before the replay dies.
 * Known limit: a SIGKILL of the replay itself runs no handler, so its children (each in a group of its
 * own) are left to their own end: a caller that stops a replay sends TERM first.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const shq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

export function replayEnv(tmp, runtimeDir) {
  const home = path.join(tmp, 'home');
  const bin = path.join(tmp, 'bin');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(bin, { recursive: true });
  const shim = path.join(bin, 'harness');
  fs.writeFileSync(shim, `#!/bin/sh\nexec ${shq(process.execPath)} ${shq(path.join(runtimeDir, 'runtime', 'harness.mjs'))} "$@"\n`, { mode: 0o755 });
  const env = {
    PATH: [bin, path.dirname(process.execPath), process.env.PATH || '/usr/bin:/bin'].join(':'),
    HOME: home,
    HARNESS_HOME: path.join(home, 'harness-home'),
    HARNESS_LEASE_DIR: path.join(home, 'leases'),
    TMPDIR: tmp,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: os.devNull,
  };
  return { env, home, bin };
}

function killGroup(pid) {
  if (!pid) return;
  try {
    process.kill(-pid, 'SIGKILL');
  } catch {
    // the group is gone
  }
}

const LIVE = new Set();

export function killLive() {
  for (const pid of LIVE) killGroup(pid);
  LIVE.clear();
}

export async function runCaptured(cmd, args, { cwd, env, timeoutMs = 120000 } = {}) {
  let child;
  let timer = null;
  let timedOut = false;
  try {
    return await new Promise((resolve) => {
      let out = '';
      let err = '';
      child = spawn(cmd, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
      if (child.pid) LIVE.add(child.pid);
      // decode as UTF-8 across chunks: a character split between two reads stays one character
      child.stdout.setEncoding('utf8');
      child.stderr.setEncoding('utf8');
      child.stdout.on('data', (b) => (out += b));
      child.stderr.on('data', (b) => (err += b));
      timer = setTimeout(() => {
        timedOut = true;
        killGroup(child.pid);
      }, timeoutMs);
      child.on('error', (e) => resolve({ code: 127, signal: null, out, err: `${err}${e.message}\n`, timedOut }));
      child.on('close', (code, signal) => resolve({ code, signal, out, err, timedOut }));
    });
  } finally {
    if (timer) clearTimeout(timer);
    if (child) {
      killGroup(child.pid);
      LIVE.delete(child.pid);
    }
  }
}
