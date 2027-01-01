# Implementation notes

## Changes to the plan

- **2027-01-01T13:35+11:00, task 1 (PR-A):** the root `test:intake:pg` script was already removed by the rename pull request this one is stacked on. That one had also rewritten completed BI-028 and BI-029 records, which are restored here.

## Impact check before the first review

- **Readers of the removed mode:** only `dev.cjs`, `stack.cjs`, the worker and their tests. `requireFreeCapacity` no longer returns its outcomes, because the removed mode was their only reader.
- **Order at startup:** unchanged. The bridge starts, held slots are checked, then the worker carries on.
- **Old flag:** `pnpm dev` ignores flags it doesn't know, so `node tooling/dev.cjs --reap-agents` now starts the app. `pnpm agents:reap` fails as a missing script.
- **`media:gc`:** `tooling/deployment/release.md` and BI-033 use it as the name of a database login. That still reads correctly, so it stays.

## Review round 1, on `76c718a79`

Nothing blocking. One leftover was removed: the agent worker's decoder image was optional only because the removed mode started no decoder.

## Review round 2, on `45280c8ad`

No findings. The branch was then rebased with no change to any patch.

## Delivery

- **2027-01-01T14:20+11:00:** PR-A merged as #1736, together with the pull request below it, #1735.
- BI-011 also changes `development-launcher`, in other requirements, so the order of the two syncs doesn't matter.

## Open items

None.
