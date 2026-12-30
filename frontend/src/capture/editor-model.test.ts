import { EMPTY_CAPTURE } from '@invimport/contracts/testing'
import type { CaptureSnapshotDto } from '@invimport/contracts'
import { describe, expect, it } from 'vitest'
import { captureEditorChange, captureEditorDefaults, editedFields } from './editor-model'

const context = '40000000-0000-4000-8000-000000000004'
const category = {
  id: '90000000-0000-4000-8000-000000000001',
  model: 'category',
  pk: '81',
  mapping: { kind: 'category' },
  target_context_id: context,
  label: 'Resistors',
  observed_at: '2026-11-06T09:00:00Z',
}
const partId = 'a0000000-0000-4000-8000-000000000001'
const spec = {
  name: 'Carbon film resistor',
  description: 'Axial, 1/4 W',
  category: {
    observation_id: category.id,
    target_context_id: context,
    model: 'category',
    pk: '81',
  },
  parameters: [],
  manufacturer: null,
  supplier: null,
  tags: [],
}
const batch = {
  ...EMPTY_CAPTURE,
  id: '10000000-0000-4000-8000-000000000001',
  revision: '3',
  defaults: { location: { mode: 'unset' } },
  parts: [{ id: partId, label: 'Resistor', revision: '1', choice: { mode: 'create', spec } }],
  lots: [],
  observations: [category],
} as unknown as CaptureSnapshotDto

describe('captureEditorChange', () => {
  it('keeps a Part’s description, which the editor does not show, when it saves the spec', () => {
    const values = { ...captureEditorDefaults(batch, partId), label: 'Resistor, carbon' }
    const change = captureEditorChange(batch, partId, values)

    expect(change).toMatchObject({
      kind: 'part',
      label: 'Resistor, carbon',
      choice: {
        mode: 'create',
        spec: { name: 'Carbon film resistor', description: 'Axial, 1/4 W' },
      },
    })
  })

  it('keeps the new supplier a Part names, and refuses one retired since', () => {
    const company = { draft_id: 'd0000000-0000-4000-8000-000000000001', kind: 'company' as const }
    const supplied = {
      ...batch,
      parts: [
        {
          ...batch.parts[0],
          choice: { mode: 'create', spec: { ...spec, supplier: { company, sku: 'RB-1' } } },
        },
      ],
      reference_drafts: [{ ...company, value: { name: 'Rockby' } }],
    } as unknown as CaptureSnapshotDto
    const values = captureEditorDefaults(supplied, partId)

    expect(captureEditorChange(supplied, partId, values)).toMatchObject({
      choice: { spec: { supplier: { company, sku: 'RB-1' } } },
    })
    expect(() =>
      captureEditorChange({ ...supplied, reference_drafts: [] }, partId, values),
    ).toThrow(/was retired/)
  })
})

describe('editedFields', () => {
  const opened = captureEditorDefaults(batch, partId)

  it('puts only what the operator changed over the newer values', () => {
    const edited = editedFields(opened, { ...opened, label: 'Mine' })
    const latest = { ...opened, label: 'Theirs', partName: 'Metal film resistor' }

    expect(edited.replaced(latest)).toEqual({ label: ['Theirs'] })
    expect(edited.over(latest)).toEqual({ ...latest, label: 'Mine' })
  })

  it('takes a Part’s choice whole, so a changed field never joins another kind of Part', () => {
    const edited = editedFields(opened, { ...opened, sku: 'S-1' })
    const latest = { ...opened, partMode: 'reuse' as const, partName: '' }

    expect(Object.keys(edited.replaced(opened))).toEqual(['Part choice'])
    expect(edited.replaced(latest)).not.toEqual(edited.replaced(opened))
    expect(edited.over(latest)).toMatchObject({
      partMode: 'create',
      partName: 'Carbon film resistor',
      sku: 'S-1',
    })
  })

  it('keeps a new lot’s note, which replaces nothing', () => {
    const blank = captureEditorDefaults(batch, 'add_lot')
    const edited = editedFields(blank, { ...blank, text: 'About 200' })

    expect(edited.replaced(blank)).toEqual({})
    expect(edited.over(blank).text).toBe('About 200')
  })
})
