import assert from "node:assert/strict";
import { test } from "node:test";
import { accessFor, signInPath } from "./access";

const off = { available: false, ready: true, signedIn: false };
const loading = { available: true, ready: false, signedIn: false };
const signedOut = { available: true, ready: true, signedIn: false };
const signedIn = { available: true, ready: true, signedIn: true };

test("without sign-in configured the workbench stays open", () => {
  assert.equal(accessFor(off, "/"), "workbench");
  assert.equal(accessFor(off, "/analyses/a1"), "workbench");
});

test("signed-out visitors see the homepage and must sign in elsewhere", () => {
  assert.equal(accessFor(signedOut, "/"), "home");
  for (const path of ["/workspace", "/analyses/a1", "/settings", "/help", "/validation"]) {
    assert.equal(accessFor(signedOut, path), "sign-in", path);
  }
});

test("the homepage shows while identity loads; other pages are not bounced early", () => {
  assert.equal(accessFor(loading, "/"), "home");
  assert.equal(accessFor(loading, "/analyses/a1"), "workbench");
});

test("signed-in accounts reach the workbench", () => {
  assert.equal(accessFor(signedIn, "/"), "workbench");
  assert.equal(accessFor(signedIn, "/reports/a1"), "workbench");
});

test("sign-in returns to the requested page, including the base path and query", () => {
  assert.equal(signInPath("", "/workspace", ""), "/sign-in?redirect_url=%2Fworkspace");
  assert.equal(signInPath("/app", "/reports/a1", "x=1&y=2"), "/sign-in?redirect_url=%2Fapp%2Freports%2Fa1%3Fx%3D1%26y%3D2");
});
