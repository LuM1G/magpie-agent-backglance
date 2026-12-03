import { normalizeGatewayUrl } from "./bridge.mjs"

/** Cloud connection ids created by this plugin all carry this prefix. */
export const CONNECTION_PREFIX = "magpie:"
/** Hindsight caps `ai.cloud` at ten entries (see `ai/config/sanitize.rs`). */
export const CONNECTION_LIMIT = 10
/** `custom` maps to Hindsight's Generic OpenAI-compatible dialect. */
export const CONNECTION_DIALECT = "custom"
/** Display prefix for the connections this plugin owns. */
export const CONNECTION_NAME_PREFIX = "Magpie · "
/** The AI tasks Hindsight stores under `ai.picks`. */
export const TASKS = ["daily", "weekly", "chat"]

function isObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value)
}

function trimString(value) {
  return typeof value === "string" ? value.trim() : ""
}

function isManagedId(value) {
  return trimString(value).startsWith(CONNECTION_PREFIX)
}

function cloudPick(connection) {
  return { kind: "cloud", connection }
}

function sameJson(left, right) {
  return JSON.stringify(left ?? null) === JSON.stringify(right ?? null)
}

/** True when a pick routes through a connection this plugin is about to delete. */
function pointsAtManaged(pick, ids) {
  return (
    isObject(pick) &&
    pick.kind === "cloud" &&
    ids.has(trimString(pick.connection))
  )
}

function restoreValue(target, key, value) {
  if (value === undefined) {
    delete target[key]
  } else {
    target[key] = value
  }
}

function normalizeWantedModels(selection) {
  const seen = new Set()
  const wanted = []
  for (const item of selection?.models ?? []) {
    const id = trimString(item?.id ?? item)
    if (id === "" || seen.has(id)) continue
    seen.add(id)
    wanted.push({ id, name: trimString(item?.name) || id })
  }
  return wanted
}

function validateApplyInput(ai, selection) {
  if (!isObject(ai)) throw new Error("Hindsight ai settings are not an object.")
  if (!isObject(selection)) throw new Error("No Magpie selection to apply.")
  if (trimString(selection.gatewayUrl) === "") throw new Error("Gateway URL is empty.")
  if (trimString(selection.gatewayKey) === "") throw new Error("Gateway key is empty.")
}

/**
 * Hindsight 0.12 replaced the flat `external*` fields with `ai.cloud` + `ai.picks`.
 * A settings object without `ai.cloud` predates that rewrite, so refuse to guess.
 */
function assertModernAi(ai) {
  if (!Array.isArray(ai.cloud)) {
    throw new Error(
      "Hindsight 0.12 or newer is required: settings have no ai.cloud. Update Hindsight, then reconnect."
    )
  }
}

function withoutConnections(cloud, ids) {
  return (Array.isArray(cloud) ? cloud : [])
    .filter((connection) => !ids.has(trimString(connection?.id)))
    .map((connection) => structuredClone(connection))
}

function withoutAdvancedFor(advanced, connectionIds) {
  if (!Array.isArray(advanced)) return []
  return advanced
    .filter((entry) => {
      const model = entry?.model
      return !(
        isObject(model) &&
        model.kind === "cloud" &&
        connectionIds.has(trimString(model.connection))
      )
    })
    .map((entry) => structuredClone(entry))
}

function uniqueId(base, occupied) {
  if (!occupied.has(base)) return base
  for (let suffix = 2; suffix < 1000; suffix += 1) {
    const candidate = `${base}#${suffix}`
    if (!occupied.has(candidate)) return candidate
  }
  throw new Error(`Cannot allocate a cloud connection id for ${base}`)
}

function snapshotPicks(ai) {
  const picks = isObject(ai.picks) ? ai.picks : {}
  return {
    daily: structuredClone(picks.daily),
    weekly: structuredClone(picks.weekly),
    chat: structuredClone(picks.chat),
  }
}

/** The model id the user currently routes chat through, when it is still wanted. */
function activeModelId(ai, wantedIds) {
  const pick = isObject(ai.picks) ? ai.picks.chat : null
  if (!isObject(pick) || pick.kind !== "cloud") return ""
  const connection = trimString(pick.connection)
  if (!isManagedId(connection)) return ""
  const modelId = connection.slice(CONNECTION_PREFIX.length)
  return wantedIds.has(modelId) ? modelId : ""
}

/**
 * Apply one Magpie selection to Hindsight's `ai` settings object.
 *
 * Writes the 0.12+ shape: one `ai.cloud` connection per selected model, with
 * `ai.picks` pointing daily and chat at the active connection while weekly
 * inherits the daily pick. The first call snapshots the user's picks so a later
 * disconnect restores the state from before Magpie, not the previous tick.
 */
export function applySelection(aiIn, selection, existingAccount = null) {
  validateApplyInput(aiIn, selection)
  const wanted = normalizeWantedModels(selection)
  if (wanted.length === 0) throw new Error("No Magpie models are selected.")

  const gatewayUrl = normalizeGatewayUrl(selection.gatewayUrl)
  const gatewayKey = trimString(selection.gatewayKey)

  const connectedBefore = existingAccount?.connected === true
  const prev =
    connectedBefore && isObject(existingAccount.prev)
      ? structuredClone(existingAccount.prev)
      : snapshotPicks(aiIn)
  const previousApplied =
    connectedBefore && isObject(existingAccount.lastApplied) ? existingAccount.lastApplied : null

  const ai = structuredClone(aiIn)
  assertModernAi(ai)

  const previousIds = new Set(
    (Array.isArray(previousApplied?.connections) ? previousApplied.connections : []).map(trimString)
  )
  const keptCloud = withoutConnections(ai.cloud, previousIds)
  if (keptCloud.length > CONNECTION_LIMIT) {
    throw new Error(
      `Hindsight already has ${keptCloud.length} cloud connections; refusing to exceed ${CONNECTION_LIMIT}.`
    )
  }
  if (previousIds.size > 0) ai.advanced = withoutAdvancedFor(ai.advanced, previousIds)

  const occupied = new Set(keptCloud.map((connection) => trimString(connection.id)))
  const savedConnections = []
  const skippedModels = []
  for (const model of wanted) {
    if (keptCloud.length + savedConnections.length >= CONNECTION_LIMIT) {
      skippedModels.push(model.id)
      continue
    }
    const id = uniqueId(`${CONNECTION_PREFIX}${model.id}`, occupied)
    occupied.add(id)
    savedConnections.push({
      id,
      name: `${CONNECTION_NAME_PREFIX}${model.name}`,
      dialect: CONNECTION_DIALECT,
      endpoint: gatewayUrl,
      model: model.id,
      apiKey: gatewayKey,
      contextLength: null,
    })
  }
  if (savedConnections.length === 0) {
    throw new Error(
      `Hindsight has no free cloud connection slot; the limit is ${CONNECTION_LIMIT}.`
    )
  }
  ai.cloud = [...keptCloud, ...savedConnections]

  const wantedIds = new Set(wanted.map((model) => model.id))
  const keptModelId = activeModelId(aiIn, wantedIds)
  const activeConnection =
    (keptModelId && savedConnections.find((c) => c.model === keptModelId)?.id) ||
    savedConnections[0].id

  ai.picks = {
    ...(isObject(aiIn.picks) ? aiIn.picks : {}),
    daily: cloudPick(activeConnection),
    weekly: { kind: "inherit" },
    chat: cloudPick(activeConnection),
  }

  const account = {
    ...(existingAccount ?? {}),
    connected: true,
    prev,
    lastApplied: {
      connections: savedConnections.map((connection) => connection.id),
      activeConnection,
      picks: structuredClone(ai.picks),
    },
  }

  return {
    ai,
    account,
    activeModel: savedConnections.find((c) => c.id === activeConnection).model,
    savedConnections: savedConnections.map((connection) => connection.name),
    skippedModels,
    changed: JSON.stringify(ai) !== JSON.stringify(aiIn),
    stateChanged: JSON.stringify(account) !== JSON.stringify(existingAccount),
  }
}

/** Revert only the values that are still under this plugin's control. */
export function restoreSelection(aiIn, account) {
  if (!isObject(aiIn)) throw new Error("Hindsight ai settings are not an object.")
  if (!account || account.connected !== true) {
    return { ai: structuredClone(aiIn), account, changed: false, stateChanged: false }
  }
  const applied = account.lastApplied
  if (!isObject(applied)) {
    throw new Error("Connected account has no lastApplied fingerprint.")
  }

  const ai = structuredClone(aiIn)
  const ids = new Set(
    (Array.isArray(applied.connections) ? applied.connections : []).map(trimString)
  )

  if (Array.isArray(ai.cloud)) ai.cloud = withoutConnections(ai.cloud, ids)
  if (ids.size > 0) ai.advanced = withoutAdvancedFor(ai.advanced, ids)

  const picks = isObject(ai.picks) ? ai.picks : {}
  const prev = isObject(account.prev) ? account.prev : {}
  const appliedPicks = isObject(applied.picks) ? applied.picks : {}
  for (const task of TASKS) {
    if (sameJson(picks[task], appliedPicks[task]) || pointsAtManaged(picks[task], ids)) {
      restoreValue(picks, task, prev[task])
    }
  }
  ai.picks = picks

  const restoredAccount = { ...account, connected: false, lastApplied: null }
  return {
    ai,
    account: restoredAccount,
    changed: JSON.stringify(ai) !== JSON.stringify(aiIn),
    stateChanged: JSON.stringify(restoredAccount) !== JSON.stringify(account),
  }
}
