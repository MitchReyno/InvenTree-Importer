# bi-077-move-agent-profiles-to-stage-inputs

Make every agent profile seal `bench-intake-input/7` stage inputs, so no configuration can start a `/6` session. Mitch decided on 2026-12-21 to move everything to `/7` rather than keep the `/6` pipeline for the opt-in profiles. Brief only; no proposal yet.

## Why

`configuredInputVersion` (`intake-server/src/processing/stage-policy.service.ts`) seals `/7` only for `shared-vm-agent/4` and the local synthetic route. Three opt-in configurations still seal `/6` for new batches ([local development](../../../docs/development.md) lists the switches):

| Configuration                                                 | Profile today                        | Move                            |
| ------------------------------------------------------------- | ------------------------------------ | ------------------------------- |
| Real agents on the host (`INTAKE_USE_MOCK_AI_AGENTS=false`)   | `native-agent/2`                     | A host stage profile on `/7`    |
| Mock agents in the VM (`INTAKE_RUN_AGENTS_IN_VM=true`)        | `synthetic-session/1`, bridge route  | The bridge route seals `/7`     |
| Real agents in the VM without the tool worker (`INTAKE_VM_AGENT_TOOLS=false`) | `shared-vm-agent/1`             | Retired                         |

While they remain, the known issues reached only through `/6` stay reachable ([#386](https://github.com/MitchReyno/InvenTree-Importer/issues/386), [#394](https://github.com/MitchReyno/InvenTree-Importer/issues/394), [#411](https://github.com/MitchReyno/InvenTree-Importer/issues/411), [#412](https://github.com/MitchReyno/InvenTree-Importer/issues/412) and [#1043](https://github.com/MitchReyno/InvenTree-Importer/issues/1043)), every Processing change keeps a `/6` branch, and `bi-011-remove-unused-legacy-code` (BI-011) cannot remove the `/6` pipeline.

## Scope

- **Host stage profile.** A new host profile replaces `native-agent/2` and seals `/7` with `native-session-stage-tools/1`. It needs, as `shared-vm-agent/4` has ([stage contracts](../../../intake-server/src/agents/stages.md#the-stage-profile-shared-vm-agent4)):
  - base instructions, stage instruction packs and stage guides in a new migration, with their digests in `processing/sessions/session-policy.ts` and `processing/stage-policy.service.ts`;
  - the stage tools on the host tool server, including `read_lot`, `read_batch`, `read_guide`, `read_vocabulary`, `propose` and the Images tools, with image decoding through the host's decoder owner;
  - no web access, as for host agents today (`webAccess` in `session-policy.ts`). `/7` already runs without web on the synthetic profile; Research on the host works from the brief, its sources and vocabulary only.
- **Synthetic bridge on `/7`.** The synthetic route through the VM bridge seals `/7`. Today a worker refuses a local `/7` input on the bridge (`agents/stages.md`), and the bridge admits stage tools only for `vmToolProfile`.
- **Retire `shared-vm-agent/1`.** It has the `/6` session tools through the guest's MCP proxy, but no isolated tool worker and no stage tools (`native-session-tools/1`). Giving it the stage tools would make it `shared-vm-agent/4`, which with public web pages turned off in Agent settings (`web.public_pages`, `agents/settings.service.ts`) covers the same use. Remove the `INTAKE_VM_AGENT_TOOLS=false` switch, or refuse it at startup as a retired setting.
- **Batches already on `/6`.** A batch whose Examine lead was sealed `/6` keeps sealing `/6` for its successors under any later configuration (`leadInputVersion` in `processing/stage-policy.service.ts`), so switching profiles alone does not end `/6` work. Wipe the development databases when this lands, as the no-compatibility decision allows, or refuse a `/6` lead's successors with a reset message.
- **Settings and docs.** The startup output, the profile table in `docs/development.md`, `intake-server/src/agents/worker.md` and the deployment guide name the new host profile.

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
