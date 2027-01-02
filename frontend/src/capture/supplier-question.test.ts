import { describe, expect, it } from 'vitest'
import { emptySettingsIntent, type CaptureSnapshotDto } from '@invimport/contracts'
import { EMPTY_CAPTURE } from '@invimport/contracts/testing'
import { settingsForm, type SettingsForm } from './settings-model'
import { supplierQuestion } from './supplier-question'

const RECORD = '00000000-0000-4000-8000-0000000000c1'

/** A batch whose supplier is a new one of this name and description, or none. */
function saved(name?: string, description = '', absent = false): CaptureSnapshotDto {
  const value = emptySettingsIntent()
  value.supplier = name
    ? { absent, selection: { mode: 'draft', draft_id: RECORD } }
    : { absent, selection: { mode: 'unset' } }
  const written = { version: '1', actor_id: RECORD, created_at: '2026-12-11T00:00:00.000Z' }
  return {
    ...EMPTY_CAPTURE,
    title: 'Drawer',
    defaults: { location: { mode: 'unset' } },
    settings_intent: { ...written, value, default_location_draft: null },
    reference_drafts: name
      ? [
          {
            ...written,
            draft_id: RECORD,
            kind: 'company',
            value: { name, description, also_manufacturer: false, logo: null },
          },
        ]
      : [],
  } as unknown as CaptureSnapshotDto
}

/** A form opened on `base` that now shows what `shown` has. */
const edited = (base: CaptureSnapshotDto, shown: CaptureSnapshotDto): SettingsForm => ({
  ...settingsForm(shown, ''),
  base: settingsForm(base, '').base,
})

describe('the question about two suppliers', () => {
  const form = edited(saved('Acme'), saved('Acme Ltd'))

  it('names both, and says when one side has none', () => {
    expect(supplierQuestion(saved('Bolt'), form)).toBe(
      'Supplier here: Acme Ltd. Saved since: Bolt.',
    )
    expect(supplierQuestion(saved(), form)).toBe('Supplier here: Acme Ltd. Saved since: none.')
    expect(supplierQuestion(saved(undefined, '', true), form)).toBe(
      'Supplier here: Acme Ltd. Saved since: No supplier.',
    )
  })

  it('says that one supplier was changed on both sides', () => {
    const described = edited(saved('Acme'), saved('Acme', 'Mine'))
    expect(supplierQuestion(saved('Acme', 'Theirs'), described)).toBe(
      'Supplier Acme was changed here, and differently in what was saved since.',
    )
  })

  it('isn’t asked when only one side changed it, or both did alike', () => {
    expect(supplierQuestion(saved('Acme'), form)).toBeNull()
    expect(supplierQuestion(saved('Acme Ltd'), form)).toBeNull()
    expect(supplierQuestion(saved('Bolt'), edited(saved('Acme'), saved('Acme')))).toBeNull()
  })
})
