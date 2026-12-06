# Change proposal

## Problem and intended outcome

A tool-capable VM session whose evidence arrives as a file path still stops after about 8 MiB of images in one turn. The guest writes each image to a temporary file and the model opens that path with its own file tool, so the bytes are not inline content in the provider request. The coordinator should keep delivering those images. Inline delivery keeps the 8 MiB run budget.

## Change identity and linked items

Change name: `skip-file-delivery-image-budget`.

Linked BI items: None. This corrects the budget for an existing delivery mode. It is not a new backlog item.

## Current behavior and evidence

`SESSION_IMAGE_BUDGET_BYTES` in `intake-server/src/agents/tools/handlers.ts` is 8 MiB per provider run. `reserveImageBudget` runs in the coordinator before the guest sees the reply. When the next image would pass the budget, `fetch_evidence` still succeeds and returns page metadata with no image. Image tools and ask previews refuse with `capacity_reached`.

On 2026-12-01, Examine session `ac0acdff-50e0-4c0a-a672-d207e1a630e9` was running with `INTAKE_VM_EVIDENCE_IMAGE=original` and `INTAKE_VM_EVIDENCE_DELIVERY=file`. Three original photos, about 8.4 MB together, filled the budget. The other photos in that turn came back without image data, and the agent reported that only three images were provided.

File staging happens later, in the guest (`stage-evidence.ts`). The coordinator did not know the delivery mode: `INTAKE_VM_EVIDENCE_DELIVERY` was forwarded to the relay, not to the session worker. The per-image preview cap and the 12 MiB evidence frame are separate and already let a single phone JPEG through.

## Scope and non-goals

Included: when the session coordinator is serving a VM bridge and the delivery mode is `file`, do not count or withhold images for the 8 MiB run budget. That covers `fetch_evidence`, image tools and ask previews, which the guest all stages as files. Forward the resolved mode to the session worker. Inline delivery, sessions without a VM bridge, per-image preview bounds, the evidence frame and the host-native 8 MiB prompt cap stay as they are.

Not included: raising the evidence frame, changing what original mode sends, changing the history caption, or telling the agent why an inline image was withheld.

## Reuse and dependency assessment

No new package. The delivery enum and the budget reservation already exist.

| Option | Goal fit and strengths | Limitations, risks and total adoption cost | Primary evidence and date checked | Unknowns / proof of fit |
| --- | --- | --- | --- | --- |
| Skip `reserveImageBudget` when the coordinator's delivery mode is `file` | Reuses the existing mode and the existing reservation. Inline and host sessions keep the cap. No dependency. | The coordinator and the relay must agree on the mode. One reply must still fit the 12 MiB evidence frame, because the guest still receives the bytes before it writes the file. | `handlers.ts` `reserveImageBudget`, `stage-evidence.ts`, `frames.ts` `evidenceReplyLimit`, read 2026-12-01. The three delivered originals that day were each under that frame. | A single original whose base64 reply exceeds 12 MiB still cannot cross. Not observed for the phone JPEGs in this batch. |
| Raise the 8 MiB cap for every delivery mode | Would also let more inline images through. | Inline images are provider content. The cap is what keeps one turn from attaching an unbounded set. | `SESSION_IMAGE_BUDGET_BYTES` and the native prompt cap in `prompt.ts`, read 2026-12-01. | None. |
| Remove the cap entirely | Simplest. | Host and inline sessions would send unbounded images into the provider request. | The same reservation serves those sessions. | None. |

Recommended direction: skip the reservation only for file delivery on a VM coordinator. A library cannot see the guest path or the provider request, and the reservation should stay for inline images.

## Capabilities

### New capabilities

None.

### Modified capabilities

`processing-agent-sessions`. File delivery no longer applies the 8 MiB run image budget. Inline delivery still does. The development launcher forwards the mode to the session coordinator.

## Impact and dependencies

Intake server session tools and the development launcher. No migration and no contract change. A deployed coordinator that has a VM bridge and leaves the variable unset follows the relay default, which is file, and stops applying the budget. An installation that sets `inline` only on the relay must set it on the coordinator as well.

## Open decisions and assumptions

None. File delivery means every image the guest stages as a path, not only `fetch_evidence`.
