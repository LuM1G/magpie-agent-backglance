import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { agent, connect } from "../backglance.agent.js"

const PACKAGE_DIR = fileURLToPath(new URL("..", import.meta.url))

test("agent declaration exposes the expected bridge", () => {
  assert.equal(agent.id, "backglance")
  assert.equal(agent.name, "Backglance")
  assert.equal(agent.dir, "~/.magpie-agent/backglance")
  assert.equal(agent.config, "~/.magpie-agent/backglance/bridge.json")
  assert.equal(agent.icon, undefined)
  assert.equal(agent.format, "json")
  assert.match(agent.notice, /^非官方社区插件/)
  assert.match(agent.notice, /cloud tokens|消耗 token/i)
  assert.match(agent.notice, /Backglance/)
  assert.doesNotMatch(agent.config, /AppData/)
})

test("connect writes schema 1, dotted gateway fields and de-duplicated models", () => {
  const result = connect({
    gateway: {
      v1: "http://127.0.0.1:3425/v1",
      key: "magpie-key",
    },
    models: [
      { id: "vendor/one", name: "One" },
      { id: "vendor/one", name: "Duplicate" },
      { id: "vendor/two" },
    ],
  })
  assert.equal(result.schema, 1)
  assert.equal(result["gateway.url"], "http://127.0.0.1:3425/v1")
  assert.equal(result["gateway.key"], "magpie-key")
  assert.deepEqual(result.models, [
    { id: "vendor/one", name: "One" },
    { id: "vendor/two", name: "vendor/two" },
  ])
})

test("connect appends routing groups after the ticked models, without duplicates", () => {
  const result = connect({
    gateway: { v1: "http://127.0.0.1:3425/v1", key: "magpie-key" },
    models: [{ id: "vendor/one", name: "One" }],
    decisionModels: [
      { id: "auto/one", name: "One · routing group" },
      { id: "vendor/one", name: "Already ticked" },
    ],
  })
  assert.deepEqual(result.models, [
    { id: "vendor/one", name: "One" },
    { id: "auto/one", name: "One · routing group" },
  ])
})

test("connect tolerates a Magpie version without decisionModels", () => {
  const result = connect({
    gateway: { v1: "http://127.0.0.1:3425/v1", key: "magpie-key" },
    models: [{ id: "vendor/one", name: "One" }],
  })
  assert.deepEqual(result.models, [{ id: "vendor/one", name: "One" }])
})

test("package metadata points Magpie and Bun at the right entry points", () => {
  const pkg = JSON.parse(readFileSync(join(PACKAGE_DIR, "package.json"), "utf8"))
  assert.equal(pkg.version, "0.3.0")
  assert.match(pkg.description, /^非官方社区插件/)
  assert.deepEqual(Object.keys(pkg.magpie.summary), ["zh", "en"])
  assert.ok(pkg.magpie.summary.zh.length > 0)
  assert.ok(pkg.magpie.summary.en.length > 0)
  assert.equal(pkg.main, "./index.mjs")
  assert.equal(pkg.magpie.agent, "./backglance.agent.js")
  assert.match(pkg.magpie.icon, /^data:image\/png;base64,/)
  const iconData = Buffer.from(pkg.magpie.icon.split(",", 2)[1], "base64")
  assert.equal(iconData.subarray(0, 8).toString("hex"), "89504e470d0a1a0a")
  assert.ok(iconData.length > 0 && iconData.length <= 1024 * 1024)
  assert.ok(pkg.files.includes("icon.png"))
  assert.ok(pkg.files.includes("README.en.md"))
  assert.ok(!pkg.files.includes("LICENSE-GPL-3.0.txt"))
  assert.ok(!pkg.files.includes("THIRD_PARTY_NOTICES.md"))
})

test("README language files are split and cross-linked", () => {
  const readme = readFileSync(join(PACKAGE_DIR, "README.md"), "utf8")
  const english = readFileSync(join(PACKAGE_DIR, "README.en.md"), "utf8")
  assert.match(readme, /\*\*简体中文\*\*\s*\|\s*\[English\]\(README\.en\.md\)/)
  assert.match(english, /\[简体中文\]\(README\.md\)\s*\|\s*\*\*English\*\*/)
  assert.match(readme, /非官方社区插件/)
  assert.match(readme, /magpie plugin add github:/)
  assert.match(english, /Unofficial community plugin/)
  assert.match(english, /magpie plugin add github:/)
})
