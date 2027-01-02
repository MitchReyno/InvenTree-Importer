import {
  CHANGED_DRAFTS,
  emptySettingsIntent,
  settingsAfter,
  settingsEdit,
  type CaptureReferenceDraftDto,
} from '@invimport/contracts'
import { describe, expect, it } from 'vitest'
import {
  SETTINGS_UNITS,
  afterChange,
  afterInstructions,
  afterSave,
  mergeSaved,
  putBack,
  sameUnit,
  withLogo,
  withPermissionsEnded,
  type Held,
  type SettingsDraft,
  type Unit,
} from './settings-merge'

const COMPANY = '60000000-0000-4000-8000-000000000006'
const OTHER = '60000000-0000-4000-8000-000000000007'
const SHELF = '70000000-0000-4000-8000-000000000007'
const ORDER = '80000000-0000-4000-8000-000000000008'

type Company = Extract<CaptureReferenceDraftDto, { kind: 'company' }>

const company = (value: Partial<Company['value']> = {}, draft_id = COMPANY): Company => ({
  draft_id,
  kind: 'company',
  value: { name: 'Rockby', description: '', also_manufacturer: false, logo: null, ...value },
})

const shelf = (name: string): CaptureReferenceDraftDto => ({
  draft_id: SHELF,
  kind: 'location',
  value: { name, description: '', parent: null },
})

const names = (draft_id: string, absent = false) => ({
  absent,
  selection: { mode: 'draft' as const, draft_id },
})

const { supplier, order } = emptySettingsIntent()

const held = (
  settings: Partial<Held['settings']> = {},
  drafts: CaptureReferenceDraftDto[] = [],
  instructions = '',
): Held => ({
  settings: {
    title: 'Title',
    default_location: { mode: 'unset' },
    supplier,
    order_number: order.reference,
    purchase_date: order.purchase_date,
    shared_tags: [],
    auto_tags: false,
    purchase_order: null,
    batch_note: null,
    order_note: null,
    ...settings,
  },
  drafts,
  instructions,
})

const existing = {
  absent: false,
  selection: {
    mode: 'existing' as const,
    reference: {
      observation_id: OTHER,
      target_context_id: SHELF,
      model: 'company' as const,
      pk: '7',
    },
  },
}

const edited = (base: Held, values: Held): SettingsDraft => ({
  base,
  values,
  kept: {},
})

const ALL: Unit[] = [...SETTINGS_UNITS, 'instructions']

const merge = (draft: SettingsDraft, saved: Held, permitted: Unit[] = []) =>
  mergeSaved(draft, saved, { units: ALL, permitted: new Set(permitted) })

/** Every unit at one of three values. */
const at = (which: 0 | 1 | 2) =>
  held(
    {
      title: `Title ${which}`,
      default_location: { mode: 'draft', draft_id: SHELF },
      supplier: names(which === 0 ? OTHER : COMPANY),
      order_number: { mode: 'manual', value: `R-${which}` },
      purchase_date: { mode: 'manual', value: `2026-11-0${which + 1}` },
      shared_tags: [`tag-${which}`],
      auto_tags: which === 1,
      purchase_order: {
        draft_id: ORDER.replace(/.$/u, String(which)),
        enabled: true,
        receiving: which === 1 ? 'receive' : 'link',
        missing_sku: (['ask', 'link', 'placeholder'] as const)[which],
      },
      batch_note: `Note ${which}`,
      order_note: `Order ${which}`,
    },
    [
      shelf(`Shelf ${which}`),
      which === 0 ? company({}, OTHER) : company({ name: `Supplier ${which}` }),
    ],
    `Text ${which}`,
  )

/** `into` with one unit as `from` has it. */
const taking = (unit: Unit, into: Held, from: Held) =>
  putBack(edited(into, into), from, [unit]).values

describe('a setting saved by someone else', () => {
  it.each(ALL)('%s follows unless it was edited here, and no other setting moves', (unit) => {
    const base = at(0)
    const saved = taking(unit, base, at(1))
    const followed = merge(edited(base, base), saved)
    expect(followed.conflicts).toEqual([])
    expect(sameUnit(unit, followed.draft.values, saved)).toBe(true)
    for (const other of ALL.filter((name) => name !== unit)) {
      expect(sameUnit(other, followed.draft.values, base)).toBe(true)
    }
  })

  it.each(ALL)('%s edited here stays beside what others changed', (unit) => {
    const base = at(0)
    const values = taking(unit, base, at(1))
    const others = ALL.filter((name) => name !== unit)
    const saved = others.reduce((into, other) => taking(other, into, at(1)), base)
    const { draft, conflicts } = merge(edited(base, values), saved)
    expect(conflicts).toEqual([])
    for (const each of ALL) {
      expect([each, sameUnit(each, draft.values, each === unit ? values : saved)]).toEqual([
        each,
        true,
      ])
    }
    expect(sameUnit(unit, draft.base, base)).toBe(true)
  })

  // With only two values, both sides can't change one differently.
  const CLASHING = ALL.filter((unit) => !['auto_tags', 'receiving'].includes(unit))

  it.each(CLASHING)('%s edited on both sides is the operator’s to allow', (unit) => {
    const base = at(0)
    const values = taking(unit, base, at(1))
    const saved = taking(unit, base, at(2))
    const refused = merge(edited(base, values), saved)
    expect(refused.conflicts).toEqual([unit])
    expect(sameUnit(unit, refused.draft.values, values)).toBe(true)
    expect(sameUnit(unit, refused.draft.base, base)).toBe(true)

    const kept = merge(edited(base, values), saved, [unit])
    expect(sameUnit(unit, kept.draft.values, values)).toBe(true)
    expect(sameUnit(unit, kept.draft.base, saved)).toBe(true)
    expect(Object.keys(kept.draft.kept)).toEqual([unit])
  })

  it.each(ALL)('%s changed alike on both sides is no conflict', (unit) => {
    const saved = taking(unit, at(0), at(1))
    const { draft, conflicts } = merge(edited(at(0), saved), saved)
    expect(conflicts).toEqual([])
    expect(draft.base).toEqual(saved)
  })
})

describe('a kept edit', () => {
  const base = held({ title: 'Old' })

  const allow = () => merge(edited(base, held({ title: 'Mine' })), held({ title: 'Theirs' }), ALL)

  const typed = (title: string): SettingsDraft => {
    const { draft } = allow()
    return { ...draft, values: held({ title }) }
  }

  it('may replace the newer value while it stays as it was', () => {
    const { draft } = allow()
    expect(afterChange(draft)).toBe(draft)
  })

  it('put back shows the newer value', () => {
    const theirs = held({ title: 'Theirs' })
    expect(afterChange(typed('Old'))).toEqual(edited(theirs, theirs))
  })

  it('changed again is compared with what the operator first saw', () => {
    expect(afterChange(typed('Mine!'))).toEqual(edited(base, held({ title: 'Mine!' })))
  })

  it('has to be allowed again over a later value', () => {
    const { draft } = allow()
    const ended = withPermissionsEnded(draft)
    expect(ended).toEqual(edited(base, held({ title: 'Mine' })))
    expect(merge(draft, held({ title: 'Later' })).conflicts).toEqual(['title'])
  })

  it('needs no permission once it is what is saved, or is dropped', () => {
    const { draft } = allow()
    expect(afterChange(typed('Theirs'))).toEqual(
      edited(held({ title: 'Theirs' }), held({ title: 'Theirs' })),
    )
    expect(merge(draft, held({ title: 'Mine' })).draft.kept).toEqual({})
    expect(putBack(draft, held({ title: 'Theirs' }), ['title']).kept).toEqual({})
  })
})

describe('a permission for a supplier', () => {
  const base = held({}, [company({}, OTHER)])
  const mine = held({ supplier: names(OTHER) }, [company({ description: 'Mine' }, OTHER)])

  const describedTo = (description: string) =>
    held({ supplier: names(OTHER) }, [company({ description }, OTHER)])

  it('ends with the record as it was first seen, though no setting named it then', () => {
    const saved = held({}, [company({ description: 'Theirs' }, OTHER)])
    const kept = merge(edited(base, mine), saved, ALL).draft
    const changed = afterChange({ ...kept, values: describedTo('Mine, more') })
    expect(changed.base.drafts).toEqual(base.drafts)
    expect(merge(changed, saved).conflicts).toEqual(['supplier'])
  })

  it('ends for a record no longer chosen, so that choosing it again asks again', () => {
    const saved = held({}, [company({ name: 'Theirs' }, OTHER)])
    const kept = merge(edited(base, mine), saved, ALL).draft
    const unchosen = afterChange({ ...kept, values: held({}, [...mine.drafts]) })
    expect(unchosen.kept).toEqual({})
    const again = afterChange({ ...unchosen, values: mine })
    expect(merge(again, saved).conflicts).toEqual(['supplier'])
  })

  it('ends for one that replaced a new supplier, which is then as it was typed', () => {
    const named = (value: Partial<Company['value']>) =>
      held({ supplier: names(COMPANY) }, [company(value)])

    const typed = company({ also_manufacturer: true })
    const other = held({ supplier: names(OTHER) }, [typed, company({}, OTHER)])
    const saved = held({}, [company({ description: 'Theirs' })])
    const { draft } = merge(edited(named({}), other), saved, ALL)
    const again = afterChange({
      ...draft,
      values: held({ supplier: names(COMPANY) }, [...draft.values.drafts]),
    })
    expect(again.values.drafts).toContainEqual(typed)
    expect(again.base).toEqual(named({}))
  })

  it('ends when the supplier it allowed is edited elsewhere', () => {
    const saved = held({ supplier: existing }, [company({}, OTHER)])
    const chosen = held({ supplier: names(OTHER) }, [company({}, OTHER)])
    const kept = merge(edited(base, chosen), saved, ALL).draft
    const later = held({ supplier: existing }, [company({ description: 'Theirs' }, OTHER)])
    expect(merge(kept, later).conflicts).toEqual(['supplier'])
  })

  it('put back leaves the supplier it allowed as it is saved', () => {
    const saved = held({ supplier: existing }, [company({ description: 'Theirs' }, OTHER)])
    const kept = merge(edited(base, mine), saved, ALL).draft
    const after = afterChange({ ...kept, values: held({}, [...kept.values.drafts]) })
    expect(after.values).toEqual(saved)
  })

  describe('that ends while another client’s choice is saved', () => {
    const named = (description: string) =>
      held({ supplier: names(COMPANY) }, [company({ description })])

    const saved = held({ supplier: existing }, [company()])
    const kept = merge(edited(named(''), named('Mine')), saved, ALL).draft
    const again = afterChange({ ...kept, values: named('Mine, more') })

    it('has its next save refused, as that names the record alone', () => {
      const change = settingsEdit(again.base, again.values)!
      expect(change.settings).toEqual({})
      expect(settingsAfter(saved, change)).toEqual({ changed: [CHANGED_DRAFTS] })
    })

    it('is asked about again, with what was typed still there and the other choice saved', () => {
      const asked = merge(again, saved)
      expect(asked.conflicts).toEqual(['supplier'])
      expect(asked.draft.values).toEqual(named('Mine, more'))
      const allowed = merge(again, saved, ALL).draft
      const change = settingsEdit(allowed.base, allowed.values)!
      const { instructions: _none, ...mine } = named('Mine, more')
      expect(settingsAfter(saved, change)).toEqual(mine)
    })
  })

  it('covers the field of another client that it was given with', () => {
    const named = (value: Partial<Company['value']>) =>
      held({ supplier: names(COMPANY) }, [company(value)])

    const saved = named({ description: 'Theirs', also_manufacturer: true })
    const { draft } = merge(edited(named({}), named({ description: 'Mine' })), saved, ALL)
    const titled = held({ ...draft.values.settings, title: 'Mine' }, [...draft.values.drafts])
    const after = afterChange({ ...draft, values: titled })
    expect(after.kept).toEqual(draft.kept)
    expect(after.base).toEqual(saved)
  })
})

describe('a supplier and its new record', () => {
  const named = (value: Partial<Company['value']>, absent = false) =>
    held({ supplier: names(COMPANY, absent) }, [company(value)])

  const base = named({})

  it('merges each field while both sides give it the same name', () => {
    const mine = named({ description: 'Mine' })
    const { draft, conflicts } = merge(edited(base, mine), named({ also_manufacturer: true }))
    expect(conflicts).toEqual([])
    expect(draft.values.drafts).toEqual([company({ description: 'Mine', also_manufacturer: true })])
  })

  it('stays whole once another client gives it another name', () => {
    const mine = named({ description: 'Mine' })
    const theirs = named({ name: 'Element14', also_manufacturer: true })
    expect(merge(edited(base, mine), theirs).conflicts).toEqual(['supplier'])
    expect(merge(edited(base, mine), theirs, ALL).draft.values.drafts).toEqual(mine.drafts)
  })

  it('asks when one field changed on both sides, and keeps only that one', () => {
    const mine = named({ description: 'Mine' })
    const theirs = named({ description: 'Theirs', also_manufacturer: true })
    const { draft, conflicts } = merge(edited(base, mine), theirs, ALL)
    expect(conflicts).toEqual(['supplier'])
    expect(draft.values.drafts).toEqual([company({ description: 'Mine', also_manufacturer: true })])
    const back = { ...draft, values: named({ also_manufacturer: true }) }
    expect(afterChange(back).values).toEqual(theirs)
  })

  it('keeps an edit only made here when it has to be allowed a second time', () => {
    const mine = named({ description: 'Mine' }, true)
    const { draft } = merge(edited(base, mine), named({ description: 'Theirs' }), ALL)
    expect(withPermissionsEnded(draft)).toEqual(edited(base, mine))
    const again = merge(withPermissionsEnded(draft), named({ description: 'Later' }), ALL)
    expect(again.draft.values).toEqual(mine)
  })

  it('goes with No supplier as one choice', () => {
    const absent = named({}, true)
    expect(sameUnit('supplier', base, absent)).toBe(false)
    const theirs = held({ supplier: names(OTHER) }, [company({}, OTHER)])
    const { draft, conflicts } = merge(edited(base, absent), theirs, ALL)
    expect(conflicts).toEqual(['supplier'])
    expect(draft.values.settings.supplier).toEqual(names(COMPANY, true))
    expect(draft.values.drafts).toContainEqual(company())
  })

  describe('replaced by one that a Part names', () => {
    const replaced = (description: string, part: string, from = OTHER) =>
      held({ supplier: names(from) }, [
        company({ name: 'First', description }, OTHER),
        company({ description: part }),
      ])

    const first = replaced('', '')
    const mine = replaced('', '', COMPANY)

    it('asks once another client edited the first', () => {
      const theirs = replaced('Theirs', 'Part')
      expect(merge(edited(first, mine), theirs).conflicts).toEqual(['supplier'])
      const { draft } = merge(edited(first, mine), theirs, ALL)
      expect(sameUnit('supplier', draft.base, theirs)).toBe(true)
      expect(draft.values.drafts).toContainEqual(company({ description: 'Part' }))
      expect(merge(withPermissionsEnded(draft), theirs).conflicts).toEqual(['supplier'])
      const back = { ...draft, values: replaced('', 'Part') }
      expect(afterChange(back).values).toEqual(theirs)
    })

    it('goes back to the first as it was saved, not as it was edited before', () => {
      const typed = replaced('Typed', '', COMPANY)
      const { draft } = merge(edited(first, typed), replaced('Theirs', ''), ALL)
      expect(sameUnit('supplier', withPermissionsEnded(draft).base, first)).toBe(true)
    })

    it('goes back to the first as it was saved, though others no longer use it', () => {
      const typed = replaced('Typed', '', COMPANY)
      const { draft } = merge(edited(first, typed), held({ supplier }, [...first.drafts]), ALL)
      expect(sameUnit('supplier', withPermissionsEnded(draft).base, first)).toBe(true)
    })

    it('asks when another client chose a third', () => {
      const theirs = held({ supplier }, [...first.drafts])
      expect(merge(edited(first, mine), theirs).conflicts).toEqual(['supplier'])
    })

    it('has nothing to ask when another client replaced it with the same one', () => {
      const saved = replaced('Theirs', 'Part', COMPANY)
      const { draft, conflicts } = merge(edited(first, mine), saved)
      expect(conflicts).toEqual([])
      expect(draft.values.drafts).toHaveLength(2)
      expect(draft.values.drafts).toEqual(expect.arrayContaining([...saved.drafts]))
    })

    it('asks about the first when this form never had it, though both had chosen it', () => {
      const unseen = { ...first, drafts: first.drafts.filter((each) => each.draft_id !== OTHER) }
      expect(merge(edited(unseen, mine), first).conflicts).toEqual(['supplier'])
    })

    it('follows an edit to only the new one', () => {
      const { draft, conflicts } = merge(edited(first, mine), replaced('', 'Part'))
      expect(conflicts).toEqual([])
      expect(draft.values).toEqual(replaced('', 'Part', COMPANY))
    })
  })

  it('edited here and dropped elsewhere is a conflict, and comes back with the edit', () => {
    const mine = named({ description: 'Mine' })
    expect(merge(edited(base, mine), held()).conflicts).toEqual(['supplier'])
    const { draft } = merge(edited(base, mine), held(), ALL)
    expect(draft.values).toEqual(mine)
    expect(draft.base).toEqual(held())
  })
})

describe('a logo that joins its new supplier', () => {
  const [theirs, mine] = [ORDER, OTHER].map((id) => ({ evidence_id: id, version_id: SHELF }))

  const named = (value: Partial<Company['value']>, title = 'Title') =>
    held({ title, supplier: names(COMPANY) }, [company(value)])

  const base = named({})

  it('is an edit of that supplier, and of no other', () => {
    expect(withLogo(edited(base, base), COMPANY, mine)).toEqual(edited(base, named({ logo: mine })))
    expect(withLogo(edited(base, base), OTHER, mine)).toEqual(edited(base, base))
  })

  it('asks when another client saved one, and keeps only that field', () => {
    const joined = withLogo(edited(base, base), COMPANY, mine)
    const saved = named({ logo: theirs, description: 'Theirs' })
    expect(merge(joined, saved).conflicts).toEqual(['supplier'])
    const { draft } = merge(joined, saved, ALL)
    expect(draft.values).toEqual(named({ logo: mine, description: 'Theirs' }))
    expect(merge(joined, named({ description: 'Theirs' })).conflicts).toEqual([])
  })

  it('ends a permission for that supplier, so it is asked about again', () => {
    const saved = named({ description: 'Theirs', logo: theirs })
    const { draft } = merge(edited(base, named({ description: 'Mine' })), saved, ALL)
    const joined = withLogo(draft, COMPANY, mine)
    expect(joined.kept).toEqual({})
    expect(merge(joined, saved).conflicts).toEqual(['supplier'])
  })

  it('leaves another client’s logo as theirs once a kept supplier changes', () => {
    const saved = named({ description: 'Theirs', logo: theirs })
    const { draft } = merge(edited(base, named({ description: 'Mine' })), saved, ALL)
    const values = named({ description: 'Later', logo: theirs })
    const changed = afterChange({ ...draft, values })
    expect(changed.values).toBe(values)
    const removed = named({ description: 'Theirs' })
    expect(merge(changed, removed, ALL).draft.values).toEqual(named({ description: 'Later' }))
  })

  it('stays removed once the operator removes it', () => {
    const saved = named({ logo: mine }, 'Mine')
    const removed = edited(saved, named({}, 'Mine'))
    expect(merge(removed, saved, ALL).draft).toEqual(removed)
    const sent = { settings: {}, drafts: [{ ...company(), base: company({ logo: mine }).value }] }
    expect(afterSave(removed, sent, named({}, 'Mine')).values).toEqual(named({}, 'Mine'))
  })

  it('takes the saved form of the supplier’s own save, and stays an edit over it', () => {
    const sent = {
      settings: { supplier: { base: supplier, value: names(COMPANY) } },
      drafts: [{ ...company({ name: 'Rare ' }), base: null }],
    }
    const saved = named({ name: 'Rare' })
    expect(afterSave(edited(held(), named({ name: 'Rare ' })), sent, saved)).toEqual(
      edited(saved, saved),
    )
    const joined = edited(held(), named({ name: 'Rare ', logo: mine }))
    const after = afterSave(joined, sent, saved)
    expect(after.base).toEqual(saved)
    expect(after.values.drafts).toEqual([company({ name: 'Rare ', logo: mine })])
  })
})

it('a save of No supplier alone doesn’t take another client’s edit of that supplier as seen', () => {
  const as = (value: Partial<Company['value']>, absent = false) =>
    held({ supplier: names(COMPANY, absent) }, [company(value)])

  const change = {
    settings: { supplier: { base: names(COMPANY), value: names(COMPANY, true) } },
    drafts: [],
  }
  const saved = as({ description: 'Theirs' }, true)
  const after = afterSave(edited(as({}), as({ name: 'Later' })), change, saved)
  expect(after.values).toEqual(as({ name: 'Later' }))
  expect(after.base.drafts).toEqual([company()])
  expect(merge(after, saved).conflicts).toEqual(['supplier'])
})

it('a renamed supplier keeps No supplier as agreed once its permission ends', () => {
  const as = (name: string, absent: boolean) =>
    held({ supplier: names(COMPANY, absent) }, [company({ name })])

  const mine = edited(as('Rockby', true), as('Mine', false))
  const { draft } = merge(mine, as('Theirs', false), ALL)
  const turnedOn = afterChange({ ...draft, values: as('Mine', true) })
  const back = afterChange({ ...turnedOn, values: as('Rockby', true) })
  // Turned on after it was agreed to be off, so it is still to be saved.
  expect(merge(back, as('Theirs', false)).conflicts).toEqual(['supplier'])
  expect(back.base.settings.supplier.absent).toBe(false)
})

describe('a new supplier that both clients chose', () => {
  // The batch already has it, as one that a Part names.
  const before = held({}, [company()])
  const theirs = held({ supplier: names(COMPANY) }, [company({ name: 'Theirs' })])

  it('follows their change to it when it wasn’t edited here', () => {
    const mine = edited(before, held({ supplier: names(COMPANY) }, [company()]))
    expect(merge(mine, theirs, ALL)).toEqual({ draft: edited(theirs, theirs), conflicts: [] })
  })

  it('keeps an edit made only here, based on what is saved', () => {
    const values = held({ supplier: names(COMPANY) }, [company({ name: 'Mine' })])
    const saved = held({ supplier: names(COMPANY) }, [company()])
    const merged = merge(edited(before, values), saved)
    expect(merged).toEqual({ draft: edited(saved, values), conflicts: [] })
  })

  it('asks when both sides renamed it', () => {
    const values = held({ supplier: names(COMPANY) }, [company({ name: 'Mine' })])
    expect(merge(edited(before, values), theirs).conflicts).toEqual(['supplier'])
  })
})

it('a permission ends once a later value is saved, and the edit is from what was first seen', () => {
  const mine = edited(held(), held({ title: 'Mine' }))
  const { draft } = merge(mine, held({ title: 'Theirs' }), ALL)
  const { draft: after, conflicts } = merge(draft, held({ title: 'Later' }))
  expect(conflicts).toEqual(['title'])
  expect(after).toEqual(mine)
})

it('a permission for the settings stays while only the instructions are read', () => {
  const { draft } = merge(edited(held(), held({ title: 'Mine' })), held({ title: 'Theirs' }), ALL)
  const only = { units: ['instructions'] as const, permitted: new Set<Unit>() }
  const later = held({ title: 'Later' }, [], 'Newer')
  const { draft: next } = mergeSaved(draft, later, only)
  expect(next.kept).toEqual(draft.kept)
  expect(next.values.instructions).toBe('Newer')
})

describe('a purchase order first turned on by both clients', () => {
  const turnedOn = (missing_sku: 'ask' | 'link' | 'placeholder', id = '1') =>
    held({
      purchase_order: {
        draft_id: ORDER.replace(/.$/u, id),
        enabled: true,
        receiving: 'receive',
        missing_sku,
      },
    })

  it('asks about each choice that differs', () => {
    const { conflicts } = merge(edited(held(), turnedOn('link')), turnedOn('ask', '2'), ALL)
    expect(conflicts).toEqual(['order', 'missing_sku'])
  })

  it('still asks about one choice after the others agree', () => {
    const first = merge(edited(held(), turnedOn('link')), turnedOn('ask'))
    expect(first.conflicts).toEqual(['missing_sku'])
    expect(first.draft.base.settings.purchase_order).toBeNull()
    expect(merge(first.draft, turnedOn('ask')).conflicts).toEqual(['missing_sku'])
  })

  it('has to be allowed again once one of its choices changes', () => {
    const { draft } = merge(edited(held(), turnedOn('link')), turnedOn('ask', '2'), ALL)
    expect(draft.base).toEqual(turnedOn('ask', '2'))
    const changed = afterChange({ ...draft, values: turnedOn('placeholder') })
    expect(changed.base.settings.purchase_order).toBeNull()
  })
})

it('a new record no setting names is as saved, in what is shown and compared', () => {
  const part = company({ name: 'For a Part' }, OTHER)
  const { draft } = merge(edited(held(), held({ title: 'Mine' })), held({}, [part]))
  expect(draft.values.drafts).toEqual([part])
  expect(draft.base.drafts).toEqual([part])
})

describe('a confirmed save', () => {
  const sent = { settings: { title: { base: 'Title', value: 'Mine' } }, drafts: [] }

  it('bases what it sent on that, and leaves a later edit of it waiting', () => {
    const draft = edited(held(), held({ title: 'Mine!', batch_note: 'Note' }))
    const after = afterSave(draft, sent, held({ title: 'Mine' }))
    expect(after).toEqual(edited(held({ title: 'Mine' }), draft.values))
  })

  it('doesn’t allow an edit it didn’t send over what others saved', () => {
    const draft = edited(held(), held({ title: 'Mine', batch_note: 'Mine' }))
    const after = afterSave(draft, sent, held({ title: 'Mine', batch_note: 'Theirs' }))
    expect(after.base.settings.batch_note).toBeNull()
    expect(after.values.settings.batch_note).toBe('Mine')
  })

  it('takes the server’s form of what it sent, and ends its permission', () => {
    const { draft } = merge(edited(held(), held({ title: 'Mine' })), held({ title: 'Theirs' }), ALL)
    const after = afterSave(draft, sent, held({ title: 'Mine.' }))
    expect(after).toEqual(edited(held({ title: 'Mine.' }), held({ title: 'Mine.' })))
  })

  it('leaves a later edit based on the server’s form, with no permission to end', () => {
    const draft = edited(held(), held({ title: 'Mine!' }))
    const after = afterSave(draft, sent, held({ title: 'Mine.' }))
    expect(after).toEqual(edited(held({ title: 'Mine.' }), draft.values))
  })

  it('takes the server’s form of each of an order’s choices', () => {
    const order = (missing_sku: 'ask' | 'link' | 'placeholder') => ({
      draft_id: ORDER,
      enabled: true,
      receiving: 'receive' as const,
      missing_sku,
    })

    const values = held({ purchase_order: order('placeholder') })
    const change = {
      settings: { purchase_order: { base: null, value: order('link') } },
      drafts: [],
    }
    const saved = held({ purchase_order: order('ask') })
    expect(afterSave(edited(held(), values), change, saved)).toEqual(edited(saved, values))
  })

  it('bases a new record on what it sent of it', () => {
    const values = held({ supplier: names(COMPANY) }, [company({ description: 'Later' })])
    const saved = held({ supplier: names(COMPANY) }, [company()])
    const change = {
      settings: { supplier: { base: supplier, value: names(COMPANY) } },
      drafts: [{ ...company(), base: null }],
    }
    const after = afterSave(edited(held(), values), change, saved)
    expect(after).toEqual(edited(saved, values))
  })

  it('leaves a later edit of a new supplier based on the server’s form of it', () => {
    const named = (description: string) =>
      held({ supplier: names(COMPANY) }, [company({ description })])

    const draft = edited(named(''), named('Mine!'))
    const change = {
      settings: {},
      drafts: [{ ...company({ description: 'Mine' }), base: company().value }],
    }
    expect(afterSave(draft, change, named('Mine.'))).toEqual(edited(named('Mine.'), draft.values))
  })

  describe('that drops a new supplier, picked again since', () => {
    const typed = company({ also_manufacturer: true })
    const draft = edited(
      held({ supplier: names(COMPANY) }, [company()]),
      held({ supplier: names(COMPANY) }, [typed]),
    )
    const change = {
      settings: { supplier: { base: names(COMPANY), value: existing } },
      drafts: [{ ...company(), base: company({ description: 'Theirs' }).value, value: null }],
    }

    it('takes another client’s edit to it in, where a Part keeps it', () => {
      const saved = held({ supplier: existing }, [company({ description: 'Theirs' })])
      const after = afterSave(draft, change, saved)
      const both = company({ description: 'Theirs', also_manufacturer: true })
      expect(after.values.drafts).toEqual([both])
      expect(after.base).toEqual(saved)
    })

    it('leaves an edit to the same field of it for the operator to decide', () => {
      const mine = {
        ...draft,
        values: held(draft.values.settings, [company({ description: 'Mine' })]),
      }
      const saved = held({ supplier: existing }, [company({ description: 'Theirs' })])
      const after = afterSave(mine, change, saved)
      expect(after.values).toEqual(mine.values)
      expect(after.base.drafts).toEqual([company()])
      expect(merge(after, saved).conflicts).toEqual(['supplier'])
    })

    it('bases it on nothing once it has gone, so that it is sent whole', () => {
      const after = afterSave(draft, change, held({ supplier: existing }))
      expect(after).toEqual(edited(held({ supplier: existing }), draft.values))
    })
  })

  it('bases a supplier it retired, picked since, on nothing', () => {
    const before = held({}, [company()])
    const picked = held({ supplier: names(COMPANY), title: 'Mine' }, [company()])
    const change = { settings: { title: { base: 'Title', value: 'Mine' } }, drafts: [] }
    const after = afterSave(edited(before, picked), change, held({ title: 'Mine' }))
    expect(after).toEqual(edited(held({ title: 'Mine' }), picked))
  })

  it('leaves a supplier that another client dropped for the operator to decide', () => {
    const mine = held({ supplier: names(COMPANY), title: 'Mine' }, [
      company({ description: 'Mine' }),
    ])
    const before = held({ supplier: names(COMPANY) }, [company()])
    const change = { settings: { title: { base: 'Title', value: 'Mine' } }, drafts: [] }
    const after = afterSave(edited(before, mine), change, held({ title: 'Mine' }))
    expect(after.base.drafts).toEqual([company()])
  })

  it('bases the instructions on the text sent', () => {
    const draft = edited(held(), held({}, [], 'Mine, more'))
    expect(afterInstructions(draft, 'Mine').base.instructions).toBe('Mine')
    const kept = merge(edited(held(), held({}, [], 'Mine')), held({}, [], 'Theirs'), ALL).draft
    expect(afterInstructions(kept, 'Mine')).toEqual(edited(held({}, [], 'Mine'), kept.values))
  })
})

describe('settings put back as saved', () => {
  it('are only those named', () => {
    const base = at(0)
    const back = putBack(edited(base, at(1)), base, ['order_number'])
    expect(back.values.settings.order_number).toEqual(base.settings.order_number)
    expect(back.values.settings.purchase_date).toEqual(at(1).settings.purchase_date)
    expect(back.values.settings.purchase_order?.receiving).toBe('receive')
  })

  it('still ask about the order’s other choices when no order was saved before', () => {
    const order = (id: string, receiving: 'receive' | 'link') =>
      held({ purchase_order: { draft_id: id, enabled: true, receiving, missing_sku: 'ask' } })

    const [mine, saved] = [order(ORDER, 'link'), order(OTHER, 'receive')]
    const back = putBack(edited(held(), mine), saved, ['order'])
    expect(sameUnit('order', back.values, saved)).toBe(true)
    expect(merge(back, saved).conflicts).toEqual(['receiving'])
    expect(putBack(edited(held(), mine), saved, ['order', 'receiving']).base).toEqual(saved)
  })

  it('bring a supplier’s new record back, and leave another as entered', () => {
    const saved = held({ supplier: names(COMPANY) }, [company()])
    const renamed = { ...saved, drafts: [company({ name: '' }), shelf('Mine')] }
    expect(putBack(edited(saved, renamed), saved, ['supplier']).values.drafts).toEqual([
      company(),
      shelf('Mine'),
    ])
    const gone = { ...saved, drafts: [shelf('Mine')] }
    expect(putBack(edited(saved, gone), saved, ['supplier']).values.drafts).toEqual([
      shelf('Mine'),
      company(),
    ])
  })
})
