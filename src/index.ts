import type { Plugin } from "@opencode/plugin"
import { classify } from "./quota.ts"

const commands = {
  status: "Show the active OpenAI route and fallback state",
  pro: "Select ChatGPT and pause automatic switching",
  api: "Select the OpenAI API key and pause automatic switching",
  auto: "Return to ChatGPT and enable automatic fallback",
  disable: "Pause switching without changing the active account",
}

// Serialize account changes across sessions sharing this module, including timer callbacks.
let pending = Promise.resolve()
function serialize<T>(action: () => Promise<T>) {
  const result = pending.then(action)
  pending = result.then(() => {}, () => {})
  return result
}

export default {
  id: "opencode-openai-fallback",
  async setup(ctx) {
    const opts = ctx.options
    if (opts.enabled === false) return
    const primary = opts.primary ?? "pro"
    const fallback = opts.fallback ?? "api"
    const minutes = opts.fallbackCooldownMinutes ?? 15
    if (typeof primary !== "string" || !primary.trim() ||
        typeof fallback !== "string" || !fallback.trim() || primary === fallback ||
        typeof minutes !== "number" || minutes < 1 || minutes > 1440)
      throw new Error("Expected distinct OpenAI account labels and a cooldown of 1–1440 minutes")

    const key = `route/${JSON.stringify([primary, fallback])}`
    const state = async () => {
      const value = await ctx.storage.get(key)
      if (value === undefined || value === "auto") return "auto"
      if (typeof value === "number") return value
      return "paused"
    }
    const active = async () => {
      const connection = await ctx.integration.connection.active("openai")
      return connection?.type === "credential" ? connection.id : undefined
    }
    async function accounts() {
      const { data: { connections } } = await ctx.integration.get({ integrationID: "openai" })
      function find(label: string, method: string) {
        const matches = connections.filter(c => c.type === "credential" && c.label === label)
        const account = matches[0]
        if (matches.length !== 1 || account.type !== "credential" || account.method !== method)
          throw new Error(`Expected exactly one saved ${method} account named ${label}`)
        return account.id
      }
      return { pro: find(primary, "oauth"), api: find(fallback, "key") }
    }
    async function activate(credentialID: string) {
      await ctx.credential.activate({ credentialID })
      if (await active() !== credentialID) throw new Error("OpenAI account switch failed")
    }
    function log(message: string) {
      if (opts.notify !== false) console.info(`[openai-fallback] ${message}`)
    }

    let timer: ReturnType<typeof setTimeout> | undefined
    let disposed = false
    function schedule(until: number) {
      clearTimeout(timer)
      if (disposed || opts.autoRestore === false) return
      timer = setTimeout(() => {
        void serialize(restore).catch(() => {
          console.warn("[openai-fallback] Could not restore ChatGPT; retrying in one minute")
          schedule(Date.now() + 60_000)
        })
      }, Math.max(0, until - Date.now()))
      timer.unref()
    }
    async function restore() {
      if (disposed || opts.autoRestore === false) return
      const until = await state()
      if (typeof until !== "number") return
      if (until > Date.now()) return schedule(until)
      const pair = await accounts()
      if (await active() === pair.api) {
        await activate(pair.pro)
        log("Returned to ChatGPT")
      }
      await ctx.storage.set(key, "auto")
    }

    await ctx.session.hook("retry", async event => {
      const failure = classify(event.error, Date.now(), minutes * 60_000)
      if (!failure) return
      await serialize(async () => {
        const mode = await state()
        if (disposed || mode === "paused") return
        const pair = await accounts()
        const current = await active()
        if (failure.kind === "empty") {
          if (current !== pair.api || typeof mode !== "number") return
          event.decision = { retry: false }
          await ctx.storage.set(key, "paused")
          clearTimeout(timer)
          await activate(pair.pro)
          log("API quota exhausted; returned to ChatGPT and paused fallback")
          return
        }
        if (current === pair.pro) {
          // Persist before switching so a restart cannot lose the restore deadline.
          await ctx.storage.set(key, failure.until)
          schedule(failure.until)
          await activate(pair.api)
          log(`Using OpenAI API; Pro retry time ${new Date(failure.until).toISOString()}`)
        } else if (current !== pair.api || typeof mode !== "number" || event.attempt !== 2) {
          return
        }
        // Another concurrent session may have switched while this error was in flight.
        event.decision = { retry: true, delay: 0 }
      }).catch(() => {
        event.decision = { retry: false }
        console.warn("[openai-fallback] Unable to switch; check accounts with /fallback-status")
      })
    }, { providerID: "openai" })

    await ctx.command.transform(editor => {
      for (const [action, description] of Object.entries(commands)) {
        editor.add({
          name: `fallback-${action}`, description,
          async execute({ sessionID }) {
            const text = await serialize(async () => {
              if (action === "disable") {
                await ctx.storage.set(key, "paused")
                clearTimeout(timer)
                return "Automatic switching paused. Active account unchanged."
              }
              const pair = await accounts()
              if (action !== "status") {
                await ctx.storage.set(key, "paused")
                clearTimeout(timer)
                await activate(action === "api" ? pair.api : pair.pro)
                if (action === "auto") await ctx.storage.set(key, "auto")
              }
              const current = await active()
              const route = current === pair.api ? "API" : current === pair.pro ? "ChatGPT" : "unmanaged"
              const mode = await state()
              const status = typeof mode === "number"
                ? `fallback; ${opts.autoRestore === false ? "manual restore" : `retry Pro at ${new Date(mode).toISOString()}`}`
                : mode
              return `OpenAI: ${route}. Switching: ${status}.`
            }).catch(() => "Check OpenAI account labels and authentication methods in /connect.")
            await ctx.session.synthetic({ sessionID, text, resume: false })
          },
        })
      }
    })
    await serialize(restore).catch(() => schedule(Date.now() + 60_000))
    return () => {
      disposed = true
      clearTimeout(timer)
    }
  },
} satisfies Plugin.Plugin
