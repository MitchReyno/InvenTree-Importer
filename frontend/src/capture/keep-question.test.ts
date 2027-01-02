import { describe, expect, it } from 'vitest'
import {
  emptySettingsIntent,
  type CapturePurchaseOrderDto,
  type CaptureReferenceDraftDto,
  type CaptureSnapshotDto,
} from '@invimport/contracts'
import { EMPTY_CAPTURE } from '@invimport/contracts/testing'
import { keepQuestion } from './keep-question'
import { settingsForm, type SettingsForm } from './settings-model'

const FIRST = '00000000-0000-4000-8000-0000000000c1'
const SECOND = '00000000-0000-4000-8000-0000000000c2'
const SHELF = '00000000-0000-4000-8000-0000000000c3'
const MOUSER = '00000000-0000-4000-8000-0000000000d1'
const ROOM = '00000000-0000-4000-8000-0000000000d2'
const TARGET = '00000000-0000-4000-8000-0000000000e1'

const LEAD = 'Keep my edits would replace what was saved since:'

type Company = Extract<CaptureReferenceDraftDto, { kind: 'company' }>
type Location = Extract<CaptureReferenceDraftDto, { kind: 'location' }>

const company = (name: string, value: Partial<Company['value']> = {}, id = FIRST): Company => ({
  draft_id: id,
  kind: 'company',
  value: { name, description: '', also_manufacturer: false, logo: null, ...value },
})

const shelf = (name: string, value: Partial<Location['value']> = {}): Location => ({
  draft_id: SHELF,
  kind: 'location',
  value: { name, description: '', parent: null, ...value },
})

const logo = (last: string) => ({
  evidence_id: `00000000-0000-4000-8000-00000000f00${last}`,
  version_id: `00000000-0000-4000-8000-00000000f10${last}`,
})

const room = {
  observation_id: ROOM,
  target_context_id: TARGET,
  model: 'location' as const,
  pk: '2',
}

const mouser = {
  mode: 'existing' as const,
  reference: {
    observation_id: MOUSER,
    target_context_id: TARGET,
    model: 'company' as const,
    pk: '1',
  },
}

const order = (value: Partial<CapturePurchaseOrderDto> = {}): CapturePurchaseOrderDto => ({
  draft_id: FIRST,
  enabled: true,
  receiving: 'receive',
  missing_sku: 'link',
  ...value,
})

const newOne = (id = FIRST) => ({ mode: 'draft' as const, draft_id: id })

type Saved = {
  supplier?: ReturnType<typeof emptySettingsIntent>['supplier']['selection']
  absent?: boolean
  location?: CaptureSnapshotDto['defaults']['location']
  newLocation?: boolean
  purchaseOrder?: CapturePurchaseOrderDto
  drafts?: CaptureReferenceDraftDto[]
}

/** A batch with these settings saved. */
function saved({
  supplier = { mode: 'unset' },
  absent = false,
  location = { mode: 'unset' },
  newLocation = false,
  purchaseOrder,
  drafts = [],
}: Saved = {}): CaptureSnapshotDto {
  const written = { version: '1', actor_id: TARGET, created_at: '2026-12-11T00:00:00.000Z' }
  const value = {
    ...emptySettingsIntent(),
    supplier: { absent, selection: supplier },
    ...(purchaseOrder && { purchase_order: purchaseOrder }),
  }
  return {
    ...EMPTY_CAPTURE,
    title: 'Drawer',
    defaults: { location },
    settings_intent: { ...written, value, default_location_draft: newLocation ? SHELF : null },
    reference_drafts: drafts.map((draft) => ({ ...written, ...draft })),
    observations: [
      { id: MOUSER, label: 'Mouser Electronics' },
      { id: ROOM, label: 'Workshop' },
    ],
  } as unknown as CaptureSnapshotDto
}

/** A form opened on `base` that now shows what `shown` has. */
const edited = (base: CaptureSnapshotDto, shown: CaptureSnapshotDto): SettingsForm => ({
  ...settingsForm(shown, ''),
  base: settingsForm(base, '').base,
})

const bought = (...drafts: CaptureReferenceDraftDto[]) => saved({ supplier: newOne(), drafts })

const asked = (batch: CaptureSnapshotDto, form: SettingsForm) =>
  keepQuestion(batch, form, { unread: false })

describe('what Keep my edits would replace', () => {
  it('names every detail of a new supplier that differs, a logo included', () => {
    const form = edited(bought(company('Acme')), bought(company('Acme', { description: 'Mine' })))
    const theirs = company('Acme Ltd', { also_manufacturer: true, logo: logo('1') })
    expect(asked(bought(theirs), form)).toEqual({
      lead: LEAD,
      replaced: [
        'Supplier: new supplier “Acme Ltd” becomes new supplier “Acme”',
        'Supplier description: none becomes “Mine”',
        'Also set as manufacturer: on becomes off',
        'Supplier logo: theirs becomes none',
      ],
    })
  })

  it('tells two logos apart', () => {
    const form = edited(bought(company('Acme')), bought(company('Acme', { logo: logo('1') })))
    expect(asked(bought(company('Acme', { logo: logo('2') })), form)?.replaced).toEqual([
      'Supplier logo: theirs becomes yours',
    ])
  })

  it('names another supplier, with the details that go with a new one', () => {
    const mine = edited(saved(), saved({ supplier: mouser }))
    const theirs = bought(company('Bolt', { description: 'Fasteners', logo: logo('1') }))
    expect(asked(theirs, mine)?.replaced).toEqual([
      'Supplier: new supplier “Bolt” becomes Mouser Electronics',
      'Supplier description: “Fasteners” becomes none',
      'Supplier logo: theirs becomes none',
    ])
    expect(asked(saved({ supplier: mouser }), edited(saved(), theirs))?.replaced).toEqual([
      'Supplier: Mouser Electronics becomes new supplier “Bolt”',
    ])
  })

  it('says when both are new and have one name', () => {
    const other = saved({ supplier: newOne(SECOND), drafts: [company('Acme', {}, SECOND)] })
    expect(asked(other, edited(saved(), bought(company('Acme'))))?.replaced).toEqual([
      'Supplier: new supplier “Acme” becomes another new supplier “Acme”',
    ])
  })

  it('names No supplier, and the supplier under it', () => {
    const form = edited(saved(), bought(company('Acme')))
    expect(asked(saved({ absent: true }), form)?.replaced).toEqual([
      'Supplier: No supplier becomes new supplier “Acme”',
    ])
    expect(asked(saved({ absent: true, supplier: mouser }), form)?.replaced).toEqual([
      'Supplier: No supplier, in place of Mouser Electronics becomes new supplier “Acme”',
    ])
  })

  it('names what was saved for the supplier here when they chose another', () => {
    const base = bought(company('Acme'))
    const form = edited(base, bought(company('Acme', { description: 'Mine' })))
    const theirs = saved({
      supplier: newOne(SECOND),
      drafts: [
        company('Acme Ltd', { description: 'Theirs' }),
        company('Bolt', { logo: logo('1') }, SECOND),
      ],
    })
    expect(asked(theirs, form)?.replaced).toEqual([
      'Supplier: new supplier “Bolt” becomes new supplier “Acme”',
      'Supplier description: none becomes “Mine”',
      'Supplier logo: theirs becomes none',
      'Supplier name of “Acme Ltd”: “Acme Ltd” becomes “Acme”',
      'Supplier description of “Acme Ltd”: “Theirs” becomes “Mine”',
    ])
  })

  it('names a default location and each detail of a new one', () => {
    const inShelf = (value: Location) => saved({ newLocation: true, drafts: [value] })

    const form = edited(inShelf(shelf('Shelf')), inShelf(shelf('Shelf', { description: 'Mine' })))
    expect(asked(inShelf(shelf('Shelf', { parent: room })), form)?.replaced).toEqual([
      'Location description: none becomes “Mine”',
      'Parent location: Workshop becomes none',
    ])
    const set = saved({ location: { mode: 'set', value: room } })
    expect(asked(set, form)?.replaced).toEqual([
      'Default location: Workshop becomes new location “Shelf”',
    ])
    expect(asked(saved({ location: { mode: 'clear' } }), edited(saved(), set))?.replaced).toEqual([
      'Default location: explicitly no location becomes Workshop',
    ])
  })

  it('names both settings when both were changed on both sides', () => {
    const mine = { ...saved({ supplier: mouser, location: { mode: 'set', value: room } }) }
    const theirs = saved({ absent: true, location: { mode: 'unknown' } })
    expect(asked(theirs, edited(saved(), mine))?.replaced).toEqual([
      'Supplier: No supplier becomes Mouser Electronics',
      'Default location: unknown becomes Workshop',
    ])
  })

  it('names each of the purchase order’s choices that differs, as its field does', () => {
    const on = saved({ purchaseOrder: order() })
    const mine = edited(on, saved({ purchaseOrder: order({ receiving: 'link' }) }))
    expect(asked(saved({ purchaseOrder: order({ missing_sku: 'ask' }) }), mine)).toEqual({
      lead: LEAD,
      replaced: [
        'Receiving: “Receive the lots on it” becomes “Only link their stock”',
        'Lots without a supplier part number: “Ask for the number” becomes “Link without a line”',
      ],
    })
    const off = saved({ purchaseOrder: order({ enabled: false }) })
    expect(asked(off, mine)?.replaced).toEqual([
      'Purchase order: off becomes on',
      'Receiving: “Receive the lots on it” becomes “Only link their stock”',
    ])
  })

  it('names the order itself when both clients first turned one on', () => {
    const mine = edited(saved(), saved({ purchaseOrder: order() }))
    const theirs = order({ draft_id: SECOND, missing_sku: 'placeholder' })
    expect(asked(saved({ purchaseOrder: theirs }), mine)?.replaced).toEqual([
      'Purchase order: theirs becomes yours',
      'Lots without a supplier part number: “Use a placeholder” becomes “Link without a line”',
    ])
  })

  it('names a purchase order beside the other settings', () => {
    const mine = edited(saved(), saved({ supplier: mouser, purchaseOrder: order() }))
    const theirs = saved({ absent: true, purchaseOrder: order({ enabled: false }) })
    expect(asked(theirs, mine)?.replaced).toEqual([
      'Supplier: No supplier becomes Mouser Electronics',
      'Purchase order: off becomes on',
    ])
  })

  it('isn’t asked when only one side changed it, or both did alike', () => {
    const form = edited(bought(company('Acme')), bought(company('Acme Ltd')))
    expect(asked(bought(company('Acme')), form)).toBeNull()
    expect(asked(bought(company('Acme Ltd')), form)).toBeNull()
    const untouched = edited(bought(company('Acme')), bought(company('Acme')))
    expect(asked(bought(company('Bolt')), untouched)).toBeNull()
  })

  it('says that it can’t tell until the newer batch was read, for what was changed here', () => {
    const unread = { unread: true }
    const both = saved({ supplier: mouser, location: { mode: 'set', value: room } })

    const lead = (names: string) => ({
      lead: `Keep my edits may replace a newer ${names}. What was saved since isn’t known yet.`,
      replaced: [],
    })

    expect(keepQuestion(saved(), edited(saved(), both), unread)).toEqual(
      lead('supplier or default location'),
    )
    expect(keepQuestion(saved(), edited(saved(), saved({ supplier: mouser })), unread)).toEqual(
      lead('supplier'),
    )
    const all = { ...both, settings_intent: { ...both.settings_intent! } }
    all.settings_intent.value = { ...all.settings_intent.value, purchase_order: order() }
    expect(keepQuestion(saved(), edited(saved(), all), unread)).toEqual(
      lead('supplier, default location, or purchase order'),
    )
    expect(keepQuestion(saved(), edited(saved(), saved()), unread)).toBeNull()
  })

  it('names what is already known to be replaced, though something newer may be unread', () => {
    const form = edited(bought(company('Acme')), bought(company('Acme', { description: 'Mine' })))
    const theirs = bought(company('Acme', { description: 'Theirs' }))
    expect(keepQuestion(theirs, form, { unread: true })).toEqual(asked(theirs, form))
    expect(asked(theirs, form)?.replaced).toEqual(['Supplier description: “Theirs” becomes “Mine”'])
  })
})
