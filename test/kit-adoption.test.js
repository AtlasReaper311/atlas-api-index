import assert from "node:assert/strict";
import test from "node:test";
import worker from "../src/index.js";

// Pins the /_meta response this Worker must keep producing from the shared
// worker-meta-kit meta.js. It held before the Worker moved onto the kit.

test("/_meta response is unchanged", async () => {
  const res = await worker.fetch(new Request("https://api.atlas-systems.uk/_meta"), {}, {});
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "public, max-age=60");
  assert.equal(res.headers.get("access-control-allow-origin"), "*");
  const body = await res.json();
  assert.deepEqual(Object.keys(body), ["status", "name", "description", "version", "endpoints", "source"]);
  assert.equal(body.status, "live");
  assert.equal(body.name, "atlas-api-index");
});
