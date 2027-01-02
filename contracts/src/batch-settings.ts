import {
  effectiveSettingsIntent,
  type CaptureBatchSettingsChangeDto,
  type CaptureDefaultLocationSettingDto,
  type CaptureDraftEditDto,
  type CaptureReferenceDraftDto,
  type CaptureSettingsEditsDto,
  type CaptureSettingsIntentDto,
} from './capture-intent.ts'
import type { CaptureSnapshotDto } from './capture.ts'
import { mayReplace, sameSaved } from './replaced-value.ts'

/** Every setting of a batch, by the name its change is sent and refused under. */
export type BatchSettings = {
  [Name in keyof CaptureSettingsEditsDto]-?: NonNullable<CaptureSettingsEditsDto[Name]>['value']
}
export type BatchSetting = keyof BatchSettings

/** The settings with the new records they name. */
export type BatchSettingsState = {
  settings: BatchSettings
  drafts: readonly CaptureReferenceDraftDto[]
}

/** The new records a save names, in the list of what was changed since. */
export const CHANGED_DRAFTS = 'drafts'

function savedLocation(batch: CaptureSnapshotDto): CaptureDefaultLocationSettingDto {
  const draft = batch.settings_intent?.default_location_draft
  const { location } = batch.defaults
  if (draft) {
    return { mode: 'draft', draft_id: draft }
  }
  if (location.mode === 'set') {
    return location.value.model === 'location'
      ? { mode: 'set', value: { ...location.value, model: 'location' } }
      : { mode: 'unknown' }
  }
  return location.mode === 'inherit' ? { mode: 'unset' } : location
}

/** The batch's settings as saved, with every new record it holds. */
export function savedBatchSettings(batch: CaptureSnapshotDto): BatchSettingsState {
  const { supplier, order, shared_tags: tags, purchase_order } = effectiveSettingsIntent(batch)

  const note = (scope: 'batch' | 'order') =>
    batch.setting_notes.find((record) => record.scope === scope)?.text ?? null

  return {
    settings: {
      title: batch.title,
      default_location: savedLocation(batch),
      supplier,
      order_number: order.reference,
      purchase_date: order.purchase_date,
      shared_tags: tags.manual,
      auto_tags: tags.auto,
      purchase_order: purchase_order ?? null,
      batch_note: note('batch'),
      order_note: note('order'),
    },
    drafts: batch.reference_drafts.map(
      ({ draft_id, kind, value }) => ({ draft_id, kind, value }) as CaptureReferenceDraftDto,
    ),
  }
}

/** The intent record these settings are kept as. */
export function settingsIntent(settings: BatchSettings): CaptureSettingsIntentDto {
  const { purchase_order } = settings
  return {
    supplier: settings.supplier,
    order: { reference: settings.order_number, purchase_date: settings.purchase_date },
    shared_tags: { manual: settings.shared_tags, auto: settings.auto_tags },
    ...(purchase_order && { purchase_order }),
  }
}

/** The new records the settings name themselves, by ID. */
export function draftsInUse({ default_location: location, supplier }: BatchSettings) {
  const used = new Set<string>()
  if (location.mode === 'draft') {
    used.add(location.draft_id)
  }
  if (supplier.selection.mode === 'draft') {
    used.add(supplier.selection.draft_id)
  }
  return used
}

const draftOf = (drafts: readonly CaptureReferenceDraftDto[], id: string) =>
  drafts.find((draft) => draft.draft_id === id)

/** The settings that can name a new record, which is then part of them. */
const RECORD_KIND: { readonly [Name in BatchSetting]?: CaptureReferenceDraftDto['kind'] } = {
  supplier: 'company',
  default_location: 'location',
}

/**
 * What a save changes to take the settings from `base` to `next`, or null for nothing. A supplier or
 * location is named with its new record when either changed, so the server compares both. So is each
 * record the settings stop using, so that no change to it is dropped unseen.
 */
export function settingsEdit(
  base: BatchSettingsState,
  next: BatchSettingsState,
): Omit<CaptureBatchSettingsChangeDto, 'stock_defaults'> | null {
  const names = Object.keys(base.settings) as BatchSetting[]
  const before = draftsInUse(base.settings)
  const after = draftsInUse(next.settings)

  const stays = (id: string) => after.has(id) && draftOf(next.drafts, id) !== undefined

  const dropped = base.drafts.filter(({ draft_id: id }) => before.has(id) && !stays(id))
  const edited = next.drafts.filter(
    ({ draft_id: id, value }) =>
      !dropped.some((draft) => draft.draft_id === id) &&
      !sameSaved(draftOf(base.drafts, id)?.value ?? null, value),
  )
  const changed = names.filter(
    (name) =>
      !sameSaved(base.settings[name], next.settings[name]) ||
      [...edited, ...dropped].some(({ kind }) => kind === RECORD_KIND[name]),
  )
  if (!changed.length) {
    return null
  }
  const kinds = changed.map((name) => RECORD_KIND[name])
  const named = next.drafts.filter(
    (draft) => edited.includes(draft) || (after.has(draft.draft_id) && kinds.includes(draft.kind)),
  )

  const replaced = (draft: CaptureReferenceDraftDto) => ({
    ...draft,
    base: draftOf(base.drafts, draft.draft_id)?.value ?? null,
  })

  return {
    kind: 'batch_settings',
    settings: Object.fromEntries(
      changed.map((name) => [name, { base: base.settings[name], value: next.settings[name] }]),
    ) as CaptureSettingsEditsDto,
    drafts: [
      ...named.map(replaced),
      ...dropped.map((draft) => ({ ...replaced(draft), value: null })),
    ] as CaptureDraftEditDto[],
  }
}

/**
 * The settings once a save is applied to what is saved now, or the names of those whose value is
 * neither what the save replaces nor what it makes them. An edit to a new record the settings
 * wouldn't use counts as one, because they used it when the edit was made.
 */
export function settingsAfter(
  saved: BatchSettingsState,
  change: Pick<CaptureBatchSettingsChangeDto, 'settings' | 'drafts'>,
): BatchSettingsState | { changed: string[] } {
  const changed: string[] = []
  const settings: Record<string, unknown> = { ...saved.settings }

  for (const [name, edit] of Object.entries(change.settings)) {
    if (!mayReplace<unknown>(settings[name], edit)) {
      changed.push(name)
    }
    settings[name] = edit.value
  }
  const next = settings as BatchSettings
  const named = new Set(change.drafts.map((edit) => edit.draft_id))
  const [before, used] = [draftsInUse(saved.settings), draftsInUse(next)]
  // One the settings start or stop using has to be named, or a change to it could go unseen.
  const unnamed = [...before, ...used].some(
    (id) => before.has(id) !== used.has(id) && !named.has(id) && draftOf(saved.drafts, id),
  )
  const moved = change.drafts.some(
    (edit) => !mayReplace<unknown>(draftOf(saved.drafts, edit.draft_id)?.value ?? null, edit),
  )
  // A page that names the record alone would otherwise edit one that another client left.
  const unused = change.drafts.some(({ draft_id: id, value }) => value && !used.has(id))
  if (unnamed || moved || unused) {
    changed.push(CHANGED_DRAFTS)
  }
  if (changed.length) {
    return { changed }
  }
  const kept = change.drafts.flatMap(({ draft_id, kind, value }) =>
    value ? [{ draft_id, kind, value } as CaptureReferenceDraftDto] : [],
  )
  return {
    settings: next,
    drafts: [...kept, ...saved.drafts.filter(({ draft_id: id }) => used.has(id) && !named.has(id))],
  }
}
