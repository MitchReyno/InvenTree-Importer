import { EMPTY_CAPTURE } from '@invimport/contracts/testing'
import {
  CaptureBatchSettingsChange,
  CaptureCompanyDraft,
  CaptureLocationDraft,
  emptySettingsIntent,
  type CaptureSnapshotDto,
} from '@invimport/contracts'
import { IntakeRequestError } from '@invimport/contracts/client'
import { describe, expect, it } from 'vitest'
import { classifyFailure, failureMessage } from '#/operator/command-failure'
import {
  changedOver,
  changesOrder,
  orderProblems,
  settingsChange,
  settingsValues,
  supplierUnset,
  unsavableSettings,
  withOrder,
  withSavedOrder,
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

describe('batch settings that cannot be saved', () => {
  it('say why when the contract refuses a value no field explains', () => {
    const values = { ...settingsValues(batch), batchNote: 'x'.repeat(9000) }
    expect(settingsChange(values, batch)).toBeNull()
    expect(unsavableSettings(values, batch)).toMatch(/can’t be saved as entered/)
    expect(unsavableSettings(settingsValues(batch), batch)).toBeNull()
  })

  it('leave a stock defaults problem to the stock defaults', () => {
    const values = settingsValues(batch)
    values.stock.tags = 'NSN 12'
    expect(settingsChange(values, batch)).toBeNull()
    expect(unsavableSettings(values, batch)).toBeNull()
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
    expect(settingsChange(long, saved(true))).toBeNull()
    expect(unsavableSettings(long, saved(true))).toBeNull()
    expect(orderProblems(numbered(' '), saved(true)).number).toMatch(/^Enter the order number/)
    expect(orderProblems(numbered(`${'A'.repeat(64)}  `), saved(true))).toEqual({})
    // While off, its fields don’t show.
    const off = numbered('A'.repeat(65), saved(false))
    expect(unsavableSettings(off, saved(false))).toMatch(/can’t be saved as entered/)
  })

  it('keeps a number the batch already had, however long', () => {
    const had = saved(true, 'A'.repeat(65))
    expect(orderProblems(settingsValues(had), had)).toEqual({})
    expect(settingsChange(settingsValues(had), had)).not.toBeNull()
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
    expect(settingsChange(off, had)).not.toBeNull()
  })

  it('puts back only the settings named, of those the order was made with', () => {
    const had = saved(true, 'R-771')
    const now = numbered('R-9', had)
    now.intent.order.purchase_date = { mode: 'none' }
    now.intent.purchase_order!.receiving = 'receive'
    expect(changesOrder(now, had)).toBe(true)
    const only = { supplier: false, order_number: true, purchase_date: false }
    const back = withSavedOrder(now, had, only).intent
    expect(back.order.reference).toEqual({ mode: 'manual', value: 'R-771' })
    expect(back.order.purchase_date).toEqual({ mode: 'none' })
    expect(back.purchase_order!.receiving).toBe('receive')
    expect(changesOrder(settingsValues(had), had)).toBe(false)
  })

  it('puts a new supplier back as saved, and leaves another new record as entered', () => {
    const supplier = { absent: false, selection: { mode: 'draft' as const, draft_id } }
    const company = {
      draft_id,
      kind: 'company' as const,
      value: { name: 'Rockby', description: '', also_manufacturer: false, logo: null },
    }
    const shelf = { draft_id: 'shelf', kind: 'location' } as unknown as typeof company
    const had = {
      ...batch,
      settings_intent: {
        value: { ...emptySettingsIntent(), supplier },
        default_location_draft: null,
      },
      reference_drafts: [company],
    } as unknown as CaptureSnapshotDto
    const renamed = { ...company, value: { ...company.value, name: '' } }
    const now = { ...settingsValues(had), drafts: [renamed, shelf] }
    expect(changesOrder(now, had)).toBe(true)
    const all = { supplier: true, order_number: true, purchase_date: true }
    const back = { ...now, ...withSavedOrder(now, had, all) }
    expect(back.drafts).toEqual([company, shelf])
    const gone = { ...now, drafts: [shelf] }
    expect(withSavedOrder(gone, had, all).drafts).toEqual([shelf, company])
    expect(changesOrder(back, had)).toBe(false)
    expect(withSavedOrder(now, had, { ...all, supplier: false }).drafts).toEqual(now.drafts)
  })

  it('needs a supplier the batch names', () => {
    const intent = emptySettingsIntent()
    expect(supplierUnset(intent)).toBe(true)
    const chosen = { absent: false, selection: { mode: 'draft' as const, draft_id } }
    expect(supplierUnset({ ...intent, supplier: chosen })).toBe(false)
    expect(supplierUnset({ ...intent, supplier: { ...chosen, absent: true } })).toBe(true)
  })
})

describe('the operator’s settings over a newer batch', () => {
  const company = (name: string, draft_id = '60000000-0000-4000-8000-000000000006') => ({
    draft_id,
    kind: 'company' as const,
    value: { name, description: '', also_manufacturer: false, logo: null },
  })

  const shelf = (name: string) => ({
    draft_id: '70000000-0000-4000-8000-000000000007',
    kind: 'location' as const,
    value: { name, description: '', parent: null },
  })

  /** A batch with every setting saved under one label. */
  const labelled = (label: string, day: string, on: boolean) =>
    ({
      ...batch,
      title: label,
      settings_intent: {
        value: {
          supplier: {
            absent: false,
            selection: { mode: 'draft', draft_id: company('').draft_id },
          },
          order: {
            reference: { mode: 'manual', value: label },
            purchase_date: { mode: 'manual', value: day },
          },
          shared_tags: { manual: [label], auto: label === 'Mine' },
          purchase_order: {
            draft_id: `80000000-0000-4000-8000-00000000000${on ? 1 : 2}`,
            enabled: on,
            receiving: on ? 'receive' : 'link',
            missing_sku: on ? 'link' : 'ask',
          },
        },
        default_location_draft: shelf('').draft_id,
      },
      reference_drafts: [company(label), shelf(label)],
      setting_notes: [
        { scope: 'batch', text: `${label} batch` },
        { scope: 'order', text: `${label} order` },
      ],
    }) as unknown as CaptureSnapshotDto

  const before = labelled('Before', '2026-11-01', true)
  const newer = labelled('Newer', '2026-11-02', false)
  const mine = settingsValues(labelled('Mine', '2026-11-03', false))
  const sent = settingsChange(settingsValues(before), before)

  it('takes every setting from the newer batch when none was changed', () => {
    const kept = changedOver(settingsValues(before), sent, newer)
    expect({ ...kept, drafts: new Set(kept.drafts) }).toEqual({
      ...settingsValues(newer),
      drafts: new Set(settingsValues(newer).drafts),
    })
  })

  const reads: [string, (from: typeof mine) => unknown, (into: typeof mine) => void][] = [
    ['title', (v) => v.title, (v) => (v.title = mine.title)],
    ['batch note', (v) => v.batchNote, (v) => (v.batchNote = mine.batchNote)],
    ['order note', (v) => v.orderNote, (v) => (v.orderNote = mine.orderNote)],
    [
      'new location',
      (v) => v.drafts.find((d) => d.kind === 'location'),
      (v) => (v.drafts = [v.drafts[0], mine.drafts[1]]),
    ],
    [
      'new supplier',
      (v) => v.drafts.find((d) => d.kind === 'company'),
      (v) => (v.drafts = [mine.drafts[0], v.drafts[1]]),
    ],
    [
      'order number',
      (v) => v.intent.order.reference,
      (v) => (v.intent.order.reference = mine.intent.order.reference),
    ],
    [
      'order date',
      (v) => v.intent.order.purchase_date,
      (v) => (v.intent.order.purchase_date = mine.intent.order.purchase_date),
    ],
    [
      'tags',
      (v) => v.intent.shared_tags.manual,
      (v) => (v.intent.shared_tags.manual = mine.intent.shared_tags.manual),
    ],
    [
      'suggested tags',
      (v) => v.intent.shared_tags.auto,
      (v) => (v.intent.shared_tags.auto = mine.intent.shared_tags.auto),
    ],
  ]

  it.each(reads)('keeps the operator’s %s and nothing else', (name, of, change) => {
    const values = structuredClone(settingsValues(before))
    change(values)
    const kept = changedOver(values, sent, newer)
    for (const [other, read] of reads) {
      expect(read(kept)).toEqual(read(other === name ? mine : settingsValues(newer)))
    }
    expect(kept.intent.purchase_order).toEqual(settingsValues(newer).intent.purchase_order)
    expect(of(kept)).toEqual(of(mine))
  })

  it('keeps an order turned on or off, and each of its choices, apart', () => {
    const values = structuredClone(settingsValues(before))
    values.intent.purchase_order!.missing_sku = 'ask'
    const on = labelled('Newer', '2026-11-02', true)
    on.settings_intent!.value.purchase_order!.receiving = 'link'
    expect(changedOver(values, sent, on).intent.purchase_order).toEqual({
      ...before.settings_intent!.value.purchase_order,
      receiving: 'link',
      missing_sku: 'ask',
    })
  })

  it('keeps all of them when the last save isn’t known', () => {
    expect(changedOver(mine, null, newer)).toBe(mine)
  })
})

describe('two clients’ settings, for every pair of settings', () => {
  const ids = {
    company: '60000000-0000-4000-8000-000000000006',
    location: '70000000-0000-4000-8000-000000000007',
  }
  type Fields = Record<string, unknown>

  /** Every value a save can hold, by where it is, with the ones the operator and another set. */
  const FIELDS: Record<string, [before: unknown, mine: unknown, theirs: unknown]> = {
    title: ['Before', 'Mine', 'Theirs'],
    default_location: [
      { mode: 'draft', draft_id: ids.location },
      { mode: 'clear' },
      { mode: 'unknown' },
    ],
    'intent.supplier.absent': [false, true, true],
    'intent.supplier.selection': [
      { mode: 'draft', draft_id: ids.company },
      { mode: 'unset' },
      { mode: 'unset' },
    ],
    'intent.order.reference': [
      { mode: 'auto' },
      { mode: 'manual', value: 'M-1' },
      { mode: 'manual', value: 'T-1' },
    ],
    'intent.order.purchase_date': [
      { mode: 'auto' },
      { mode: 'manual', value: '2026-11-02' },
      { mode: 'manual', value: '2026-11-03' },
    ],
    'intent.shared_tags.manual': [['before'], ['mine'], ['theirs']],
    'intent.shared_tags.auto': [false, true, true],
    'intent.purchase_order.draft_id': [
      '80000000-0000-4000-8000-000000000001',
      '80000000-0000-4000-8000-000000000002',
      '80000000-0000-4000-8000-000000000003',
    ],
    'intent.purchase_order.enabled': [true, false, false],
    'intent.purchase_order.receiving': ['receive', 'link', 'link'],
    'intent.purchase_order.missing_sku': ['link', 'ask', 'ask'],
    'notes.batch': ['Before', 'Mine', 'Theirs'],
    'notes.order': ['Before', 'Mine', 'Theirs'],
    'location.name': ['Before', 'Mine', 'Theirs'],
    'location.description': ['Before', 'Mine', 'Theirs'],
    'location.parent': [null, place('1'), place('2')],
    'company.name': ['Before', 'Mine', 'Theirs'],
    'company.description': ['Before', 'Mine', 'Theirs'],
    'company.also_manufacturer': [false, true, true],
    'company.logo': [null, logo('1'), logo('2')],
  }

  function place(pk: string) {
    return {
      observation_id: `90000000-0000-4000-8000-00000000000${pk}`,
      target_context_id: batch.target_context_id,
      model: 'location',
      pk,
    }
  }

  function logo(n: string) {
    return {
      evidence_id: `a0000000-0000-4000-8000-00000000000${n}`,
      version_id: `b0000000-0000-4000-8000-00000000000${n}`,
    }
  }

  const at = (column: 0 | 1 | 2, ...paths: string[]): Fields =>
    Object.fromEntries(
      Object.entries(FIELDS).map(([path, values]) => [
        path,
        values[paths.includes(path) ? column : 0],
      ]),
    )

  /** The fields under a path, as the object they make. */
  function under(fields: Fields, prefix: string) {
    const made: Fields = {}
    for (const [path, value] of Object.entries(fields)) {
      if (path.startsWith(prefix)) {
        const keys = path.slice(prefix.length).split('.')
        const last = keys.pop()!
        const into = keys.reduce((at, key) => (at[key] ??= {}) as Fields, made)
        into[last] = value
      }
    }
    return made
  }

  function saved(fields: Fields) {
    const location = fields.default_location as { mode: string; draft_id?: string }
    return {
      ...batch,
      title: fields.title,
      defaults: { location: location.mode === 'draft' ? { mode: 'inherit' } : location },
      settings_intent: {
        value: under(fields, 'intent.'),
        default_location_draft: location.draft_id ?? null,
      },
      setting_notes: (['batch', 'order'] as const).map((scope) => ({
        scope,
        text: fields[`notes.${scope}`],
      })),
      reference_drafts: (['company', 'location'] as const).map((kind) => ({
        draft_id: ids[kind],
        kind,
        value: under(fields, `${kind}.`),
      })),
    } as unknown as CaptureSnapshotDto
  }

  const payload = (fields: Fields) => settingsChange(settingsValues(saved(fields)), saved(fields))

  // Half of each would be a choice or a record neither client made, so the operator's stay whole.
  const RECORDS = [
    ['company', ['intent.supplier.absent', 'intent.supplier.selection']],
    ['location', ['default_location']],
  ] as const

  function wholeOf(mine: string, theirs: string): string[] {
    const order = ['intent.purchase_order.draft_id', 'intent.purchase_order.enabled']
    if (order.includes(mine) && order.includes(theirs)) {
      return order
    }
    for (const [kind, choice] of RECORDS) {
      const record = Object.keys(FIELDS).filter((path) => path.startsWith(`${kind}.`))

      const chose = (path: string) => (choice as readonly string[]).includes(path)

      const both = [mine, theirs].every((path) => chose(path) || record.includes(path))
      if (!both) {
        continue
      }
      if (chose(theirs)) {
        // No supplier leaves the record chosen, so what was entered of it still applies.
        return chose(mine) || theirs !== 'intent.supplier.absent' ? [...choice, ...record] : []
      }
      if ([mine, theirs].includes(`${kind}.name`)) {
        return record
      }
    }
    return []
  }

  const paths = Object.keys(FIELDS)

  it('covers every value of the save', () => {
    const leaves = (schema: { properties?: object }, prefix = ''): string[] =>
      Object.entries(schema.properties ?? {}).flatMap(([key, value]) =>
        value.properties ? leaves(value, `${prefix}${key}.`) : [`${prefix}${key}`],
      )

    // Stock defaults follow one by one, each with the value it was edited from.
    const apart = ['kind', 'drafts', 'stock_defaults']
    expect(
      [
        ...leaves(CaptureBatchSettingsChange).filter((path) => !apart.includes(path.split('.')[0])),
        ...leaves(CaptureLocationDraft, 'location.'),
        ...leaves(CaptureCompanyDraft, 'company.'),
      ].sort(),
    ).toEqual([...paths].sort())
  })

  it.each(paths)('keeps the operator’s %s beside any other the newer batch changed', (mine) => {
    const before = saved(at(0))
    const values = settingsValues(saved(at(1, mine)))
    const sent = settingsChange(settingsValues(before), before)
    for (const theirs of paths) {
      const newer = saved(at(2, theirs))
      const kept = settingsChange(changedOver(values, sent, newer), newer)
      const whole = wholeOf(mine, theirs)
      const expected = { ...at(2, theirs) }
      for (const path of [mine, ...whole]) {
        expected[path] = at(1, mine)[path]
      }
      // Null would be a save the contract refuses.
      expect(kept, theirs).not.toBeNull()
      expect(kept, theirs).toEqual(payload(expected))
    }
  })
})
