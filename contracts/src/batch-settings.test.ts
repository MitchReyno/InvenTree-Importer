import { assert, describe, test } from 'vitest'
import {
  CHANGED_DRAFTS,
  draftsInUse,
  savedBatchSettings,
  settingsAfter,
  settingsEdit,
  settingsIntent,
  type BatchSetting,
  type BatchSettings,
  type BatchSettingsState,
} from './batch-settings.ts'
import { emptySettingsIntent, type CaptureReferenceDraftDto } from './capture-intent.ts'
import { captureSnapshot, TEST_IDS, testId } from './testing/index.ts'

const COMPANY = testId('d', 1)
const OTHER = testId('d', 2)
const SHELF = testId('d', 3)

const company = (name: string, draft_id = COMPANY): CaptureReferenceDraftDto => ({
  draft_id,
  kind: 'company',
  value: { name, description: '', also_manufacturer: false, logo: null },
})
const shelf: CaptureReferenceDraftDto = {
  draft_id: SHELF,
  kind: 'location',
  value: { name: 'Shelf', description: '', parent: null },
}
const supplied = (draft_id: string): BatchSettings['supplier'] => ({
  absent: false,
  selection: { mode: 'draft', draft_id },
})

const empty = savedBatchSettings(captureSnapshot({ title: 'Reels' }))
const state = (
  settings: Partial<BatchSettings> = {},
  drafts: CaptureReferenceDraftDto[] = [],
): BatchSettingsState => ({ settings: { ...empty.settings, ...settings }, drafts })

/** A change of each setting, none of them needing a new record. */
const CHANGES: BatchSettings = {
  title: 'Trays',
  default_location: { mode: 'clear' },
  supplier: { absent: true, selection: { mode: 'unset' } },
  order_number: { mode: 'manual', value: 'PO-1 ' },
  purchase_date: { mode: 'none' },
  shared_tags: ['reel'],
  auto_tags: true,
  purchase_order: {
    enabled: true,
    draft_id: testId('e', 1),
    receiving: 'receive',
    missing_sku: 'ask',
  },
  batch_note: 'Check',
  order_note: 'Late',
}
const NAMES = Object.keys(CHANGES) as BatchSetting[]
const changing = (name: BatchSetting) => state({ [name]: CHANGES[name] })

describe('what is saved', () => {
  test('is read from wherever the batch keeps it, and gives the same intent back', () => {
    const meta = { version: '2', actor_id: TEST_IDS.actor, created_at: '2026-11-02T00:00:00.000Z' }
    const intent = {
      ...emptySettingsIntent(),
      supplier: supplied(COMPANY),
      shared_tags: { manual: ['reel'], auto: true },
      purchase_order: CHANGES.purchase_order!,
    }
    const read = savedBatchSettings(
      captureSnapshot({
        title: 'Reels',
        settings_intent: { ...meta, value: intent, default_location_draft: SHELF },
        setting_notes: [{ ...meta, scope: 'order', text: 'Late' }],
        reference_drafts: [
          { ...company('Acme'), ...meta },
          { ...shelf, ...meta },
        ] as never,
      }),
    )
    assert.deepEqual(
      read,
      state(
        {
          supplier: supplied(COMPANY),
          default_location: { mode: 'draft', draft_id: SHELF },
          shared_tags: ['reel'],
          auto_tags: true,
          purchase_order: CHANGES.purchase_order,
          order_note: 'Late',
        },
        [company('Acme'), shelf],
      ),
    )
    assert.deepEqual(settingsIntent(read.settings), intent)
    assert.deepEqual(draftsInUse(read.settings), new Set([SHELF, COMPANY]))
  })

  test('has no purchase order in its intent until there is one', () => {
    assert.deepEqual(settingsIntent(empty.settings), emptySettingsIntent())
  })
})

describe('a change', () => {
  test('of nothing is no edit', () => {
    assert.isNull(settingsEdit(empty, state()))
  })

  test.each(NAMES)('of %s names it alone, with what it replaces', (name) => {
    assert.deepEqual(settingsEdit(empty, changing(name)), {
      kind: 'batch_settings',
      settings: { [name]: { base: empty.settings[name], value: CHANGES[name] } },
      drafts: [],
    })
  })

  test.each(NAMES)('of %s keeps every other setting as another client saved it', (name) => {
    const edit = settingsEdit(empty, changing(name))!
    for (const other of NAMES.filter((each) => each !== name)) {
      assert.deepEqual(
        settingsAfter(changing(other), edit),
        state({ [name]: CHANGES[name], [other]: CHANGES[other] }),
        other,
      )
    }
  })

  test.each(NAMES)('of %s is refused over another value, and accepted once saved', (name) => {
    const edit = settingsEdit(changing(name), state())!
    assert.deepEqual(settingsAfter(changing(name), edit), state())
    assert.deepEqual(settingsAfter(state(), edit), state())

    const back = settingsEdit(empty, changing(name))!
    const third = { [name]: name === 'auto_tags' ? CHANGES[name] : THIRD[name] }
    assert.deepEqual(
      settingsAfter(state(third), back),
      name === 'auto_tags' ? changing(name) : { changed: [name] },
    )
  })

  test('names every setting changed since, and the records last', () => {
    const edit = settingsEdit(
      state({ supplier: supplied(COMPANY) }, [company('Acme')]),
      state({ supplier: supplied(COMPANY), title: 'Trays', batch_note: 'Check' }, [
        company('Bolt'),
      ]),
    )!
    const saved = state({ supplier: supplied(COMPANY), title: 'Bags', batch_note: 'Count' }, [
      company('Core'),
    ])
    assert.deepEqual(settingsAfter(saved, edit), {
      changed: ['title', 'batch_note', CHANGED_DRAFTS],
    })
  })
})

describe('a new record', () => {
  const acme = state({ supplier: supplied(COMPANY) }, [company('Acme')])

  test('is named with nothing before it when the settings start one', () => {
    const edit = settingsEdit(empty, acme)!
    assert.deepEqual(edit.drafts, [{ ...company('Acme'), base: null }] as never)
    assert.deepEqual(settingsAfter(empty, edit), acme)
  })

  test('is named as the operator saw it when one a Part made is chosen', () => {
    const named = state({}, [company('Acme')])
    const edit = settingsEdit(named, acme)!
    assert.deepEqual(edit.drafts, [{ ...company('Acme'), base: company('Acme').value }] as never)
    assert.deepEqual(settingsAfter(named, edit), acme)
    assert.deepEqual(settingsAfter(state({}, [company('Renamed')]), edit), {
      changed: [CHANGED_DRAFTS],
    })
  })

  test('is named as gone when the settings stop using it, and not if it was changed since', () => {
    const edit = settingsEdit(acme, state({}, [company('Acme')]))!
    assert.deepEqual(edit.drafts, [
      { ...company('Acme'), base: company('Acme').value, value: null },
    ] as never)
    assert.deepEqual(settingsAfter(acme, edit), state())
    assert.deepEqual(
      settingsAfter(state({ supplier: supplied(COMPANY) }, [company('Renamed')]), edit),
      { changed: [CHANGED_DRAFTS] },
    )
  })

  test('is named once as gone when it was edited before the settings stopped using it', () => {
    const edit = settingsEdit(acme, state({}, [company('Bolt')]))!
    assert.deepEqual(edit.drafts, [
      { ...company('Acme'), base: company('Acme').value, value: null },
    ] as never)
  })

  test('can’t be chosen without naming it, as another client may have changed it', () => {
    const settings = { supplier: { base: empty.settings.supplier, value: supplied(COMPANY) } }
    assert.deepEqual(settingsAfter(state({}, [company('Acme')]), { settings, drafts: [] }), {
      changed: [CHANGED_DRAFTS],
    })
  })

  test('can’t be left without naming it, which would drop another client’s change unseen', () => {
    const settings = { supplier: { base: supplied(COMPANY), value: empty.settings.supplier } }
    assert.deepEqual(settingsAfter(acme, { settings, drafts: [] }), {
      changed: [CHANGED_DRAFTS],
    })
  })

  test('is sent with the choice of it, whichever of the two changed', () => {
    const off = { ...supplied(COMPANY), absent: true }
    const both = { base: company('Acme').value, ...company('Acme') }
    assert.deepEqual(settingsEdit(acme, state({ supplier: off }, [company('Acme')])), {
      kind: 'batch_settings',
      settings: { supplier: { base: supplied(COMPANY), value: off } },
      drafts: [both],
    } as never)
    assert.deepEqual(
      settingsEdit(acme, state({ supplier: supplied(COMPANY) }, [company('Bolt')])),
      {
        kind: 'batch_settings',
        settings: { supplier: { base: supplied(COMPANY), value: supplied(COMPANY) } },
        drafts: [{ ...both, ...company('Bolt') }],
      } as never,
    )
  })

  test('is named as gone when a form that chose it doesn’t hold it, so the server can refuse', () => {
    const { supplier } = acme.settings
    const edit = settingsEdit(acme, state({ ...acme.settings }, []))!
    assert.deepEqual(edit.settings, { supplier: { base: supplier, value: supplier } })
    assert.deepEqual(
      edit.drafts.map(({ value }) => value),
      [null],
    )
  })

  test('isn’t named for a change of another setting, so another client’s edit to it stays', () => {
    const edit = settingsEdit(acme, state({ ...acme.settings, title: 'Trays' }, [company('Acme')]))!
    assert.deepEqual(edit.drafts, [])
    const renamed = state(acme.settings, [company('Renamed')])
    assert.deepEqual(
      settingsAfter(renamed, edit),
      state({ ...acme.settings, title: 'Trays' }, [company('Renamed')]),
    )
  })

  test('can’t be edited once another client chose something else, though a Part keeps it', () => {
    const edit = settingsEdit(acme, state({ supplier: supplied(COMPANY) }, [company('Bolt')]))!
    const elsewhere = (name: string) => state({ supplier: CHANGES.supplier }, [company(name)])
    assert.deepEqual(settingsAfter(acme, edit), {
      settings: acme.settings,
      drafts: [company('Bolt')],
    })
    assert.deepEqual(settingsAfter(elsewhere('Acme'), edit), { changed: ['supplier'] })

    // A client that names the record alone is refused too, even over what it makes it.
    const alone = { ...edit, settings: {} }
    for (const name of ['Acme', 'Bolt']) {
      assert.deepEqual(settingsAfter(elsewhere(name), alone), { changed: [CHANGED_DRAFTS] })
    }
  })

  test('of a location is one setting with the choice too', () => {
    const stored = (name: string) =>
      state({ default_location: { mode: 'draft', draft_id: SHELF } }, [
        { ...shelf, value: { ...shelf.value, name } } as CaptureReferenceDraftDto,
      ])
    const edit = settingsEdit(stored('Shelf'), stored('Drawer'))!
    const elsewhere = state({ default_location: { mode: 'clear' } }, [shelf])
    assert.deepEqual(settingsAfter(stored('Shelf'), edit), stored('Drawer'))
    assert.deepEqual(settingsAfter(elsewhere, edit), { changed: ['default_location'] })
    assert.deepEqual(settingsAfter(elsewhere, { ...edit, settings: {} }), {
      changed: [CHANGED_DRAFTS],
    })
  })

  test('of the other kind stays as it is saved, and one only a Part names is left to it', () => {
    const settings = { ...acme.settings, default_location: { mode: 'draft', draft_id: SHELF } }
    const both = { settings, drafts: [...acme.drafts, shelf, company('Maker', OTHER)] } as never
    const edit = settingsEdit(both, { settings, drafts: [company('Bolt'), shelf] } as never)!
    assert.deepEqual(settingsAfter(both, edit), {
      settings,
      drafts: [company('Bolt'), shelf],
    } as never)
  })
})

/** Another value again, for a setting both sides changed. */
const THIRD: Partial<BatchSettings> = {
  title: 'Bags',
  default_location: { mode: 'unknown' },
  supplier: { absent: true, selection: { mode: 'draft', draft_id: OTHER } },
  order_number: { mode: 'none' },
  purchase_date: { mode: 'manual', value: '2026-11-03' },
  shared_tags: ['tray'],
  purchase_order: { ...CHANGES.purchase_order!, receiving: 'link' },
  batch_note: 'Count',
  order_note: 'Lost',
}
