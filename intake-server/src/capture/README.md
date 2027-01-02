# Capture state

**Purpose** — Preserve human choices while updating lot membership and defaults.

**Include** — Versioned observations, edit protection, inherited context and the rules for forming lots.

**Exclude** — See [server architecture](../../ARCHITECTURE.md) for lock ordering and [records](../../records.md) for review projections.

## Evidence observations and agent-formed lots

Migration `0019` adds `capture_evidence_observation` (an item seen in one region of one evidence version; unrelated to the inventory-read `capture_observation`) and `capture_lot_evidence_observation` (lot membership, `active` or `suggested`).
Lots gain `origin`, `agent_session_id`, `operator_edited`, `estimated_quantity` with its `quantity_basis`, `observation_set_version` and `changed_revision`.
`capture_revision` and `capture_subject` record the agent session beside the unchanged operator `actor_id`.

The Examine lead session writes through `capture/evidence-observations.service.ts` (`record_observation`, `propose_lot`, `regroup`) on its own `agent_writer` role, which inherits nothing from the runner and is granted by `grantAgentWriter`.
Those writes lock only the rows they touch: a row changed after the agent's `base_revision`, missing, retired or on a photo removed from the batch makes the call `stale`, while an unrelated operator edit does not.
Rows the operator has edited only receive suggestions. Database guards refuse an agent principal that inserts operator rows or a subject without its session, or flips edit state.
They also refuse it when it updates or relinks an edited or operator lot or observation except through a suggested row, renames a subject it did not create or a lot the operator edited (operator Part renames are not tracked, and the application never renames Parts as the agent), records a capture revision without its session or under another actor, or queues a non-`process` command.
The role has no selection or note insert, so counted quantities and approvals stay human. Agent principals are the members of `intake_agent_writer_marker`, excluding superusers.
Every write advances the batch revision and publishes `capture_changed`.

Operator observation edits (`observation`, `observation_move`, `observation_suggestion`) mark the observation and touched lots edited.
So does every operator lot command (lot edits, bulk edits, `move_lots`), and split (per-child `observation_ids`), merge (union of active observations) and retirement mark their predecessor lots.
Retired lots count as edited, so observations left on them are only suggested elsewhere. `media/read.service.ts` adds lots reached through active observations to `linked_subject_ids`.
Region crops come from the decoded preview through `media/region-crops.ts` into a private cache outside `BlobStore`. Retained command records, idempotent request and response bytes and snapshot size checks use `canonicalRecord`, which keeps safe integers and is byte-identical to `canonical` for documents without numbers.

Migration `0028` adds `capture_evidence_observation.same_item_as`, set by the operator's `observation_same_item` edit: one observation of a lot shows the same physical item as another of that lot, so `lotItemCount` (contracts) counts the group once, by its largest visible count.
A mark across lots is refused (`same_item_different_lots`). Groups stay flat, every mark naming the group's first observation, and both observations become operator-edited so the lead session cannot move either; the lead session has no grant on the column and may not insert a marked row.
After every operator observation edit and split or merge, marks are cleared whose two observations are no longer active in one lot, or both in none.

An observation on removed evidence is hidden, and its mark must not end unseen. So a group is shown under its first observation or, when that is hidden, the oldest still shown.
Hidden ones go wherever that one is moved, marked or split to. Another observation of the group moves alone.

An edit that confirms a proposed value says so (`confirms_proposed`), and is refused as `proposal_changed` unless Records, worked out again under the edit's lock, still offers exactly that change. Removing a photo or publishing a newer value doesn't always raise the batch revision.
An operator's move, mark or accepted suggestion says the lot and group it was shown with. It is refused as `region_changed` when the read in its own transaction differs, because removing or restoring a photo doesn't raise the batch revision.
A split that places some observations must place exactly those shown, or is refused the same way.
The lead session's `read_batch` view carries the marks.

Migration `0027` adds `capture_lot.formed_at`, which a `BEFORE INSERT` trigger always sets to `now()`, so neither the operator's role nor the lead session's can choose it, and the identity trigger keeps it unchanged.

## Capture settings and grouped context foundations

A `batch_settings` edit ([below](#batch-settings-intent)) sets the batch's title, default location and supplier/date/tag context. A batch has no default quantity: a lot's quantity reading `inherit` was never given.
Per-lot context preserves explicit inheritance/clear/unknown modes. Supplier choices bind to same-batch, same-target supplier-company observations.
Calendar dates remain date strings; no context value creates an inventory effect. Immutable `capture_context` versions are retained.
Splits copy explicit context; conflicting merged context becomes unknown rather than guessed.

Group rename/retirement and per-evidence notes are append-only. `move_many` and `ungroup` serialize under the existing Capture/media locks and commit all memberships together.
Ungroup retires active presentation without deleting originals, links, group identities or historical instructions. Current group notes reuse Capture's versioned instruction authority and reject writes to retired groups under the shared Capture lock.

Relevant group labels/notes and evidence notes enter the `media-inputs/3` manifest, whose context lists are empty when none is relevant. Part attachments cannot enter Processing.
Capture context materializes as bounded untrusted human notes with retained IDs/actors/versions. Group/evidence note text remains verbatim with scope/version sealed separately in the media descriptor.
Review fact/media digests invalidate stale dependencies. Native prompts receive only scoped retained context; no new tool/provider or execution capability is granted.
Interpreted media and compiled HTTP validation share the same exact int64 bound.

These are additive backend contracts. Capture UI consolidation follows separately. Older frontend builds fail closed on unknown response fields after new context is stored and need reload; stale old revisions cannot erase context.
Deploy compatible generated clients with consumers, preserve drafts and do not remove additive APIs before rolling consumers back.

## Batch settings intent

Migration `0014_capture_settings_intent.sql` adds append-only `capture_settings_intent`, `capture_setting_note`, `capture_reference_draft_identity` and `capture_reference_draft` records, owned by `capture/settings-intent.service.ts`.
The `batch_settings` edit changes any of the title, the Default location selection, supplier/order/tag intent, batch and order notes and the new-record drafts under one revision, using the existing batch lock, expected revision and payload-bound idempotency.
It names each setting it changes with the saved value it replaces. Under the lock, `settingsAfter` in contracts applies it to what is saved, and a setting that is saved as neither value refuses the whole save as `setting_changed`, naming each one. The same holds for a draft the settings start, change or stop using. An edit to one they would not use is refused too, even while a Part keeps it, because another client has chosen something else since.
So a page that is wrong about what is newest is refused, and can't overwrite. Batch and group instructions follow the same rule (`instructions_changed`).
Only facts that differ from retained state receive a new version.
A draft the settings no longer use is retired, except a new supplier that a Part or a supplier part choice still names.

Intent is human request, not an effect. Supplier absence is separate from its selection so it can be restored. Order reference and purchase date are Auto, None or Manual; Manual keeps exact text and calendar strings.
Shared tags keep manual values and an independent Auto flag, which lets Research [suggest tags](../agents/tools/README.md#suggested-tags). Batch and order notes are distinct scopes; Remove writes a `null` tombstone and earlier text stays in history.
These notes never append to the immutable human-note table.

The purchase order settings are part of the intent. Review owns when they may change, through the `orderSettings` hook (`review/purchase-order/order-settings.service.ts`), and reads InvenTree before the save takes a lock.

Drafts have a stable client-generated ID whose kind is fixed by an identity row. Location parents must be same-batch, same-target location observations.
Company logos are proved same-batch media by a composite FK, and the media-owned `retainedImageVersion` seam admits only PNG/JPEG versions.
A retired draft is never deleted. A location draft chosen as Default location is recorded on the intent record through a kind-checked FK, and the existing location selection becomes `unset`.
No draft reaches the inventory transport; supervised creation is separate work.

Each intent change also writes the derived batch-level `capture_context` row, so Processing context notes, Review fingerprints and lot inheritance keep their existing inputs.
`batchContextFromIntent` in contracts gives it, and it gets a new version only when it changes.
Before the first save, `effectiveSettingsIntent` in contracts reads the empty intent.
A snapshot carries every batch, Part and lot field: an empty list or record when there is nothing, `settings_intent` as `null` until it is saved, and each lot's flags as `false`. Four stay optional because absence means something: a Part's `location` (no assignment set or cleared), and a lot's `excluded`, `estimated_quantity` and `quantity_basis` (none was given). An observation's `mapping`, `path`, `structural` and `same_item_as` are optional too.

Location precedence: migration `0015_capture_group_location.sql` adds append-only `capture_group_location` (owned by `capture/locations.service.ts`) for evidence-group assignments; shared-Part assignments reuse `capture_selection` with `field='location'` on the Part subject.
Both are `set` (a same-batch location observation) or `clear`; `unset` removes one, leaving `parts[].location` out of the snapshot and the group out of `group_locations`.
A retired group's assignment is dropped from the snapshot. The pure `resolveLotLocation` in contracts resolves each physical lot: its own value, then its shared Part, then every active group holding evidence linked to the lot (these must agree), then the batch default; `clear` stops the fallback.
`review/model.ts` blocks `location_conflict` and `location_groups_unavailable` rather than choosing, and records a Part or group source in the lot's review facts, or null for a lot or batch source.
Processing never reads locations and leaves Part assignments out of every sealed input version.
