import { useState, type ReactElement } from 'react'
import { act } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { vi } from 'vitest'
import type {
  CaptureObservationDto,
  CaptureSnapshotDto,
  CatalogueRecordDto,
} from '@invimport/contracts'
import type { CaptureObserve } from '#/capture/types'
import type { CatalogueClient } from '#/catalogue/types'
import {
  recordCatalogue,
  type InventreeMapping,
} from '#/components/capture/fixtures/record-catalogue'
import { id } from './records-stage'
import { render } from './render'

export const maker = (pk: string, name: string, supplier = false): CatalogueRecordDto => ({
  kind: 'manufacturer',
  pk,
  name,
  description: '',
  supplier,
})

export const supplier = (pk: string, name: string, manufacturer = false): CatalogueRecordDto => ({
  kind: 'supplier',
  pk,
  name,
  description: '',
  manufacturer,
})

export const template = (pk: string, name: string, units = ''): CatalogueRecordDto => ({
  kind: 'parameter_template',
  pk,
  name,
  description: '',
  units,
})

export const place = (pk: string, path: string): CatalogueRecordDto => ({
  kind: 'location',
  pk,
  name: path.split('/').at(-1)!,
  description: '',
  path,
  parent_pk: null,
  structural: false,
})

export const stockedPart = (pk: string, name: string, ipn = '', active = true) =>
  ({
    kind: 'part',
    pk,
    name,
    description: '',
    ipn,
    active,
    virtual: false,
  }) satisfies CatalogueRecordDto

/** The ID the batch gives a record read by `observationOf`. */
export const readId = (pk: string) => id(Number(pk) + 2000)

/** A record as the batch holds it once read (`decodeInventoryObservation`, capture/read.ts). */
export function observationOf(
  record: CatalogueRecordDto,
  batch: CaptureSnapshotDto,
): CaptureObservationDto {
  const read = {
    id: readId(record.pk),
    pk: record.pk,
    target_context_id: batch.target_context_id,
    label: record.name,
    observed_at: '2026-12-01T00:00:00.000Z',
  }
  if (record.kind === 'parameter_template') {
    const mapping = { kind: record.kind, model_type: null, enabled: true }
    return { ...read, model: record.kind, mapping }
  }
  if (record.kind === 'category') {
    const { kind, path, structural } = record
    return { ...read, model: kind, path, structural, mapping: { kind } }
  }
  if (record.kind === 'location') {
    return { ...read, model: record.kind, ...(record.path ? { path: record.path } : {}) }
  }
  if (record.kind === 'part') {
    return { ...read, model: record.kind }
  }
  const mapping = {
    kind: 'company' as const,
    manufacturer: record.kind === 'manufacturer' || record.manufacturer,
    supplier: record.kind === 'supplier' || record.supplier,
  }
  return { ...read, model: 'company', mapping }
}

/** A mapping as the batch holds it once read (`decodeInventoryObservation`, capture/read.ts). */
export const mappingObservation = (
  { pk, category, template }: InventreeMapping,
  batch: CaptureSnapshotDto,
): CaptureObservationDto => ({
  id: readId(pk),
  model: 'category_parameter',
  pk,
  target_context_id: batch.target_context_id,
  label: `Category ${category} / template ${template}`,
  observed_at: '2026-12-01T00:00:00.000Z',
  mapping: { kind: 'category_parameter', category_id: category, template_id: template },
})

/** The batch once it reads the mapping again, after InvenTree gave it another template. */
export function withRemapped(batch: CaptureSnapshotDto, pk: string, template: string) {
  const before = batch.observations.find(
    (item) => item.model === 'category_parameter' && item.pk === pk,
  )
  if (before?.mapping?.kind !== 'category_parameter') {
    throw new Error(`the batch has read no mapping #${pk}`)
  }
  const category = before.mapping.category_id
  const read = mappingObservation({ pk, category, template }, batch)
  return { ...batch, observations: [...batch.observations, { ...read, id: id(Number(pk) + 3000) }] }
}

/** A read that stays out, as on a slow connection. */
export const unanswered: CaptureObserve = () => new Promise(() => {})

type Given = {
  batch: CaptureSnapshotDto
  /** What InvenTree has. */
  inventree?: readonly CatalogueRecordDto[]
  mappings?: readonly InventreeMapping[]
  catalogue?: CatalogueClient
  /** Answers a read in place of InvenTree's record. */
  read?: CaptureObserve
}

/** Renders a form over a batch that gains each record read into it, as `Batch` keeps them. */
export function renderGaining(
  form: (batch: CaptureSnapshotDto) => ReactElement,
  {
    batch: first,
    inventree = [],
    mappings = [],
    catalogue = recordCatalogue(inventree, first, mappings),
    read,
  }: Given,
) {
  const held: CaptureObserve = async (model, pk) =>
    model === 'category_parameter'
      ? mappingObservation(
          mappings.find((mapping) => mapping.pk === pk)!,
          first,
        )
      : observationOf(
          inventree.find((record) => record.pk === pk)!,
          first,
        )

  let changed: (next: (batch: CaptureSnapshotDto) => CaptureSnapshotDto) => void = () => {}

  const observe = vi.fn<CaptureObserve>(async (model, pk) => {
    const observation = await (read ?? held)(model, pk)
    if (observation) {
      changed((now) => {
        if (now.observations.some((item) => item.id === observation.id)) {
          throw new Error('the server gives each read its own ID')
        }
        return { ...now, observations: [...now.observations, observation] }
      })
    }
    return observation
  })

  function Form() {
    const [batch, setBatch] = useState(first)
    changed = setBatch
    return form(batch)
  }

  const view = render(<Form />, { clients: { catalogue }, commands: { observe } })

  const change = (next: (batch: CaptureSnapshotDto) => CaptureSnapshotDto) =>
    act(() => changed(next))

  return { user: userEvent.setup(), observe, unmount: view.unmount, change }
}
