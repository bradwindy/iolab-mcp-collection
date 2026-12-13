# Weekly Renovate routine

The scheduled task "Weekly Renovate PRs - iolab-mcp-collection" runs every Monday at 17:41 NZ time,
just after Renovate's Monday window closes. Its prompt only points here, so change the routine in this
file, through a pull request, not in the task settings.

Policy is in [`renovate.json`](../renovate.json). Each rule's `description` says why it is there.

## Goal

Bradley decided on 12 December 2026 that Renovate updates never need his sign-off. The one exception
(13 December 2026): the routine never writes a fix that changes website code. It holds that update and
reports it. By the end of the
run, every open dependency pull request is merged, fixed, closed as superseded, or held by a rule in
`renovate.json`, and every merge has deployed cleanly. Nobody watches the run, so do not ask Bradley
anything and do not wait for replies. The only things to report as needing him are under "Report to
Bradley" below, and those are reports, not questions.

## How updates arrive

- Renovate opens, updates and automerges pull requests only on Monday 00:00-16:59 NZ. Security-alert
  pull requests open at any time, and a security minor or patch of a stable (1.0 or later) package automerges at any time once CI is green.
  A security major waits for this routine. A security fix under 7 days old cannot resolve its lockfile
  until it gets a `minimumReleaseAgeExclude` entry in `pnpm-workspace.yaml`: add one in a fix pull request.
- Stable minor, patch and digest updates come as one "all non-major dependencies" pull request that
  automerges once the CI build passes and the releases are 7 days old. Lock file maintenance and pnpm or
  Node minor and patch updates automerge too.
- What reaches this routine: majors, 0.x packages, version pins, anything red, and any automerge
  pull request still open because the window closed.
- `rebaseWhen: conflicted`: a merge rebases only the open pull requests that now conflict. A pull request
  behind `main` can still be merged, because `main`'s own build job must pass before the deploy job runs.
  So `main` can sit red mid-week (production stays on the last good deploy) until step 2 fixes it.

## Steps

1. **Start.** Read project memory: `renovate-routine-playbook.md` (lessons from earlier runs) and
   `renovate-weekly-routine.md` (recent runs). Read the project chat for a hold on merges or deploys.
   Follow [`CLAUDE.md`](../CLAUDE.md).
2. **Red `main` first.** If the latest CI run on `main` is red, fix it on a new branch from `main`, run
   the repo checks, open a pull request and merge it once green. If the fix would change website code,
   revert the update that broke it and hold it instead, as step 5's Fix path says.
3. **Inventory.** List open Renovate and Dependabot pull requests and the Dependency Dashboard issue.
4. **Review each pull request**, one at a time, at its exact head SHA:
   - Read the full diff, including `pnpm-lock.yaml`, and the checks on that head.
   - The release must be at least 7 days old, except a security-alert pull request, which gets a
     `minimumReleaseAgeExclude` entry instead. A check pending only because a digest or pin has no
     release date is not a real wait if the underlying release is older.
   - Read the changelog or release notes for breaking changes, and check them against how this repo uses
     the package.
   - Confirm CI exercises the change. The build job runs typecheck, lint, every test (the gateway's in
     real `workerd`), the build and a `wrangler deploy --dry-run`. After a deploy, `scripts/smoke.sh`
     checks the live gateway.
5. **Decide, without asking:**
   - **Merge** when CI is green, the release is old enough, nothing breaking applies (or it is handled)
     and CI covers it. This includes majors and 0.x. Squash-merge pinned to the reviewed head SHA:
     `gh api -X PUT repos/bradwindy/iolab-mcp-collection/pulls/<n>/merge -f merge_method=squash -f sha=<head sha>`.
     Every merge to `main` deploys, so merge one at a time and wait for each deploy job to finish.
   - **Fix** a pull request that fails for a fixable reason (a peer dependency that also needs bumping, a
     renamed API, a type change) on a new branch from `main`. Run the repo checks, open a pull request that
     names the Renovate pull request it supersedes, merge it once green, then close the Renovate one.
     The unattended fix path skips the starting-work skill (approved 2026-11-08).
     If the fix would change website code (see the "Website changes need Bradley's sign-off" bullet
     under Approvals in `CLAUDE.md`), do not write it. Hold the update instead (below), with a
     `description` that says it needs a website fix, and list it under "Needs you" in the report. A
     session Bradley starts makes that fix with his sign-off.
   - **Hold** an update that cannot work yet (blocked upstream, keeps failing) with a rule in
     `renovate.json`: `dependencyDashboardApproval` or `allowedVersions`, with a `description` that says
     why and when to remove it. Put it in its own pull request and merge it once green. Lift a hold the same
     way once its reason is gone. A packageRule hold does not stop a security-alert pull request, because
     Renovate applies `vulnerabilityAlerts` last: to hold a security update, add the package to `ignoreDeps`
     with the reason in the `ignoreDeps` packageRule description, and remove it once fixed. Never loosen a safety rule this way: the automerge scope,
     `minimumReleaseAge`, `ignoreTests`, security alerts, or the `pnpm-workspace.yaml` override floors.
   - **Leave open and report** (do not merge) an update that needs anything on `CLAUDE.md`'s "Still stop
     and ask" list: deleting data or credentials, a destructive D1 or Durable Object `deleted_classes`
     migration, rotating or removing secrets, Cloudflare Access, DNS or account changes, money, a new
     account or a sign-in. The routine reports these instead of asking.
   - **Close** only a superseded or broken pull request. Never close lock file maintenance.
6. **Check each deploy.** The live host is blocked by the cloud container's proxy, so read the deploy
   job's log (including the smoke test step) and call one project MCP connector tool, for example NZ
   Environment volcano alert levels.
7. **Roll back a failed deploy yourself.** If a deploy or the smoke test fails because of an update, open a
   revert pull request, merge it once green, and check that deploy. Then hold the version (step 5).
8. **Report** (below), save run notes, and resolve the thread if the report opens with "Needs you: nothing".

## Standing holds and facts

- TypeScript majors wait on the Dependency Dashboard. Tick the approval box yourself once the latest
  `typescript-eslint`'s `typescript` peer range covers the new major. Until then, don't mention it.
- `workers-oauth-provider-v0` is in `ignoreDeps`: a test-only alias kept at 0.10.4 on purpose.
- Security floors (`overrides:` in `pnpm-workspace.yaml`) stay inside their parent's major.
- pnpm rejects lockfile entries under 7 days old, so merge lock file maintenance before a pnpm bump.
- Re-fetch `main` before merging a fix pull request, so you don't race Renovate.

## Report to Bradley

One short message. First line "Needs you: nothing", unless one of these happened, then name it with a
link:

- a rollback failed, or production is still broken after one,
- an update was left open under step 5's "Leave open and report",
- an update was held because it needs a website fix (step 5's Fix path).

Then at most 5 bullets: merged, fixed, held, rolled back, each with its pull request link and a few words
of evidence. Group routine merges into one bullet. Plain words, no emoji, no em-dashes or semicolons.

## Rules

- Never force-push, bypass checks, weaken or skip tests, approve your own pull request, or comment on
  pull requests or issues. Ticking a Renovate rebase or Dashboard approval box is fine.
- Use `gh api` (REST) only.
- If GitHub Actions does not start or fails with a billing or spending-limit message, merge nothing and
  report it.
