import { EMPTY_CAPTURE } from '@invimport/contracts/testing'
import type { CaptureSnapshotDto } from '@invimport/contracts'
import { describe, expect, it } from 'vitest'
import { withRemapped } from '#/test/inventree-picks'
import { partA, readBatch } from '#/test/records-stage'
import { captureEditorChange, captureEditorDefaults } from './editor-model'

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
    const change = captureEditorChange(batch, partId, values, ['label', 'choice'])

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

    expect(captureEditorChange(supplied, partId, values, ['choice'])).toMatchObject({
      choice: { spec: { supplier: { company, sku: 'RB-1' } } },
    })
    expect(() =>
      captureEditorChange({ ...supplied, reference_drafts: [] }, partId, values, ['choice']),
    ).toThrow(/was retired/)
  })
  it('refuses a mapping the batch has since read for another template', () => {
    const values = captureEditorDefaults(readBatch, partA)
    expect(captureEditorChange(readBatch, partA, values, ['choice'])).toMatchObject({
      choice: { spec: { parameters: [{ category_mapping: { pk: '301' } }] } },
    })
    const since = withRemapped(readBatch, '301', '299')
    expect(() => captureEditorChange(since, partA, values, ['choice'])).toThrow(
      /mapping isn’t for its category and template now/,
    )
    expect(captureEditorChange(since, partA, values, ['label'])).toMatchObject({ kind: 'part' })
  })
})
