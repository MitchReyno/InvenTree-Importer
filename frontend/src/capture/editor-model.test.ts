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

  const withPart = (part: Record<string, unknown>) =>
    ({ ...batch, parts: [{ ...batch.parts[0], ...part }] }) as CaptureSnapshotDto

  const described = withPart({
    choice: { mode: 'create', spec: { ...spec, description: 'Theirs' } },
  })

  it('checks and saves only what the operator changed', () => {
    const edited = editedFields(batch, partId, { ...opened, label: 'Mine' })
    const latest = withPart({
      label: 'Theirs',
      choice: { mode: 'create', spec: { ...spec, name: 'Metal film resistor' } },
    })

    expect(edited.replaced(latest)).toEqual({ label: ['Theirs'] })
    expect(edited.changeOn(latest)).toEqual({ kind: 'part', id: partId, label: 'Mine' })
  })

  it('takes a Part’s choice whole, so a changed field never joins another kind of Part', () => {
    const edited = editedFields(batch, partId, { ...opened, sku: 'S-1' })
    const latest = withPart({ choice: { mode: 'unset' } })

    expect(Object.keys(edited.replaced(batch))).toEqual(['Part choice'])
    expect(edited.replaced(latest)).not.toEqual(edited.replaced(batch))
    expect(edited.changeOn(latest)).toMatchObject({
      choice: { mode: 'create', spec: { name: 'Carbon film resistor' } },
    })
  })

  it('counts a changed description only when the new Part, and so the description, is dropped', () => {
    const kept = editedFields(batch, partId, { ...opened, sku: 'S-1' })
    expect(kept.replaced(described)).toEqual(kept.replaced(batch))

    const dropped = editedFields(batch, partId, { ...opened, partMode: 'reuse' })
    expect(dropped.replaced(described)).not.toEqual(dropped.replaced(batch))
  })

  it('names nothing when every value was put back', () => {
    const edited = editedFields(batch, partId, opened)
    expect(edited.changeOn(described)).toEqual({ kind: 'part', id: partId })
  })

  it('keeps a new lot’s note, which replaces nothing', () => {
    const blank = captureEditorDefaults(batch, 'add_lot')
    const edited = editedFields(batch, 'add_lot', { ...blank, text: 'About 200' })

    expect(edited.replaced(batch)).toEqual({})
    expect(edited.changeOn(batch)).toMatchObject({ kind: 'add_lot', note: 'About 200' })
  })
})
