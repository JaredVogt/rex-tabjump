import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
import { tabKey } from "./hop.ts";
import type { Tab } from "./tabs.ts";

test("one worker preloads locally, reuses the page, and scopes actions to the current opening", { timeout: 12000 }, async t => {
  const dir = mkdtempSync(join(tmpdir(), "tabjump-picker-"));
  const executable = (file: string, source: string) => {
    const path = join(dir, file);
    writeFileSync(path, "#!/bin/sh\n" + source, { mode: 0o700 });
    return path;
  };
  // Stand in for the native window. Its private commands go to the test
  // over stderr, never onto the HTTP server or Rex's stdout pipe.
  const helper = executable("picker", `
    while read -r line; do
      printf '%s\\n' "$line" >&2
      case "$line" in *'"load"'*)
        for i in $(seq 1 250); do [ -e "$HOME/ready" ] && break; sleep 0.01; done
        echo ready ;;
      esac
    done
  `);
  executable("rex", `
    echo "$*" >> "$HOME/calls"
    case "$1" in
      do) cat "$HOME/list" ;;
      hosts) echo '{"hosts":[]}' ;;
      *) echo '{}' ;;
    esac
  `);
  function list(...names: string[]) {
    const windows = names.map(name => ({
      window_id: "window:" + name, label: name,
      layers: [{ kind: "tiled", blocks: [{ block_id: "block:" + name }] }],
    }));
    writeFileSync(join(dir, "list"), JSON.stringify({
      sessions: [{ session_id: "session:test", label: "test", view: { windows } }],
    }));
  }
  list("a", "b");
  const child = spawn(process.execPath, ["tabjump-web.ts", "--warm", helper], {
    cwd: import.meta.dirname,
    env: {
      PATH: process.env.PATH, HOME: dir, REX_BIN_DIR: dir, REX_BLOCK: "block:b",
      TABJUMP_REXWEB: executable("web", "echo '{}'"),
      // No background art: the checkout's own, if any, changes the page.
      TABJUMP_ART_DIR: dir,
    },
    signal: t.signal,
  });
  const exited = once(child, "exit");
  t.after(async () => {
    if (child.exitCode === null) child.kill();
    await exited;
    rmSync(dir, { recursive: true, force: true });
  });
  const output = createInterface({ input: child.stderr })[Symbol.asyncIterator]();
  const command = async () => {
    const line = await output.next();
    assert.ok(!line.done, "worker exited before sending a command");
    return JSON.parse(line.value);
  };
  const calls = () => readFileSync(join(dir, "calls"), "utf8");
  const input = (value: object) => child.stdin.write(JSON.stringify(value) + "\n");
  const messages = child.stdout[Symbol.asyncIterator]();
  assert.equal(String((await messages.next()).value), "?");
  child.stdin.write("pong\n");
  const { load } = await command();
  const request = (path: string, data?: object) => fetch(new URL(path, load), data && {
    method: "POST", headers: { "Content-Type": "application/json", Origin: new URL(load).origin },
    body: JSON.stringify(data),
  });
  assert.match(await (await request("")).text(), /<body data-warm>/);
  const preload = await (await request("tabs?open=0")).json();
  assert.ok(preload.tabs.every((tab: Tab) => !tab.current));
  assert.equal((await request("more?open=0")).status, 409);
  assert.equal((await request("tabs")).status, 409);
  writeFileSync(join(dir, "ready"), "");
  assert.equal(String((await messages.next()).value), "+");
  const open = async (block: string, client: string, expected = { from: "", to: "" }): Promise<number> => {
    input({ block, client });
    const { show, history } = await command();
    assert.deepEqual(history, expected);
    return show;
  };
  const first = await open("block:a", "client:1");
  const { tabs } = await (await request("tabs?open=" + first)).json();
  assert.deepEqual(tabs.map((tab: Tab) => [tab.current, tab.panes]), [[true, 1], [false, 1]]);
  assert.doesNotMatch(calls(), /^hosts /m);
  const a = tabKey(tabs[0]);
  const b = tabKey(tabs[1]);
  assert.equal((await request("close?open=" + first, {})).status, 200);
  assert.deepEqual(await command(), { hide: first });

  list("b", "a");
  const second = await open("block:b", "client:2");
  assert.notEqual(second, first);
  assert.equal((await request("close?open=" + first, {})).status, 409);
  const fresh = await (await request("tabs?open=" + second)).json();
  assert.equal(fresh.tabs.find((tab: Tab) => tab.current).windowId, "window:b");
  assert.equal((await request("rename?open=" + first, { key: b, title: "old" })).status, 409);
  assert.equal((await request("rename?open=" + second, { index: 0, title: "wrong" })).status, 409);
  assert.equal((await request("rename?open=" + second, { key: a, title: "new" })).status, 200);
  assert.match(calls(), /window rename -s session:test -- window:a new/);
  assert.doesNotMatch(calls(), /window rename .* (old|wrong)/);
  assert.equal((await request("more?open=" + second)).status, 200);
  assert.match(calls(), /^hosts /m);
  assert.equal((await request("jump?open=" + second, { key: a })).status, 200);
  assert.deepEqual(await command(), { hide: second });
  assert.match(calls(), /session.select session_id=session:test window_id=window:a -C client:2/);

  list("b");
  const third = await open("block:b", "client:3", { from: b, to: a });
  const { history } = await (await request("tabs?open=" + third)).json();
  assert.deepEqual(history, { from: b, to: a });
  assert.equal((await request("jump?open=" + third, { key: a })).status, 409);
  child.stdin.end();
  assert.deepEqual(await exited, [0, null]);
});
