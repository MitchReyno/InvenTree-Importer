# Notes: move agent profiles to stage inputs

Planning only so far: no implementation has started. This file holds the assumptions Mitch can override, where planning departs from the brief, and open items.

## Assumptions

Mitch answered the brief's three open questions with "proceed with sensible defaults" (2026-12-22T00:00:00+10:00, relayed by the planning session). Each default is applied as an assumption he can override; the design names the decision it changes.

- **A1. Name: `native-agent/3`.** Design D1. Keeps the `native-agent/*` family that `runsOn` and "Host sessions keep no built-in tools" already use.
- **A2. Host Research runs without web; no per-profile stage gating.** Design D4, with the quality limit in "Assumptions Mitch can override": identify-mode Research mostly ends `unresolved` without a printed MPN and maker, and full and gaps Research fills values only from the batch's own PDFs.
- **A3. Host texts are `shared-vm-agent/4`'s minus web and guest-workspace lines, as own rows and digests.** Design D3, kept in step by a parity test.

## Departures from the brief

- **The host tool server already has the stage tools and image decoding** (2026-12-22T00:00:00+10:00). The brief listed them as work. `agents/tools/server.ts` offers tools by the sealed input's version and stage, not by profile, and `pnpm dev` already gives every worker the shared local decoder owner (`tooling/dev/stack.cjs`). The host's real gap is recording a photo release (design D5). This is why PR-B is M–L rather than larger.
- **The synthetic bridge also needs a contract change.** `ProcessingInputV7` pins synthetic inputs to `session_route: 'local'`; the bridge needs `bridge` (design D2, D6).
- **The plain provider route is left for BI-011, not removed here** (design D7). BI-078's proposal (draft PR #1143) lists it as code BI-077 deletes. Nothing selects it after the cutover; removing it means moving three VM test-support modules onto the tool route and editing `coordinator.ts`, which BI-011's guest-protocol work (another session) also changes. Open item Q2.
- **#506 is fixed here** rather than changing meaning: the plain guest checks a synthetic `/7` manifest's sealed route (design D6).
- **The retired switch is refused, not silently removed** (2026-12-22T00:00:00+10:00). The brief allowed either; refusing follows "Switch values and retired names", which already refuses `INTAKE_VM_AGENT_DRAIN` as unused.

## Spec search

Run on 2026-12-22 on `main` at `894db3ed`:

- `git grep -lE 'native-agent/2|shared-vm-agent/1|synthetic bridge|bridge route' -- openspec/specs 'openspec/changes/*/specs/*'`: `development-launcher`, `processing-agent-sessions`, `processing-coordination`, `processing-stage-pipeline`, `provider-runtime`, `shared-vm-execution` main specs; `bi-040-save-agent-settings-together` (`app-settings`, `provider-runtime`) and `bi-029-capture-agent-raw-output` (`processing-agent-sessions`) deltas.
- By behaviour: `INTAKE_VM_AGENT_TOOLS`, `INTAKE_SYNTHETIC_ROUTE`, `host profile`, `tool worker`, `web access`, `release`, `shared-vm-agent/4` over the same paths.

Every hit's disposition is in design "Spec ordering".

## Open items

- **Q1.** Keep host Research despite the quality limit, or gate it off until host web containment exists (design D4).
- **Q2.** Who removes the plain provider route: BI-011 (this plan) or BI-077 (BI-078's expectation).
- **Q3.** BI-010's blocker names `native-agent/2`; the same Codex surface applies to `native-agent/3`. Not edited here.
- **Pack parity obligation.** BI-071 PR-B, BI-072 and `revalidate-stale-lots-in-session` each add a `/4` pack migration. Whichever lands after PR-B must add matching host rows (design D3); their plans are not edited here.
- **`processing-coordination` Purpose** names the four profiles; PR-Z edits it by hand at sync (design "Spec ordering").
