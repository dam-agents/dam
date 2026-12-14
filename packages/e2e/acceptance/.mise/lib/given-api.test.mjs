import assert from "node:assert/strict";
import { test } from "node:test";

import { violations } from "./given-api.mjs";

const step = (name, body) => `\nGiven(\n  "${name}",\n  async ({ driver, given, setup, person }) => {\n${body}\n  },\n);\n`;

test("a Given that sets state through the API or opens a page passes", () => {
  assert.deepEqual(violations(step("a", "    await given.chat.send(p, 'helper', 'hi');")), []);
  assert.deepEqual(violations(step("b", "    await setup.runningAgent('Ada', 'helper');")), []);
  assert.deepEqual(violations(step("c", "    await driver.browser.open(p, 'helper');")), []);
  assert.deepEqual(violations(step("d", "    await driver.chat.openSession(p, 'helper', 'hi');")), []);
  assert.deepEqual(violations(step("e", "    await driver.live.watchAgents(p);")), []);
});

test("a Given that sets state through the surface's driver is refused, with its line", () => {
  const found = violations(`// a\n${step("Ada has set X", "    await driver.environment.set(p, 'helper', 'X', '1');")}`);
  assert.equal(found.length, 1);
  assert.match(found[0], /steps\.ts:3: Given "Ada has set X" calls driver\.environment\.set/);
  assert.equal(violations(step("x", "    await driver.browser.bringToFront(p, 'h', 'A');")).length, 1);
  assert.equal(violations(step("y", "    await driver.chat.send(p, 'h', 't');")).length, 1);
});

test("a When or Then may use the surface's driver however it likes", () => {
  assert.deepEqual(violations(`\nWhen(\n  "w",\n  async ({ driver }) => driver.chat.send(p, 'h', 't'),\n);\n`), []);
  assert.deepEqual(violations(`\nThen(\n  "t",\n  async ({ driver }) => driver.environment.set(p, 'h', 'X', '1'),\n);\n`), []);
});

test("a one-line Given is read too, and a Given's body ends where the next step begins", () => {
  assert.equal(violations(`\nGiven("z", async ({ driver }) => driver.environment.set(p, 'h', 'X', '1'));\n`).length, 1);
  assert.deepEqual(violations(`\nGiven("z", async ({ given }) => given.chat.send(p, 'h', 't'));\nWhen("w", async ({ driver }) => driver.chat.send(p, 'h', 't'));\n`), []);
});
