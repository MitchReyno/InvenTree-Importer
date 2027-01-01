import { describe, expect, it } from 'vitest'
import type { CaptureLotContextDto } from '@invimport/contracts'
import { captureLot, captureSnapshot, nextCapture, TEST_IDS } from '@invimport/contracts/testing'
import {
  captureContext,
  contextDescription,
  locationDraftName,
  normalizeContextTags,
  supplierDraftName,
} from './context'

import type { Snapshot } from './types'

const { actor, lot, observation, targetContext } = TEST_IDS
const SUPPLIER = {
  observation_id: observation,
  target_context_id: targetContext,
  model: 'company',
  pk: '7',
} as const
type Intent = NonNullable<Snapshot['settings_intent']>
type ReferenceDraft = NonNullable<Snapshot['reference_drafts']>[number]
const DRAFT = '20000000-0000-4000-8000-0000000000d1'

/** A one-lot batch after an edit. */
const batch = (change: Partial<Snapshot> = {}): Snapshot =>
  nextCapture(captureSnapshot(), { events: 2, batch: 1 }, (read) => ({
    ...read,
    lots: [captureLot()],
    ...change,
  }))

const context = (
  value: Partial<CaptureLotContextDto>,
  subject_id: string | null = null,
): NonNullable<Snapshot['context']>[number] => ({
  id: '20000000-0000-4000-8000-0000000000c1',
  subject_id,
  version: '1',
  actor_id: actor,
  created_at: '2026-11-02T00:00:00.000Z',
  value: {
    supplier: { mode: 'unset' },
    purchase_date: { mode: 'unset' },
    tags: { mode: 'unset' },
    ...value,
  },
})

describe('captureContext', () => {
  it('is unset for a batch, and inherited for a lot, until chosen', () => {
    expect(captureContext(batch(), null).tags).toEqual({ mode: 'unset' })
    expect(captureContext(batch(), lot).tags).toEqual({ mode: 'inherit' })
    const chosen = batch({ context: [context({ tags: { mode: 'clear' } }, lot)] })
    expect(captureContext(chosen, lot).tags).toEqual({ mode: 'clear' })
  })
})

describe('contextDescription', () => {
  it('reads a lot’s own choice, or what it inherits', () => {
    const chosen = batch({
      context: [
        context({
          purchase_date: { mode: 'set', value: '2026-01-31' },
          tags: { mode: 'set', value: ['NOS', 'dual'] },
        }),
      ],
    })

    expect(contextDescription(chosen, null, 'purchase_date')).toBe('2026-01-31')
    expect(contextDescription(chosen, lot, 'tags')).toBe('Inherited · NOS · dual')
    expect(contextDescription(batch(), lot, 'tags')).toBe('Inherited · Not selected')
  })

  it('tells what was cleared, unknown or empty apart', () => {
    const tags = (choice: CaptureLotContextDto['tags']) =>
      contextDescription(batch({ context: [context({ tags: choice })] }), null, 'tags')

    expect(tags({ mode: 'clear' })).toBe('Explicitly cleared')
    expect(tags({ mode: 'unknown' })).toBe('Explicitly unknown')
    expect(tags({ mode: 'set', value: [] })).toBe('No tags')
  })

  it('names a supplier as it was observed, or by its key alone', () => {
    const chosen = { context: [context({ supplier: { mode: 'set', value: SUPPLIER } })] }
    const seen = {
      id: observation,
      model: 'company' as const,
      pk: '7',
      target_context_id: targetContext,
      label: 'Example Supplies',
      observed_at: '2026-11-02T00:00:00.000Z',
    }

    expect(contextDescription(batch({ ...chosen, observations: [seen] }), null, 'supplier')).toBe(
      'Example Supplies (#7)',
    )
    expect(contextDescription(batch(chosen), null, 'supplier')).toBe('Retained supplier (#7)')
  })
})

describe('new records a batch has drafted', () => {
  const provenance = { version: '1', actor_id: actor, created_at: '2026-11-02T00:00:00.000Z' }
  const company: ReferenceDraft = {
    ...provenance,
    draft_id: DRAFT,
    kind: 'company',
    value: { name: 'New one', description: '', also_manufacturer: false, logo: null },
  }
  const place: ReferenceDraft = {
    ...provenance,
    draft_id: DRAFT,
    kind: 'location',
    value: { name: 'New one', description: '', parent: null },
  }

  /** A batch with this draft, whose settings choose a supplier and a default location. */
  const drafted = (
    draft: ReferenceDraft,
    supplier: Intent['value']['supplier'],
    location: string | null = null,
    change: Partial<Snapshot> = {},
  ) =>
    batch({
      reference_drafts: [draft],
      settings_intent: {
        ...provenance,
        value: {
          supplier,
          order: { reference: { mode: 'auto' }, purchase_date: { mode: 'auto' } },
          shared_tags: { manual: [], auto: true },
        },
        default_location_draft: location,
      },
      ...change,
    })

  const using = { absent: false, selection: { mode: 'draft', draft_id: DRAFT } } as const
  const unset = { absent: false, selection: { mode: 'unset' } } as const

  it('names the new supplier while the batch uses it', () => {
    const chosen = drafted(company, using)

    expect(supplierDraftName(chosen)).toBe('New one')
    expect(contextDescription(chosen, null, 'supplier')).toBe(
      'New supplier New one · created only after approval',
    )
    expect(contextDescription(chosen, null, 'tags')).toBe('Not selected')
    expect(supplierDraftName(batch())).toBeNull()
    expect(supplierDraftName(drafted(company, { ...using, absent: true }))).toBeNull()
    expect(supplierDraftName(drafted(company, unset))).toBeNull()
  })

  it('names the new default location until a default is set', () => {
    const defaults: Snapshot['defaults'] = { ...batch().defaults, location: { mode: 'clear' } }

    expect(locationDraftName(drafted(place, unset, DRAFT))).toBe('New one')
    expect(locationDraftName(drafted(place, unset))).toBeNull()
    expect(locationDraftName(drafted(place, unset, DRAFT, { defaults }))).toBeNull()
    expect(locationDraftName(batch())).toBeNull()
  })

  it('takes no draft of the other kind', () => {
    expect(supplierDraftName(drafted(place, using))).toBeNull()
    expect(locationDraftName(drafted(company, unset, DRAFT))).toBeNull()
  })
})

describe('normalizeContextTags', () => {
  it('trims tags and drops empty ones, and leaves any other choice', () => {
    const tags = (choice: CaptureLotContextDto['tags']) =>
      normalizeContextTags(context({ tags: choice }).value).tags

    expect(tags({ mode: 'set', value: [' NOS ', ' '] })).toEqual({ mode: 'set', value: ['NOS'] })
    expect(tags({ mode: 'clear' })).toEqual({ mode: 'clear' })
  })
})
