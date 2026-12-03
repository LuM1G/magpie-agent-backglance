import test from "node:test"
import assert from "node:assert/strict"
import {
  CONNECTION_DIALECT,
  CONNECTION_LIMIT,
  CONNECTION_PREFIX,
  applySelection,
  restoreSelection,
} from "../lib/settings.mjs"

function baseAi() {
  return {
    cloud: [
      {
        id: "user-c1",
        name: "My own connection",
        dialect: "deepseek",
        endpoint: "https://api.deepseek.com/v1",
        model: "deepseek-chat",
        apiKey: "user-key",
        contextLength: 65536,
      },
    ],
    picks: {
      daily: { kind: "cloud", connection: "user-c1" },
      weekly: { kind: "inherit" },
      chat: { kind: "local", file: "local-chat.gguf" },
    },
    advanced: [
      {
        task: "daily",
        model: { kind: "cloud", connection: "user-c1" },
        reasoning: "high",
      },
      {
        task: "chat",
        model: { kind: "local", file: "local-chat.gguf" },
        ctxSize: 16384,
      },
    ],
    userBrief: "keep me",
    promptLanguage: "zh",
  }
}

function selection(ids = ["vendor/model-one", "vendor/model-two"], key = "magpie-key") {
  return {
    schema: 1,
    models: ids.map((id) => ({ id, name: id })),
    gatewayUrl: "http://127.0.0.1:3425/v1",
    gatewayKey: key,
  }
}

function managed(ai) {
  return ai.cloud.filter((connection) => connection.id.startsWith(CONNECTION_PREFIX))
}

test("first apply creates one connection per model and points daily and chat at the first", () => {
  const original = baseAi()
  const result = applySelection(original, selection())

  assert.equal(result.changed, true)
  assert.equal(result.activeModel, "vendor/model-one")
  assert.deepEqual(
    result.ai.cloud.map((connection) => connection.id),
    ["user-c1", "magpie:vendor/model-one", "magpie:vendor/model-two"]
  )
  const created = managed(result.ai)[0]
  assert.equal(created.dialect, CONNECTION_DIALECT)
  assert.equal(created.endpoint, "http://127.0.0.1:3425/v1")
  assert.equal(created.apiKey, "magpie-key")
  assert.equal(created.model, "vendor/model-one")
  assert.equal(created.contextLength, null)
  assert.equal(created.name, "Magpie · vendor/model-one")

  assert.deepEqual(result.ai.picks.daily, {
    kind: "cloud",
    connection: "magpie:vendor/model-one",
  })
  assert.deepEqual(result.ai.picks.chat, {
    kind: "cloud",
    connection: "magpie:vendor/model-one",
  })
  assert.deepEqual(result.ai.picks.weekly, { kind: "inherit" })

  // Untouched user fields survive verbatim.
  assert.equal(result.ai.userBrief, "keep me")
  assert.equal(result.ai.cloud[0].name, "My own connection")
  assert.equal(result.ai.advanced.length, 2)

  // The snapshot captures the pre-Magpie picks for disconnect.
  assert.deepEqual(result.account.prev, original.picks)
  assert.equal(result.account.connected, true)
})

test("second apply is idempotent", () => {
  const first = applySelection(baseAi(), selection())
  const second = applySelection(first.ai, selection(), first.account)
  assert.equal(second.changed, false)
  assert.equal(second.stateChanged, false)
  assert.deepEqual(second.ai, first.ai)
})

test("a user's switch to another Magpie connection is preserved", () => {
  const first = applySelection(baseAi(), selection())
  first.ai.picks.chat = { kind: "cloud", connection: "magpie:vendor/model-two" }
  first.ai.picks.daily = { kind: "cloud", connection: "magpie:vendor/model-two" }
  const second = applySelection(first.ai, selection(), first.account)
  assert.equal(second.activeModel, "vendor/model-two")
  assert.deepEqual(second.ai.picks.chat, {
    kind: "cloud",
    connection: "magpie:vendor/model-two",
  })
  assert.equal(second.changed, false)
})

test("gateway key rotation updates every managed connection", () => {
  const first = applySelection(baseAi(), selection())
  first.ai.picks.chat = { kind: "cloud", connection: "magpie:vendor/model-two" }
  const second = applySelection(first.ai, selection(undefined, "new-key"), first.account)
  assert.equal(second.ai.picks.chat.connection, "magpie:vendor/model-two")
  assert.ok(managed(second.ai).every((connection) => connection.apiKey === "new-key"))
})

test("unticked models are removed while user connections stay", () => {
  const first = applySelection(baseAi(), selection())
  const second = applySelection(first.ai, selection(["vendor/model-one"]), first.account)
  assert.deepEqual(
    second.ai.cloud.map((connection) => connection.id),
    ["user-c1", "magpie:vendor/model-one"]
  )
})

test("the ten-connection limit fills what it can and reports the rest", () => {
  const ids = Array.from({ length: 12 }, (_, index) => `vendor/model-${index}`)
  const result = applySelection(baseAi(), selection(ids))
  assert.equal(result.ai.cloud.length, CONNECTION_LIMIT)
  assert.equal(managed(result.ai).length, 9)
  assert.equal(result.savedConnections.length, 9)
  assert.deepEqual(result.skippedModels, ids.slice(9))
  assert.equal(result.activeModel, ids[0])
})

test("ten user connections leave no slot, so applying fails loudly", () => {
  const ai = baseAi()
  ai.cloud = Array.from({ length: CONNECTION_LIMIT }, (_, index) => ({
    id: `user-${index}`,
    name: `User ${index}`,
    dialect: "openai",
    endpoint: `https://user.example/${index}`,
    model: `model-${index}`,
    apiKey: `user-${index}`,
    contextLength: null,
  }))
  assert.throws(() => applySelection(ai, selection()), /no free cloud connection slot/)
})

test("an id collision with an existing connection does not overwrite it", () => {
  const ai = baseAi()
  ai.cloud.push({
    id: "magpie:vendor/model-one",
    name: "User's own",
    dialect: "openai",
    endpoint: "https://user.example/v1",
    model: "other",
    apiKey: "user",
    contextLength: null,
  })
  const result = applySelection(ai, selection(["vendor/model-one"]))
  assert.ok(result.ai.cloud.some((c) => c.id === "magpie:vendor/model-one" && c.name === "User's own"))
  assert.ok(result.ai.cloud.some((c) => c.id === "magpie:vendor/model-one#2"))
  // The user's connection survives disconnect untouched.
  const restored = restoreSelection(result.ai, result.account)
  assert.ok(restored.ai.cloud.some((c) => c.id === "magpie:vendor/model-one" && c.name === "User's own"))
})

test("disconnect restores the snapshot and removes only managed connections", () => {
  const original = baseAi()
  const first = applySelection(original, selection())
  first.ai.picks.chat = { kind: "cloud", connection: "magpie:vendor/model-two" }
  const restored = restoreSelection(first.ai, first.account)

  assert.deepEqual(restored.ai.picks, original.picks)
  assert.deepEqual(restored.ai.cloud, original.cloud)
  assert.deepEqual(restored.ai.advanced, original.advanced)
  assert.equal(restored.account.connected, false)
  assert.equal(restored.account.lastApplied, null)
})

test("disconnect keeps a user's later non-Magpie picks", () => {
  const first = applySelection(baseAi(), selection())
  first.ai.picks.chat = { kind: "cloud", connection: "user-c1" }
  first.ai.picks.daily = { kind: "local", file: "user-daily.gguf" }
  const restored = restoreSelection(first.ai, first.account)
  assert.deepEqual(restored.ai.picks.chat, { kind: "cloud", connection: "user-c1" })
  assert.deepEqual(restored.ai.picks.daily, { kind: "local", file: "user-daily.gguf" })
  assert.deepEqual(restored.ai.picks.weekly, { kind: "inherit" })
})

test("advanced overrides for managed connections are dropped on apply and restore", () => {
  const first = applySelection(baseAi(), selection())
  first.ai.advanced.push({
    task: "daily",
    model: { kind: "cloud", connection: "magpie:vendor/model-one" },
    reasoning: "low",
  })
  const second = applySelection(first.ai, selection(), first.account)
  assert.ok(
    !second.ai.advanced.some(
      (entry) => entry.model?.connection === "magpie:vendor/model-one"
    ),
    "managed advanced entries are cleaned up"
  )
  assert.equal(second.ai.advanced.length, 2, "user advanced entries stay")

  const restored = restoreSelection(second.ai, second.account)
  assert.ok(
    !restored.ai.advanced.some((entry) => entry.model?.connection?.startsWith(CONNECTION_PREFIX))
  )
})

test("a pre-0.12 settings object is rejected with an upgrade message", () => {
  const legacy = {
    endpoint: "https://api.deepseek.com/v1",
    model: "deepseek-chat",
    apiKey: "user-key",
    externalEnabled: true,
    externalProvider: "deepseek",
    externalProfiles: [],
    summaryMain: "__cloud__",
    chatMain: "__cloud__",
  }
  assert.throws(() => applySelection(legacy, selection()), /Hindsight 0\.12 or newer/)
})

test("the first snapshot is not replaced by later tick selections", () => {
  const original = baseAi()
  const first = applySelection(original, selection())
  const second = applySelection(first.ai, selection(["vendor/model-one"]), first.account)
  assert.deepEqual(second.account.prev, first.account.prev)
})
