import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { CODE_LENGTH, createSecretCode } from "./secret-code";

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

test("a pasted code is cleaned, and only its fingerprint can be read back", async () => {
  const code = createSecretCode();
  assert.equal(code.write(0, " abcd-efgh jklm "), CODE_LENGTH);
  assert.ok(code.filled().every(Boolean));
  assert.equal(await code.sha256(), sha256("ABCDEFGHJKLM"));
  assert.ok(!JSON.stringify(code).includes("ABCD"));
});

test("characters that codes never contain are ignored, and nothing runs past the last box", async () => {
  const code = createSecretCode();
  assert.equal(code.write(0, "0O1I*"), 0);
  assert.equal(code.write(10, "XYZ"), 2);
  assert.deepEqual(code.filled().slice(9), [false, true, true]);
  code.erase(10);
  assert.equal(code.filled()[10], false);
  code.clear();
  assert.ok(!code.filled().some(Boolean));
});
