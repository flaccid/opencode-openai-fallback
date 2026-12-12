// Optional end-to-end check against the installed OpenCode binary. No real accounts.
import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"

const home = await mkdtemp(join(tmpdir(), "fallback-"))
const requests = []
const server = createServer(async (req, res) => {
  for await (const chunk of req) { /* drain */ }
  const auth = req.headers.authorization
  if (auth === "Bearer mock-primary") {
    requests.push("primary")
    res.writeHead(429, { "Content-Type": "application/json" })
    res.end(JSON.stringify({ error: {
      type: "usage_limit_reached", message: "Test limit", resets_in_seconds: 60,
    } }))
  } else if (auth === "Bearer mock-backup") {
    requests.push("backup")
    res.writeHead(200, { "Content-Type": "text/event-stream" })
    res.end('data: {"type":"response.completed","response":{"id":"resp_1","status":"completed","output":[],"usage":{"input_tokens":1,"output_tokens":1,"total_tokens":2}}}\n\n')
  } else {
    res.writeHead(400).end()
  }
})
try {
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve))
  const baseURL = `http://127.0.0.1:${server.address().port}/v1`
  await writeFile(join(home, "opencode.json"), JSON.stringify({
    plugins: ["./fixture"],
    providers: { openai: { settings: { baseURL, transport: "http", encoding: "none" }, models: { probe: {} } } },
  }))
  await mkdir(join(home, "fixture"))
  // Both credentials are dummy keys. Only change the primary's method in the
  // metadata exposed to our plugin; OpenCode still performs the real switch.
  await writeFile(join(home, "fixture/index.ts"), `
    import plugin from ${JSON.stringify(fileURLToPath(new URL("../src/index.ts", import.meta.url)))}
    import { Plugin } from "@opencode/plugin"
    export default Plugin.define({id:"fallback-test", async setup(ctx) {
      if (process.env.HOME !== ${JSON.stringify(home)} || process.env.OPENCODE_DB !== ${JSON.stringify(join(home,"test.db"))}) throw Error("Not isolated")
      const save = async key => {
        await ctx.integration.connect.key({integrationID:"openai", key})
        return ctx.integration.connection.active("openai")
      }
      const backup = await save("mock-backup")
      const primary = await save("mock-primary")
      return plugin.setup({
        ...ctx, options: {primary:primary.label, fallback:backup.label},
        integration: {...ctx.integration, async get(input) {
          const result = structuredClone(await ctx.integration.get(input))
          result.data.connections.find(c => c.id === primary.id).method = "oauth"
          return result
        }},
      })
    }})
  `)
  const {stderr} = await promisify(execFile)("opencode",
    ["run", "--standalone", "--print-logs", "--title", "probe", "-m", "openai/probe", "test"], {
      cwd: home, timeout: 20000,
      env: { PATH: process.env.PATH, HOME: home, OPENCODE_DB: join(home, "test.db"), OPENAI_API_KEY: "mock-primary" },
    })
  assert.deepEqual(requests, ["primary", "backup"], stderr.split("\n").filter(l => /WARN|ERROR|fallback\]/.test(l)).join("\n"))
  console.log("OpenCode retried the same turn with the backup credential.")
} finally {
  server.close()
  await rm(home, { recursive: true, force: true })
}
