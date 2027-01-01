# Renovate lessons

Things learned while running the weekly routine. The rules are in [`renovate-routine.md`](renovate-routine.md),
which wins where the two differ. Add a lasting lesson here, and leave one-off run notes out.

## Merging

- Merge lock file maintenance before a pnpm bump. pnpm refuses lockfile entries under 7 days old.
- After a merge, the next pull request's `mergeable` reads `null` for about 20 seconds. Wait, then merge it
  if it is `clean`. Lockfile changes often do not overlap.
- After lock file maintenance merges, an open `agents` pull request usually conflicts. Tick the rebase box
  in its description. Renovate rebased within about 3 minutes, even outside its window (28 December 2026).
  Do one at a time and read the diff again, because it can pick up a newer patch. If that fails, make a fix
  pull request with the same change.
- Re-fetch `main` and list the open pull requests again before merging a fix. In November 2026 two `jose`
  updates landed together and left duplicate keys in the lockfile.

## Reviewing

- **`agents` (0.x).** This repo only uses `createMcpHandler` from `agents/mcp/server`. Release notes about
  Agent or Durable Object storage do not apply. A quick check is to compare `dist/mcp/server/index.js` and its
  `handler-stateless-*` chunk between the two npm packages: if they match, nothing changes at runtime.
- **Read the migration guide for every major, even when CI is green.** In fast-check 5 `fc.assert` became
  async. Without an `await` the tests pass without checking anything, and neither `tsc` nor lint notices.
- **GitHub Actions majors:** check that the pinned SHA is the commit the release tag points to.
- **vitest majors:** `@cloudflare/vitest-plugin` must list the new version as a supported peer.
- **Node majors:** the CI log must show the new version was the one that ran.

## Testing a `renovate.json` change

Use a scratch directory. Renovate 44 needs Node 24 or later (Node 22 fails on `RegExp.escape`).

```bash
npm i renovate node@24
# check the config
./node_modules/.bin/node node_modules/renovate/dist/config-validator.js --strict <path-to>/renovate.json
# from a clone of this repo: what would it open?
LOG_LEVEL=debug LOG_FORMAT=json <scratch>/node_modules/.bin/node \
  <scratch>/node_modules/renovate/dist/renovate.js --platform=local --dry-run=lookup
```

- `--dry-run=full` also shows the security alert lookups.
- `matchPackageNames` cannot mix `*` with other entries. Use `["!name"]` for "everything except".
- `vulnerabilityAlerts` is applied after `packageRules`. Setting `automerge` there would also automerge
  security majors.
- To pause all updates, add `"enabled": false` at the top level. Otherwise Renovate merges and deploys on
  its own.
- Release dates: `https://registry.npmjs.org/<package>`, the `time` field.
