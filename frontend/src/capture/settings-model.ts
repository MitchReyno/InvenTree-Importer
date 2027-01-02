import {
  ORDER_NUMBER_MAX_CHARACTERS,
  STOCK_DEFAULT_FIELDS,
  draftsInUse,
  effectiveSettingsIntent,
  sameSelection,
  sameSetting,
  savedBatchSettings,
  settingsEdit,
  settingsIntent,
  stockDefaults,
  storedText,
  validate,
  type BatchSettingsState,
  type CaptureBatchSettingsChangeDto,
  type CaptureStockDefaultsDto,
  type StockDefaultField,
  type StockDefaultSelections,
  type StockPackagingDto,
  type CaptureDefaultLocationSettingDto,
  type CaptureReferenceDraftDto,
  type CaptureSettingsIntentDto,
} from '@invimport/contracts'
import type { Held, SettingsDraft } from './settings-merge'
import type { Snapshot } from './types'
import {
  CHANGED_SINCE,
  CURRENCY_FORMAT,
  batchProblem,
  currencyProblem,
  stockSelectionText,
  storedPackaging,
  storedTags,
  type StockConflict,
} from '#/records/stock-details'

/** The batch's stock defaults as text; an empty field is unset. */
export type StockDefaultValues = {
  batch: string
  tags: string
  packaging: string
  seal: string
  currency: string
}

export type SettingsValues = {
  title: string
  batchNote: string | null
  orderNote: string | null
  defaultLocation: CaptureDefaultLocationSettingDto
  intent: CaptureSettingsIntentDto
  drafts: CaptureReferenceDraftDto[]
  stock: StockDefaultValues
  /**
   * The stock defaults as saved when the fields last took them: on load, on following a newer
   * save and on each acknowledged save. A save sends it as their base, so the server refuses to
   * change a default saved by someone else since.
   */
  stockBase: StockDefaultSelections
}

/** All the panel's form holds: what it shows, and what each value was taken from. */
export type SettingsForm = SettingsValues & {
  instructions: string
} & Pick<SettingsDraft, 'base' | 'kept'>

type Selection = { mode: string; value?: unknown }

/** The stock defaults as the fields show them; an empty field is unset. */
function stockDefaultValues(defaults: StockDefaultSelections): StockDefaultValues {
  const set = <T>(selection: Selection) =>
    selection.mode === 'set' ? (selection.value as T) : undefined

  const packaging = set<StockPackagingDto>(defaults.packaging)
  return {
    batch: set<string>(defaults.batch) ?? '',
    tags: (set<string[]>(defaults.tags) ?? []).join(', '),
    packaging: packaging?.kind ?? '',
    seal: packaging?.seal ?? '',
    currency: set<string>(defaults.currency) ?? '',
  }
}

/** The fields of a stock default as they show a saved value, for taking it in place of a draft. */
export function stockDefaultFields(
  field: StockDefaultField,
  selection: Selection,
): Partial<StockDefaultValues> {
  const shown = stockDefaultValues({
    ...stockDefaults({ defaults: {}, lots: [] }),
    [field]: selection,
  })
  return field === 'packaging'
    ? { packaging: shown.packaging, seal: shown.seal }
    : { [field]: shown[field] }
}

type Shown = Omit<SettingsValues, 'stock' | 'stockBase'>

/** These settings as the form's fields hold them. */
const shownSettings = ({ settings, drafts }: BatchSettingsState): Shown => ({
  title: settings.title,
  batchNote: settings.batch_note,
  orderNote: settings.order_note,
  defaultLocation: settings.default_location,
  intent: settingsIntent(settings),
  drafts: [...drafts],
})

export function settingsValues(batch: Snapshot): SettingsValues {
  return {
    ...shownSettings(savedBatchSettings(batch)),
    stock: stockDefaultValues(stockDefaults(batch.stock)),
    stockBase: stockDefaults(batch.stock),
  }
}

/** What the batch has saved, with its custom instructions. */
export const savedValues = (batch: Snapshot, instructions: string): Held => ({
  ...savedBatchSettings(batch),
  instructions,
})

/** The form as it opens on what is saved. */
export function settingsForm(batch: Snapshot, instructions: string): SettingsForm {
  const base = savedValues(batch, instructions)
  return { ...settingsValues(batch), instructions, base, kept: {} }
}

/** The form with everything changed in it dropped. */
export const discardedForm = ({ base, stockBase }: SettingsForm): SettingsForm => ({
  ...shownSettings(base),
  instructions: base.instructions,
  stock: stockDefaultValues(stockBase),
  stockBase,
  base,
  kept: {},
})

/** What the fields hold, as a save would keep it. A copy, since the form changes in place. */
function heldValues(form: Shown & { instructions: string }): Held {
  const { supplier, order, shared_tags: tags, purchase_order } = form.intent
  return structuredClone({
    settings: {
      title: form.title,
      default_location: form.defaultLocation,
      supplier,
      order_number: order.reference,
      purchase_date: order.purchase_date,
      shared_tags: tags.manual,
      auto_tags: tags.auto,
      purchase_order: purchase_order ?? null,
      batch_note: noteText(form.batchNote),
      order_note: noteText(form.orderNote),
    },
    drafts: form.drafts,
    instructions: form.instructions,
  })
}

export const settingsDraft = (form: SettingsForm): SettingsDraft => ({
  values: heldValues(form),
  base: form.base,
  kept: form.kept,
})

/** The fields a step changed. The rest stay as typed, such as a note of spaces alone. */
export function changedFields(before: SettingsDraft, { values, base, kept }: SettingsDraft) {
  const was = { ...shownSettings(before.values), instructions: before.values.instructions }
  const now = { ...shownSettings(values), instructions: values.instructions }
  const names = Object.keys(now) as (keyof typeof now)[]
  const changed = names.filter((name) => !sameSetting(was[name], now[name]))
  return {
    ...Object.fromEntries(changed.map((name) => [name, now[name]])),
    base,
    kept,
  } as Partial<SettingsForm>
}

const UNSET = { mode: 'unset' } as const

type Stored = {
  defaults: CaptureStockDefaultsDto
}

/** The stock defaults as Batch settings send them, every one, or why the server won't take them. */
function storedDefaults(values: StockDefaultValues): Stored | { problem: string } {
  const batch = values.batch.trim()
  const badBatch = batchProblem(batch)
  if (badBatch) {
    return { problem: badBatch }
  }
  const tags = storedTags(values.tags)
  if ('problem' in tags) {
    return tags
  }
  const packaging = storedPackaging(values.packaging, values.seal)
  if ('problem' in packaging) {
    return packaging
  }
  const currency = values.currency.trim().toUpperCase()
  if (currency && !/^[A-Z]{3}$/u.test(currency)) {
    return { problem: CURRENCY_FORMAT }
  }
  // Unchanged defaults write nothing, so sending all of them each save costs nothing.
  return {
    defaults: {
      batch: batch ? { mode: 'set', value: batch } : UNSET,
      tags: tags.tags.length ? { mode: 'set', value: tags.tags } : UNSET,
      packaging: packaging.packaging ? { mode: 'set', value: packaging.packaging } : UNSET,
      currency: currency ? { mode: 'set', value: currency } : UNSET,
    },
  }
}

/** Whether the operator changed a default's fields from the value they last took. */
function touchedDefault(
  values: SettingsValues,
  field: StockDefaultField,
  stored: ReturnType<typeof storedDefaults>,
) {
  const shown = stockDefaultFields(field, values.stockBase[field])
  const sameText = Object.entries(shown).every(
    ([key, text]) => values.stock[key as keyof StockDefaultValues] === text,
  )
  if (sameText) {
    return false
  }
  // An invalid draft can't be compared, so it counts as changed until corrected.
  return 'problem' in stored || !sameSelection(stored.defaults[field]!, values.stockBase[field])
}

/**
 * The defaults saved by someone else since the fields took them, which the operator changed too.
 * Nothing is sent until the operator keeps their value or takes the saved one for each.
 */
export function stockDefaultConflicts(
  values: SettingsValues,
  batch: Snapshot,
): StockConflict<StockDefaultField>[] {
  const saved = stockDefaults(batch.stock)
  const stored = storedDefaults(values.stock)
  const conflicts: StockConflict<StockDefaultField>[] = []
  for (const field of STOCK_DEFAULT_FIELDS) {
    const changedSince = !sameSelection(values.stockBase[field], saved[field])
    const differs = 'problem' in stored || !sameSelection(stored.defaults[field]!, saved[field])
    if (changedSince && differs && touchedDefault(values, field, stored)) {
      conflicts.push({ field, now: stockSelectionText(field, saved[field]) })
    }
  }
  return conflicts
}

/**
 * The values with each default the operator left alone following one saved since, field and
 * base, or null when none was. A save then keeps it rather than undoing it.
 */
export function followedStockDefaults(
  values: SettingsValues,
  batch: Snapshot,
): SettingsValues | null {
  const saved = stockDefaults(batch.stock)
  const stored = storedDefaults(values.stock)
  let next: SettingsValues | null = null
  for (const field of STOCK_DEFAULT_FIELDS) {
    if (
      sameSelection(values.stockBase[field], saved[field]) ||
      touchedDefault(values, field, stored)
    ) {
      continue
    }
    next ??= { ...values, stock: { ...values.stock }, stockBase: { ...values.stockBase } }
    Object.assign(next.stock, stockDefaultFields(field, saved[field]))
    Object.assign(next.stockBase, { [field]: saved[field] })
  }
  return next
}

/**
 * Why the stock defaults can't be saved yet, or null: a value the server refuses, a default saved
 * since the fields took it, or a cleared default currency an active lot's price still relies on.
 */
export function stockDefaultsProblem(values: SettingsValues, batch: Snapshot) {
  const stored = storedDefaults(values.stock)
  if ('problem' in stored) {
    return stored.problem
  }
  if (stockDefaultConflicts(values, batch).length) {
    return CHANGED_SINCE
  }
  const details = { defaults: stored.defaults, lots: batch.stock.lots }
  return currencyProblem(batch, details)
}

/** An order number as it reaches InvenTree, or null for none. */
const orderNumber = ({ order }: CaptureSettingsIntentDto) =>
  order.reference.mode === 'manual' ? storedText(order.reference.value) || null : null

/** Why the order's number or date can't be saved as entered, each said beside its field. */
export function orderProblems({ intent }: SettingsValues, batch: Snapshot) {
  const { reference, purchase_date: date } = intent.order
  const problems: { number?: string; date?: string } = {}
  const number = orderNumber(intent)
  const length = [...(number ?? '')].length
  if (reference.mode === 'manual' && number === null) {
    problems.number = 'Enter the order number, or choose Auto or None.'
  } else if (
    length > ORDER_NUMBER_MAX_CHARACTERS &&
    number !== orderNumber(effectiveSettingsIntent(batch))
  ) {
    problems.number = `InvenTree keeps ${ORDER_NUMBER_MAX_CHARACTERS} characters of an order number, and this has ${length}.`
  }
  if (date.mode === 'manual' && !date.value) {
    problems.date = 'Enter the purchase date, or choose Auto or None.'
  }
  return problems
}

/** Whether the batch names no supplier, which an order can't be made without. */
export const supplierUnset = ({ supplier }: CaptureSettingsIntentDto) =>
  supplier.absent || supplier.selection.mode === 'unset'

/** Turns the order on or off. Turned on anew it is another order, as the last may have ended. */
export function withOrder(
  values: SettingsValues,
  enabled: boolean,
  batch: Snapshot,
  /** No round adds to the saved order any more. */
  spent: boolean,
): CaptureSettingsIntentDto {
  const { intent } = values
  const { purchase_order: saved, order: savedFields } = effectiveSettingsIntent(batch)
  const kept = intent.purchase_order ?? { receiving: 'receive', missing_sku: 'link' }
  // Turning back on what was never saved as off goes on with the same order.
  const draftId = saved?.enabled && !spent ? saved.draft_id : crypto.randomUUID()
  // Turned off, the fields are hidden, so one that can't be saved would hold every setting back.
  const problems = enabled ? {} : orderProblems(values, batch)
  return {
    ...intent,
    order: {
      reference: problems.number ? savedFields.reference : intent.order.reference,
      purchase_date: problems.date ? savedFields.purchase_date : intent.order.purchase_date,
    },
    purchase_order: {
      ...kept,
      draft_id: enabled ? draftId : (intent.purchase_order?.draft_id ?? draftId),
      enabled,
    },
  }
}

/** Blank text means no current note; a cleared note becomes a Remove tombstone. */
const noteText = (value: string | null) => (value && value.trim() ? value : null)

/** What a save of the settings changes: null for nothing, or `invalid` for input it can't take. */
export type SettingsSave = CaptureBatchSettingsChangeDto | null | 'invalid'

/**
 * The save these values need, each with the value it replaces. It is a deep copy: form state is
 * mutated in place, and a queued request must stay frozen.
 */
export function settingsChange(
  values: SettingsValues,
  base: BatchSettingsState,
  batch: Snapshot,
): SettingsSave {
  const stock = storedDefaults(values.stock)
  const order = orderProblems(values, batch)
  if ('problem' in stock || stockDefaultsProblem(values, batch) || order.number || order.date) {
    return 'invalid'
  }
  const { settings, drafts } = heldValues({ ...values, instructions: '' })
  const used = draftsInUse(settings)
  const next = { settings, drafts: drafts.filter((draft) => used.has(draft.draft_id)) }
  const edit = settingsEdit(base, next)
  const stockChanged = STOCK_DEFAULT_FIELDS.some(
    (field) => !sameSelection(stock.defaults[field]!, values.stockBase[field]),
  )
  if (!edit && !stockChanged) {
    return null
  }
  const change: CaptureBatchSettingsChangeDto = structuredClone({
    ...(edit ?? { kind: 'batch_settings', settings: {}, drafts: [] }),
    ...(stockChanged && { stock_defaults: { ...stock.defaults, base: values.stockBase } }),
  })
  try {
    // The queue supplies the real revision when it sends; validation only checks the change.
    validate('CaptureEdit', { expected_revision: '1', change })
    return change
  } catch {
    return 'invalid'
  }
}

/**
 * Why the settings can't be saved as entered, when no field says so itself: the stock defaults
 * show their own problem, and the title and the order's fields theirs, so this covers any other value the contract refuses.
 */
export function unsavableSettings(
  values: SettingsValues,
  base: BatchSettingsState,
  batch: Snapshot,
) {
  const order = orderProblems(values, batch)
  // The order's fields show only while it is on.
  const saidThere = values.intent.purchase_order?.enabled && (order.number || order.date)
  if (!values.title.trim() || stockDefaultsProblem(values, batch) || saidThere) {
    return null
  }
  return settingsChange(values, base, batch) === 'invalid'
    ? 'These settings can’t be saved as entered, so nothing was sent. Check each value.'
    : null
}

export function referenceLabel(batch: Snapshot, observationId: string) {
  return batch.observations.find((item) => item.id === observationId)?.label ?? 'Selected record'
}

/** The supplier as its picker names it, or nothing while none is chosen. */
export function supplierName(batch: Snapshot, { intent, drafts }: SettingsValues) {
  const { absent, selection } = intent.supplier
  if (absent) {
    return 'No supplier'
  }
  if (selection.mode === 'existing') {
    return referenceLabel(batch, selection.reference.observation_id)
  }
  return selection.mode === 'draft'
    ? drafts.find((draft) => draft.draft_id === selection.draft_id)?.value.name || undefined
    : undefined
}
