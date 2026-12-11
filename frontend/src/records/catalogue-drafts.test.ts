import {
  applyRecordChange,
  checkPartSpecDrafts,
  planCatalogueDraftUpdate,
  sameValue,
  validate,
  type CaptureCatalogueDraftRecordDto,
  type CapturePartSpecDto,
  type CatalogueDraftUpdateDto,
  type RecordChangeDto,
} from '@invimport/contracts'
import { describe, expect, it } from 'vitest'
import {
  draftConflicts,
  draftRetireChange,
  draftUpdateChange,
  offerChange,
  rebaseDraft,
} from './catalogue-drafts'

const context = '00000000-0000-4000-8000-0000000000c0'

const id = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`

const partId = id(10)

const observation = (n: number, model: string, pk: string, mapping: object) => ({
  id: id(n),
  model,
  pk,
  label: `${model} ${pk}`,
  target_context_id: context,
  observed_at: '2026-12-11T00:00:00.000Z',
  mapping,
})

const observations = [
  observation(901, 'category', '81', { kind: 'category' }),
  observation(903, 'parameter_template', '201', {
    kind: 'parameter_template',
    model_type: 'part.part',
    enabled: true,
  }),
  observation(905, 'category_parameter', '301', {
    kind: 'category_parameter',
    category_id: '81',
    template_id: '201',
  }),
  observation(909, 'company', '12', { kind: 'company', manufacturer: true, supplier: false }),
]

const ref = (n: number) => {
  const found = observations.find((item) => item.id === id(n))!
  return {
    observation_id: found.id,
    target_context_id: context,
    model: found.model,
    pk: found.pk,
  } as never
}

const spec: CapturePartSpecDto = {
  name: 'Thin film resistor',
  category: ref(901),
  parameters: [{ template: ref(903), category_mapping: ref(905), value: '10 kΩ' }],
  manufacturer: { company: ref(909), mpn: 'R-10' },
  supplier: null,
  tags: [],
}

const template = (version: string, value: object): CaptureCatalogueDraftRecordDto =>
  ({
    draft_id: id(51),
    kind: 'parameter_template',
    value: { name: 'Tolerance', units: '%', choices: [], checkbox: false, ...value },
    version,
    actor_id: id(1),
    created_at: '2026-12-11T00:00:00.000Z',
  }) as CaptureCatalogueDraftRecordDto

describe('a draft editor', () => {
  it('sends only changed fields, each with the value it started from', () => {
    const read = template('5', {})
    const change = draftUpdateChange(read, { ...read.value, name: 'Tol.' })
    expect(change).toEqual({
      kind: 'catalogue_draft',
      op: 'update',
      draft_id: id(51),
      update: { kind: 'parameter_template', set: { name: 'Tol.' }, base: { name: 'Tolerance' } },
    })
    validate('CaptureEdit', { expected_revision: '5', change })
    expect(draftUpdateChange(read, read.value)).toBeNull()
    expect(draftRetireChange(read)).toEqual({
      kind: 'catalogue_draft',
      op: 'retire',
      draft_id: id(51),
      base: '5',
    })
  })

  it('names a field someone else saved since, unless both saved the same value', () => {
    const read = template('5', {})
    const now = template('6', { units: 'ppm' })
    expect(draftConflicts(read, now, { ...read.value, units: 'V' })).toEqual(['units'])
    expect(draftConflicts(read, now, { ...read.value, units: 'ppm' })).toEqual([])
    // A field the editor didn't change takes the newer value without a conflict.
    expect(draftConflicts(read, now, { ...read.value, name: 'Tol.' })).toEqual([])
  })
})

describe('creating a draft from a proposal', () => {
  type Snapshot = Parameters<typeof applyRecordChange>[0]

  const snapshotAfter = (drafts: CaptureCatalogueDraftRecordDto[]) =>
    ({
      parts: [{ id: partId, choice: { mode: 'create', spec } }],
      lots: [],
      observations,
      catalogue_drafts: drafts,
    }) as unknown as Snapshot

  const ids = () => {
    let n = 60
    return () => id((n += 1))
  }

  const asRecords = (drafts: { draft_id: string; kind: string; value: unknown }[]) =>
    drafts.map((draft) => ({
      ...draft,
      version: '7',
      actor_id: id(1),
      created_at: '2026-12-11T00:00:00.000Z',
    })) as CaptureCatalogueDraftRecordDto[]

  it('moves the Part into a new category with a new link for each parameter', () => {
    const change = offerChange(
      spec,
      partId,
      { field: 'category', name: 'Thin film', reason: null },
      ids(),
    )
    validate('CaptureEdit', { expected_revision: '6', change })
    if (change.kind !== 'catalogue_draft' || change.op !== 'create' || !change.then) {
      throw new Error('expected a create')
    }
    const after = applyRecordChange(snapshotAfter(asRecords(change.drafts)), change.then)
    const moved = after.specs.get(partId)!
    checkPartSpecDrafts(moved, asRecords(change.drafts))
    expect(moved.category).toEqual({ draft_id: id(61), kind: 'category' })
    expect(moved.parameters.map((item) => item.value)).toEqual(['10 kΩ'])
  })

  it('adds a new template linked to the Part’s category with the proposed value', () => {
    const change = offerChange(
      spec,
      partId,
      { field: 'parameter', name: 'Tolerance', reason: null, value: '1%' },
      ids(),
    )
    validate('CaptureEdit', { expected_revision: '6', change })
    if (change.kind !== 'catalogue_draft' || change.op !== 'create' || !change.then) {
      throw new Error('expected a create')
    }
    const after = applyRecordChange(snapshotAfter(asRecords(change.drafts)), change.then)
    expect(after.specs.get(partId)!.parameters.at(-1)).toEqual({
      template: { draft_id: id(61), kind: 'parameter_template' },
      category_mapping: { draft_id: id(62), kind: 'category_parameter' },
      value: '1%',
    })
  })

  it('a manufacturer chosen from a page whose maker has changed since is refused', () => {
    const change = offerChange(
      spec,
      partId,
      { field: 'manufacturer', name: 'GCT', reason: null, number: 'R-10' },
      ids(),
    )
    if (change.kind !== 'catalogue_draft' || change.op !== 'create' || !change.then) {
      throw new Error('expected a create')
    }
    const changed = { ...spec, manufacturer: { company: ref(909), mpn: 'R-11' } }
    const snapshot = { ...snapshotAfter(asRecords(change.drafts)) }
    snapshot.parts = [{ id: partId, choice: { mode: 'create', spec: changed } }]
    expect(() => applyRecordChange(snapshot, change.then as RecordChangeDto)).toThrow(
      'record_field_changed',
    )
  })
})

function generator(seed: number) {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let value = state
    value = Math.imul(value ^ (value >>> 15), value | 1)
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61)
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296
  }
}

const pick = <T>(random: () => number, items: readonly T[]) =>
  items[Math.floor(random() * items.length)]

const TYPED = {
  name: ['Tolerance', 'Tol.', 'Tolerance band'],
  units: [null, '%', 'ppm'],
  choices: [[], ['1', '5'], ['1']],
}
type Field = keyof typeof TYPED

/**
 * A simulated server that applies a draft update as `applyCatalogueDraftChange` does
 * (`intake-server/src/capture/catalogue-drafts.ts`): `planCatalogueDraftUpdate` against the head,
 * a changed base refused as `catalogue_draft_changed`, and a new version only when a value changes.
 */
function server(initial: CaptureCatalogueDraftRecordDto) {
  let head = initial
  let revision = Number(initial.version)
  return {
    read: () => head,
    update(update: CatalogueDraftUpdateDto) {
      const plan = planCatalogueDraftUpdate(head.value, update)
      if ('changed' in plan) {
        return { refused: plan.changed }
      }
      revision += 1
      if (plan.write) {
        head = { ...head, value: plan.write, version: String(revision) } as never
      }
      return { refused: null }
    },
  }
}

describe('draft editors sharing one draft', () => {
  it('never save over a value saved after they started, in any order of edits and saves', () => {
    const seed = Number(process.env.DRAFT_EDITOR_SEED ?? 20261211)
    const random = generator(seed)
    const trace: unknown[] = []
    try {
      const host = server(template('3', {}))
      // Two open editors, each with the draft it started from and what it has typed since.
      const editors = [0, 1].map(() => ({
        started: host.read(),
        edited: { ...host.read().value } as Record<string, unknown>,
        typed: new Set<string>(),
      }))
      let refusals = 0
      let kept = 0
      for (let step = 0; step < 400; step += 1) {
        const index = random() < 0.5 ? 0 : 1
        const editor = editors[index]
        const roll = random()
        if (roll < 0.45) {
          const field = pick(random, Object.keys(TYPED) as Field[])
          editor.edited = {
            ...editor.edited,
            [field]: pick(random, TYPED[field] as readonly unknown[]),
          }
          editor.typed.add(field)
          trace.push({ step, index, type: field, value: editor.edited[field] })
          continue
        }
        if (roll < 0.55) {
          // Keep mine: typed values stay over the draft saved now; the rest follow it.
          editor.edited = rebaseDraft(editor.started, host.read(), editor.edited)
          editor.started = host.read()
          kept += 1
          trace.push({ step, index, reload: true })
          continue
        }
        const before = host.read()
        const conflicts = draftConflicts(editor.started, before, editor.edited)
        const change = draftUpdateChange(editor.started, editor.edited)
        trace.push({ step, index, save: change, conflicts })
        if (!change || change.kind !== 'catalogue_draft' || change.op !== 'update') {
          continue
        }
        // The editor blocks Save while a conflict stands; sending anyway shows the server refuses.
        const result = host.update(change.update)
        const after = host.read()
        if (conflicts.length) {
          expect(result.refused, `seed ${seed} step ${step}`).not.toBeNull()
          refusals += 1
        }
        if (result.refused) {
          expect(after).toBe(before)
          continue
        }
        // Accepted: only fields this editor typed change; every other keeps the saved value.
        for (const field of Object.keys(before.value)) {
          const was = (before.value as Record<string, unknown>)[field]
          const now = (after.value as Record<string, unknown>)[field]
          if (!sameValue(was, now)) {
            expect(editor.typed.has(field), `seed ${seed} step ${step} ${field}`).toBe(true)
            expect(sameValue(now, editor.edited[field])).toBe(true)
          }
        }
        editor.started = after
        editor.edited = { ...after.value }
        editor.typed.clear()
      }
      expect(refusals).toBeGreaterThan(1)
      expect(kept).toBeGreaterThan(1)
    } catch (error) {
      console.error(`draft editor seed ${seed}: ${JSON.stringify(trace)}`)
      throw error
    }
  })
})
