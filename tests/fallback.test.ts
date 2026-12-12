import assert from "node:assert/strict"
import test from "node:test"
import type { Plugin } from "@opencode/plugin"
import plugin from "../src/index.ts"
import { classify } from "../src/quota.ts"

const failure = (code: string, extra = {}) => ({
  status: 429, response: { body: JSON.stringify({ error: { code, ...extra } }) },
})
const limit = failure("usage_limit_reached", { resets_in_seconds: 60 })
const empty = failure("credit_balance_exhausted")

function fixture(options = {}) {
  let current = "one"
  const connections = [
    { type: "credential", id: "one", label: "pro", method: "oauth" },
    { type: "credential", id: "two", label: "api", method: "key" },
    { type: "credential", id: "three", label: "other", method: "oauth" },
  ]
  const changes: string[] = []
  const store = new Map<string, unknown>()
  const commands = new Map<string, (input: object) => Promise<void>>()
  let retry!: (event: object) => Promise<void>
  let reply = ""
  const ctx = {
    options: { notify: false, ...options },
    storage: {
      get: (key: string) => store.get(key),
      set: (key: string, value: unknown) => store.set(key, value),
    },
    integration: {
      get: () => ({ data: { connections } }),
      connection: { active: () => connections.find(c => c.id === current) },
    },
    credential: {
      activate({ credentialID }: {credentialID: string}) {
        changes.push(credentialID)
        current = credentialID
      },
    },
    command: {
      transform(add: (editor: object) => void) {
        add({ add: ({name, execute}: {name: string, execute: (input: object) => Promise<void>}) =>
          commands.set(name, execute) })
      },
    },
    session: {
      synthetic({text}: {text: string}) { reply = text },
      hook(name: string, callback: typeof retry, scope: object) {
        assert.equal(name, "retry")
        assert.deepEqual(scope, {providerID: "openai"})
        retry = callback
      },
    },
  }
  return {
    changes, connections, store,
    setActive(id: string) { current = id },
    load: () => plugin.setup(ctx as unknown as Plugin.Context),
    async command(name: string) {
      await commands.get(`fallback-${name}`)!({sessionID: "test"})
      return reply
    },
    async send(error: object, attempt = 2) {
      const event = { error, attempt, decision: { retry: true, delay: 2000 } }
      await retry(event)
      return event.decision
    },
  }
}

test("only structured subscription exhaustion can start API usage", async () => {
  const f = fixture()
  await f.load()
  for (const error of [
    failure("rate_limit_exceeded"), empty, { ...limit, status: 401 },
    { status: 429, message: "usage_limit_reached" },
    { status: 429, response: { body: "malformed" } },
  ]) assert.deepEqual(await f.send(error), { retry: true, delay: 2000 })
  f.setActive("three")
  await f.send(limit)
  assert.deepEqual(f.changes, [])
})

test("rejects wrong methods and ambiguous account labels", async () => {
  const f = fixture()
  await f.load()
  f.connections[1].method = "oauth"
  assert.deepEqual(await f.send(limit), { retry: false })
  f.connections[1].method = "key"
  f.connections[2].label = "api"
  assert.deepEqual(await f.send(limit), { retry: false })
  assert.deepEqual(f.changes, [])
})

test("concurrent failures switch once; reset timer survives plugin reload", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1800000000000 })
  const f = fixture()
  const cleanup = await f.load()
  const decisions = await Promise.all([f.send(limit), f.send(limit)])
  for (const decision of decisions) assert.deepEqual(decision, { retry: true, delay: 0 })
  assert.deepEqual(f.changes, ["two"])
  await cleanup?.()
  t.mock.timers.tick(30000)
  await f.load()
  assert.match(await f.command("status"), /API.*fallback/)
  t.mock.timers.tick(30001)
  assert.match(await f.command("status"), /ChatGPT.*auto/)
  assert.deepEqual(f.changes, ["two", "one"])
})

test("API exhaustion stops retries and pauses fallback until manually rearmed", async () => {
  const f = fixture()
  await f.load()
  await f.send(limit)
  assert.deepEqual(await f.send(empty, 3), { retry: false })
  await f.send(limit)
  assert.deepEqual(f.changes, ["two", "one"])
  assert.match(await f.command("auto"), /ChatGPT.*auto/)
  assert.deepEqual(await f.send(limit), { retry: true, delay: 0 })
  assert.match(await f.command("disable"), /paused/)
  assert.match(await f.command("status"), /API.*paused/)
})

test("manual routes pause automation and never override an unrelated account on reset", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"] })
  const f = fixture()
  await f.load()
  await f.send(limit)
  f.setActive("three")
  t.mock.timers.tick(61000)
  assert.match(await f.command("status"), /unmanaged/)
  assert.match(await f.command("api"), /API.*paused/)
  assert.match(await f.command("pro"), /ChatGPT.*paused/)
  await f.send(limit)
  assert.deepEqual(f.changes, ["two", "two", "one"])
})

test("absolute reset, retry-after and cooldown are bounded", () => {
  const now = 1800000000000
  const deadline = (extra: object, retryAfterMs?: number) =>
    classify({ ...failure("usage_limit_reached", extra), retryAfterMs }, now, 900000)
  for (const resets_at of [1800000060, 1800000060000])
    assert.deepEqual(deadline({ resets_at }), { kind: "limit", until: now + 60000 })
  assert.deepEqual(deadline({ resets_at: 1 }, 5000), { kind: "limit", until: now + 5000 })
  assert.deepEqual(deadline({ resets_in_seconds: 1e20 }), { kind: "limit", until: now + 900000 })
})
