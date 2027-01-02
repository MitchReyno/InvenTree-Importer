import { EMPTY_CAPTURE } from '@invimport/contracts/testing'
import {
  emptySettingsIntent,
  savedBatchSettings,
  type CaptureSnapshotDto,
} from '@invimport/contracts'
import { IntakeRequestError } from '@invimport/contracts/client'
import { describe, expect, it } from 'vitest'
import { classifyFailure, failureMessage } from '#/operator/command-failure'
import {
  orderProblems,
  settingsChange,
  settingsDraft,
  settingsForm,
  settingsValues,
  discardedForm,
  changedFields,
  supplierUnset,
  unsavableSettings,
  withOrder,
  type SettingsValues,
} from './settings-model'

const batch = {
  ...EMPTY_CAPTURE,
  id: '10000000-0000-4000-8000-000000000001',
  source_id: '20000000-0000-4000-8000-000000000002',
  actor_id: '30000000-0000-4000-8000-000000000003',
  target_context_id: '40000000-0000-4000-8000-000000000004',
  title: 'Two packets',
  revision: '1',
  updated_at: '2026-11-03T00:00:00Z',
  archived: false,
  defaults: { location: { mode: 'clear' } },
  lots: [],
  parts: [],
  notes: [],
  observations: [],
  cursor: { stream_id: '50000000-0000-4000-8000-000000000005', sequence: '0' },
} as unknown as CaptureSnapshotDto

/** What the form's values would save on the batch they were taken from. */
const change = (values: SettingsValues, from: CaptureSnapshotDto) =>
  settingsChange(values, savedBatchSettings(from), from)

const unsavable = (values: SettingsValues, from: CaptureSnapshotDto) =>
  unsavableSettings(values, savedBatchSettings(from), from)

describe('batch settings that cannot be saved', () => {
  it('say why when the contract refuses a value no field explains', () => {
    const values = { ...settingsValues(batch), batchNote: 'x'.repeat(9000) }
    expect(change(values, batch)).toBe('invalid')
    expect(unsavable(values, batch)).toMatch(/can’t be saved as entered/)
    expect(unsavable(settingsValues(batch), batch)).toBeNull()
  })

  it('leave a stock defaults problem to the stock defaults', () => {
    const values = settingsValues(batch)
    values.stock.tags = 'NSN 12'
    expect(change(values, batch)).toBe('invalid')
    expect(unsavable(values, batch)).toBeNull()
  })
})

describe('stock refusals from the server', () => {
  it.each([
    ['nsn_invalid', /13 digits/],
    ['packaging_too_long', /50 characters/],
    ['price_too_precise', /six decimal places/],
    ['price_currency_required', /needs a currency/],
    ['tags_too_many', /at most 32/],
  ])('%s is shown with its reason', (code, reason) => {
    const failure = classifyFailure(new IntakeRequestError(409, code))
    expect(failureMessage(failure)).toMatch(reason)
  })
})

describe('the order in a batch’s settings', () => {
  const draft_id = 'd0000000-0000-4000-8000-000000000001'

  const saved = (enabled: boolean, number?: string) => {
    const intent = { ...emptySettingsIntent() }
    if (number) {
      intent.order = { ...intent.order, reference: { mode: 'manual', value: number } }
    }
    const purchase_order = { draft_id, enabled, receiving: 'link', missing_sku: 'ask' } as const
    return {
      ...batch,
      settings_intent: { value: { ...intent, purchase_order }, default_location_draft: null },
    } as unknown as CaptureSnapshotDto
  }

  const numbered = (value: string, from = saved(true)) => {
    const values = settingsValues(from)
    values.intent = {
      ...values.intent,
      order: { ...values.intent.order, reference: { mode: 'manual', value } },
    }
    return values
  }

  it('says beside the number why it can’t be saved, and nowhere else while it shows', () => {
    const long = numbered('A'.repeat(65))
    expect(orderProblems(long, saved(true)).number).toMatch(/keeps 64 characters .* has 65\./)
    expect(change(long, saved(true))).toBe('invalid')
    expect(unsavable(long, saved(true))).toBeNull()
    expect(orderProblems(numbered(' '), saved(true)).number).toMatch(/^Enter the order number/)
    expect(orderProblems(numbered(`${'A'.repeat(64)}  `), saved(true))).toEqual({})
    // While off, its fields don’t show.
    const off = numbered('A'.repeat(65), saved(false))
    expect(unsavable(off, saved(false))).toMatch(/can’t be saved as entered/)
  })

  it('keeps a number the batch already had, however long', () => {
    const had = saved(true, 'A'.repeat(65))
    expect(orderProblems(settingsValues(had), had)).toEqual({})
    expect(change(settingsValues(had), had)).toBeNull()
    const values = { ...settingsValues(had), title: 'Renamed' }
    expect(change(values, had)).toMatchObject({ settings: { title: { value: 'Renamed' } } })
  })

  it('turned on again is another order only once it was saved as off', () => {
    const on = settingsValues(saved(true))
    const off = { ...on, intent: withOrder(on, false, saved(true), false) }
    const order = on.intent.purchase_order
    expect(off.intent.purchase_order).toEqual({ ...order, enabled: false })
    expect(withOrder(off, true, saved(true), false).purchase_order).toEqual(order)
    const anew = withOrder(off, true, saved(false), false).purchase_order!
    expect(anew).toMatchObject({ enabled: true, receiving: 'link', missing_sku: 'ask' })
    expect(anew.draft_id).not.toBe(draft_id)
  })

  it('turned on again is another order at once when the saved one is spent', () => {
    const on = settingsValues(saved(true))
    const off = { ...on, intent: withOrder(on, false, saved(true), true) }
    expect(off.intent.purchase_order!.draft_id).toBe(draft_id)
    const anew = withOrder(off, true, saved(true), true).purchase_order!
    expect(anew.enabled).toBe(true)
    expect(anew.draft_id).not.toBe(draft_id)
  })

  it('turned off puts back a number or date that can’t be saved, and keeps one that can', () => {
    const had = saved(true, 'R-771')
    const long = numbered('A'.repeat(65), had)
    long.intent.order.purchase_date = { mode: 'none' }
    const off = { ...long, intent: withOrder(long, false, had, false) }
    expect(off.intent.order).toEqual({
      reference: { mode: 'manual', value: 'R-771' },
      purchase_date: { mode: 'none' },
    })
    expect(change(off, had)).toMatchObject({
      settings: { purchase_date: { value: { mode: 'none' } }, purchase_order: {} },
    })
  })

  it('needs a supplier the batch names', () => {
    const intent = emptySettingsIntent()
    expect(supplierUnset(intent)).toBe(true)
    const chosen = { absent: false, selection: { mode: 'draft' as const, draft_id } }
    expect(supplierUnset({ ...intent, supplier: chosen })).toBe(false)
    expect(supplierUnset({ ...intent, supplier: { ...chosen, absent: true } })).toBe(true)
  })
})

describe('what a save of the settings sends', () => {
  it('names only what differs from the value it was taken from', () => {
    const values = settingsValues(batch)
    expect(change(values, batch)).toBeNull()
    expect(change({ ...values, batchNote: '  ' }, batch)).toBeNull()
    expect(change({ ...values, title: 'Mine' }, batch)).toEqual({
      kind: 'batch_settings',
      settings: { title: { base: 'Two packets', value: 'Mine' } },
      drafts: [],
    })
  })

  it('takes each base from the form, whatever the newest batch holds', () => {
    const values = { ...settingsValues(batch), title: 'Mine' }
    const newest = { ...batch, title: 'Theirs' }
    expect(settingsChange(values, savedBatchSettings(batch), newest)).toMatchObject({
      settings: { title: { base: 'Two packets' } },
    })
  })

  it('sends the stock defaults with their own base only when one changed', () => {
    const values = settingsValues(batch)
    values.stock.currency = 'aud'
    expect(change(values, batch)).toMatchObject({
      settings: {},
      stock_defaults: {
        currency: { mode: 'set', value: 'AUD' },
        base: { currency: { mode: 'unset' } },
      },
    })
  })

  it('is a copy the form can’t change', () => {
    const values = settingsValues(batch)
    values.intent.shared_tags.manual = ['bench']
    const sent = change(values, batch)
    values.intent.shared_tags.manual.push('later')
    expect(sent).toMatchObject({ settings: { shared_tags: { value: ['bench'] } } })
  })
})

describe('the form', () => {
  it('discarded shows what each value was taken from', () => {
    const form = settingsForm(batch, 'Saved')
    const typed = { ...form, title: 'Mine', instructions: 'Mine', batchNote: 'Mine' }
    typed.stock = { ...form.stock, batch: 'L1' }
    expect(discardedForm(typed)).toEqual(form)
  })

  it('takes from a step only the fields it changed, so a note of spaces stays typed', () => {
    const form = { ...settingsForm(batch, ''), batchNote: '  ' }
    const before = settingsDraft(form)
    const values = { ...before.values, settings: { ...before.values.settings, title: 'Theirs' } }
    expect(changedFields(before, { ...before, values })).toEqual({
      title: 'Theirs',
      base: before.base,
      kept: {},
    })
  })
})
