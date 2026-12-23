# bi-077-move-agent-profiles-to-stage-inputs

Make every agent profile seal `bench-intake-input/7` stage inputs, so no configuration can start a `/6` session. Mitch decided on 2026-12-21 to move everything to `/7` rather than keep the `/6` pipeline for the opt-in profiles.

Status: delivered. The [proposal](proposal.md), [design](design.md), [delta specs](specs/) and [tasks](tasks.md) take over from this brief, which keeps the discussion they come from. Mitch decided the three open questions below on 2026-12-22 (design A1 to A3, [notes](notes.md#decisions)). On 2026-12-23 he decided to retire the synthetic bridge instead of moving it to `/7` (design A4, D6), so the brief's "Synthetic bridge on `/7`" item below is superseded.

## Why

`configuredInputVersion` (`intake-server/src/processing/stage-policy.service.ts`) seals `/7` only for `shared-vm-agent/4` and the local synthetic route. Three opt-in configurations still seal `/6` for new batches ([local development](../../../../docs/development.md) lists the switches):

| Configuration                                                                 | Profile today                       | Move                         |
| ----------------------------------------------------------------------------- | ----------------------------------- | ---------------------------- |
| Real agents on the host (`INTAKE_USE_MOCK_AI_AGENTS=false`)                   | `native-agent/2`                    | A host stage profile on `/7` |
| Mock agents in the VM (`INTAKE_RUN_AGENTS_IN_VM=true`)                        | `synthetic-session/1`, bridge route | The bridge route seals `/7`  |
| Real agents in the VM without the tool worker (`INTAKE_VM_AGENT_TOOLS=false`) | `shared-vm-agent/1`                 | Retired                      |

While they remain, the known issues reached only through `/6` stay reachable ([#386](https://github.com/MitchReyno/InvenTree-Importer/issues/386), [#411](https://github.com/MitchReyno/InvenTree-Importer/issues/411), [#412](https://github.com/MitchReyno/InvenTree-Importer/issues/412) and [#1043](https://github.com/MitchReyno/InvenTree-Importer/issues/1043)), every Processing change keeps a `/6` branch, and `bi-011-remove-unused-legacy-code` (BI-011) cannot remove the `/6` pipeline.

## Scope

- **Host stage profile.** A new host profile replaces `native-agent/2` and seals `/7` with `native-session-stage-tools/1`. It needs, as `shared-vm-agent/4` has ([stage contracts](../../../../intake-server/src/agents/stages.md#the-stage-profile-shared-vm-agent4)):
  - base instructions, stage instruction packs and stage guides in a new migration, with their digests in `processing/sessions/session-policy.ts` and `processing/stage-policy.service.ts`;
  - the stage tools on the host tool server, including `read_lot`, `read_batch`, `read_guide`, `read_vocabulary`, `propose` and the Images tools, with image decoding through the host's decoder owner;
  - no web access, as for host agents today (`webAccess` in `session-policy.ts`). `/7` already runs without web on the synthetic profile; Research on the host works from the brief, its sources and vocabulary only.
- **Synthetic bridge on `/7`.** The synthetic route through the VM bridge seals `/7`. Today the worker refuses a synthetic `/7` attempt on the bridge (`agents/session/session-runner.service.ts`, described in `agents/stages.md`). The proposal finds what else the route lacks. Review of #1139 points to photo delivery and release: the bridge forwards only a tool reply's `structuredContent`, while the local driver checks image delivery and records the release that `/7` citations need (`agents/shared-vm/turns/guest-turn.ts`, `agents/shared-vm/coordinator.ts`, `agents/tools/handlers.service.ts`, and the `processing-agent-sessions` spec).
- **Retire `shared-vm-agent/1`.** It has the `/6` session tools through the guest's MCP proxy, but no isolated tool worker and no stage tools (`native-session-tools/1`). Giving it the stage tools would make it `shared-vm-agent/4`, which with public web pages turned off in Agent settings (`web.public_pages`, `agents/settings.service.ts`) covers the same use. Remove the `INTAKE_VM_AGENT_TOOLS=false` switch, or refuse it at startup as a retired setting.
- **Batches already on `/6`.** Wipe the development databases when this lands, as the no-compatibility decision allows. Retained `/6` state keeps running otherwise: a batch whose Examine lead was sealed `/6` keeps `/6` as its version under any later configuration (`leadInputVersion` in `processing/stage-policy.service.ts`), an attempt already queued `/6` runs when a worker claims it, and an existing `/6` session resumes on an inbox message. Refusing a `/6` lead's successors alone would leave the queued and resumable sessions running.
- **Settings and docs.** The startup output, the profile table in `docs/development.md`, `intake-server/src/agents/worker.md` and the deployment guide name the new host profile.

## Requirements to change

Before implementing, search the main specs and every active change's spec deltas by profile name, input version, stage and described behaviour, and list each requirement or scenario this change alters as a MODIFIED or REMOVED delta. Found so far: `development-launcher`'s profile selection, which selects `native-agent/2` and `shared-vm-agent/1`, and `processing-stage-pipeline`'s "Examine stage and parallel successors", which describes the order for `native-agent/2` work. A search for the profile names and the bridge route (`git grep -lE 'native-agent/2|shared-vm-agent/1|synthetic bridge|bridge route' -- openspec/specs 'openspec/changes/*/specs/*'`) also finds the main specs `processing-agent-sessions`, `processing-coordination`, `provider-runtime` and `shared-vm-execution`, and `bi-040-save-agent-settings-together`'s `app-settings` and `provider-runtime` deltas. The `/6` requirements themselves go with BI-011.

## Not in scope

- Removing `/6` itself: the input, proposals `/5` and `/6`, the Processing branches and `native-agent/2`'s rows. BI-011 does that once this merges.
- Confining Codex's extra tools on host subscription turns. `bi-010-assess-native-session-admission` (BI-010) owns it, and the new host profile keeps `native_unverified` until it lands.
- Web access for host agents.

## Open questions

- The new profile's name: `native-agent/3`, or a name that says it is the host stage profile.
- Whether Research on the host is useful without web, or the host profile should queue only Examine and Images until host web containment exists.
- Whether the stage packs and guides can be shared with `shared-vm-agent/4` or need host wording (no web lines, host image delivery).

## Effect on other changes

- BI-011 removes the `/6` pipeline after this merges.
- `bi-034-catch-version-skew-early` (BI-034) PR-E hardens `/6` proposal currentness for #386. Once this merges no configuration starts a `/6` session, so PR-E is no longer needed, and BI-011's removal of `/6` is the planned fix for #386.
