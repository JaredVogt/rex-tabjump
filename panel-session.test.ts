import assert from "node:assert/strict";
import test from "node:test";
import { panelSession } from "./tabs.ts";

test("the web picker registers the session containing its own block", async () => {
  const session = await panelSession("block:picker", async args => {
    assert.deepEqual(args, ["session", "inspect", "block:picker", "--json"]);
    return JSON.stringify({ session_id: "session:picker" });
  });
  assert.equal(session, "session:picker");
});

test("a missing session cannot be registered as an invisible browser", async () => {
  await assert.rejects(panelSession("block:pending", async () => "{}"), /Cannot locate/);
  await assert.rejects(panelSession(""), /Missing Rex/);
});
