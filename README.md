# opencode-openai-fallback

[![CI status on main](https://github.com/flaccid/opencode-openai-fallback/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/flaccid/opencode-openai-fallback/actions/workflows/ci.yml)
[![Tested with OpenCode 2.5.1](https://img.shields.io/badge/tested_with-OpenCode_2.5.1-4f46e5)](https://opencode.ai/docs/build/plugins/server/)
[![License: Apache 2.0](https://img.shields.io/badge/license-Apache_2.0-blue)](LICENSE)
![Status: experimental](https://img.shields.io/badge/status-experimental-orange)

An OpenCode v2 server plugin that switches from a saved ChatGPT login to a saved OpenAI API key when the subscription reaches its usage limit. It asks OpenCode to retry the same turn, then switches back at the reported reset time.

A local HTTP smoke test verifies credential switching and retry with two mock keys. Live ChatGPT OAuth → API routing, WebSocket errors, and promotional credit eligibility have not been verified.

## Before enabling

The API key can spend money. [OpenAI's credit benefit](https://help.openai.com/en/articles/20001626) applies to eligible API requests in the linked organization, excludes Codex usage through API keys, and uses promotional credits before purchased credits. **This plugin cannot enforce a promotional-only spending cap.** Check your [credit grants](https://platform.openai.com/settings/organization/billing/credit-grants), paid balance, and auto-recharge settings.

Switching changes the active OpenAI account for other sessions sharing that integration too. Use a model available under both credentials. The plugin does not translate models or replay conversation history.

## Install from source

Requires OpenCode v2.5.1. No build or runtime npm dependencies are needed.

```sh
git clone https://github.com/flaccid/opencode-openai-fallback.git
cd opencode-openai-fallback
pwd
```

1. In `/connect` → **OpenAI**, rename your ChatGPT OAuth account `pro`.
2. Add an **API key** from the intended OpenAI organization. Rename that account `api`. Enter the secret only in OpenCode's credential prompt.
3. **Reactivate `pro`**. OpenCode makes the newest credential active when you add it.
4. Add the following plugin entry to `~/.config/opencode/opencode.jsonc`, replacing the path with the absolute directory printed by `pwd`. Keep any existing entries.

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    {
      "package": "/absolute/path/to/opencode-openai-fallback",
      "options": {
        "primary": "pro",
        "fallback": "api",
        "fallbackCooldownMinutes": 15,
        "autoRestore": true,
        "notify": true
      }
    }
  ]
}
```

5. Run `/reload`, then `/fallback-status`. Expect `OpenAI: ChatGPT. Switching: auto.` If needed, run `/fallback-auto` to select ChatGPT and enable switching.

Account labels are exact and case-sensitive. The defaults are shown above. Missing, ambiguous, environment-only, or incorrectly typed accounts cannot trigger a switch. No key or OAuth token belongs in plugin options.

## Commands

| Command | Effect |
| --- | --- |
| `/fallback-status` | Report the active route, mode and any scheduled return. |
| `/fallback-pro` | Select ChatGPT and pause automation. |
| `/fallback-api` | Select the API key and pause automation. API charges may apply. |
| `/fallback-auto` | Return to ChatGPT and rearm automatic fallback. |
| `/fallback-disable` | Pause automation and cancel the timer **without switching accounts**. |

Command replies use non-resuming synthetic session messages. `notify` controls informational **server log** entries, not desktop notifications. Before removing the plugin or setting `enabled: false`, run `/fallback-pro` to avoid leaving the API key active.

## Switching rules

- The plugin handles the `openai` retry hook only. A structured HTTP 429 with `error.code` or `error.type` equal to `usage_limit_reached` triggers an immediate retry from the configured ChatGPT account. Other rate limits, network failures, text-only errors and authentication failures keep OpenCode's retry policy.
- Reset hints are tried in order: `resets_at`, `resets_in_seconds`, then OpenCode's `retryAfterMs`. Without a plausible hint, `fallbackCooldownMinutes` (1–1440) determines when to try ChatGPT again. No background inference requests are sent.
- A timer runs while the plugin is loaded. On reload it reads the stored deadline and restores ChatGPT if due and the fallback account is still active. `autoRestore: false` leaves the API account selected until manual intervention or a recognized quota failure.
- During automatic fallback, a structured 429 `credit_balance_exhausted` or `insufficient_quota` stops retries, selects ChatGPT and pauses automation. Use `/fallback-auto` to rearm. These errors indicate a provider refusal, **not** a zero promotional balance.
- State is stored through OpenCode's plugin storage. Switches are serialized within one loaded module; separate servers or isolated plugin runtimes do not share a lock. Avoid conflicting configurations. The plugin reads account metadata and activates credential IDs; it never resolves credential secrets.

## Development

Use Node.js 24. See [CONTRIBUTING.md](CONTRIBUTING.md) for tests and the local smoke test. See also the [OpenCode server plugin API](https://opencode.ai/docs/build/plugins/server/) and [account management guide](https://opencode.ai/docs/cli/providers/).

Licensed under [Apache-2.0](LICENSE). Independent community project.
