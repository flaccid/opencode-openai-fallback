type Failure = {
  status?: number
  response?: { body: string }
  retryAfterMs?: number
}

// Never infer a billable transition from a status or human-readable message alone.
export function classify(error: Failure, now: number, cooldown: number) {
  if (error.status !== 429 || !error.response?.body) return
  let data
  try {
    data = JSON.parse(error.response.body)?.error
  } catch {
    return
  }
  const codes = [data?.code, data?.type]
  if (codes.includes("credit_balance_exhausted") || codes.includes("insufficient_quota"))
    return { kind: "empty" } as const
  if (!codes.includes("usage_limit_reached")) return

  const positive = (value: unknown): value is number =>
    typeof value === "number" && Number.isFinite(value) && value > 0
  const absolute = positive(data.resets_at)
    ? data.resets_at * (data.resets_at < 1e12 ? 1000 : 1)
    : 0
  const relative = positive(data.resets_in_seconds) ? data.resets_in_seconds * 1000 : 0
  const until = [absolute, now + relative, now + (error.retryAfterMs ?? 0)]
    .find(time => time > now && time <= now + 8 * 86400_000)
  return { kind: "limit", until: Math.ceil(until ?? now + cooldown) } as const
}
