# Contributing

Use Node.js 24 and npm. From a clean checkout:

```sh
npm ci --ignore-scripts
npm run check
npm test
npm pack --dry-run
```

With OpenCode 2.5.1 on `PATH`, run `npm run smoke`. The test creates a temporary home and database, runs `opencode run --standalone`, and directs the model to a loopback HTTP server. It changes one mock account's method in the plugin's metadata view to simulate OAuth. It checks that a single failing turn reaches the backup key. It does not test real OAuth refresh, provider billing or WebSockets.

For changes to switching behaviour, include a regression test covering both the transition and a case where no switch should happen. Use synthetic errors and dummy credentials. Never include real prompts, account IDs, API keys, tokens, or raw server logs in an issue or pull request.

Submit pull requests against `main`. Contributions are licensed under Apache-2.0.
