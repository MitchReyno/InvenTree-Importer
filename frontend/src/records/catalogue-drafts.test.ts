import {
  applyRecordChange,
  checkCatalogueDrafts,
  checkPartSpecDrafts,
  planCatalogueDraftUpdate,
  sameValue,
  validate,
  CatalogueDraftError,
  DEFAULT_DECISION_SETTINGS,
  type CaptureCatalogueDraftRecordDto,
  type CapturePartSpecDto,
  type CaptureSnapshotDto,
  type CatalogueDraftUpdateDto,
  projectRecords,
  type RecordChangeDto,
  type RecordSnapshot,
} from '@invimport/contracts'
import { describe, expect, it } from 'vitest'
import { DRAFTS, catalogueBatch } from '#/components/changes/fixtures/catalogue-round'
import { parseBatchRoute } from '#/navigation/batch-route'
import {
  NO_DRAFT_EDITS,
  draftConflicts,
  draftEditChange,
  draftHref,
  draftRetireChange,
  draftText,
  draftTextWith,
  editDraft,
  keepDraftEdit,
  manufacturerClash,
  offerChange,
  recordForKey,
  settledDraftEdits,
  takeSavedDraft,
  type DraftEdits,
  type DraftField,
  type DraftText,
  chosenRecord,
  existingPk,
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

const record = (draft: { draft_id: string; kind: string; value: unknown }, version = '7') =>
  ({
    ...draft,
    version,
    actor_id: id(1),
    created_at: '2026-12-11T00:00:00.000Z',
  }) as CaptureCatalogueDraftRecordDto

const template = (version: string, value: object) =>
  record(
    {
      draft_id: id(51),
      kind: 'parameter_template',
      value: { name: 'Tolerance', units: '%', choices: [], checkbox: false, ...value },
    },
    version,
  )

const batchWith = (drafts: CaptureCatalogueDraftRecordDto[], extra: object = {}) =>
  ({
    observations,
    parts: [{ id: partId, choice: { mode: 'create', spec } }],
    catalogue_drafts: drafts,
    ...extra,
  }) as unknown as CaptureSnapshotDto

const typed = (saved: CaptureCatalogueDraftRecordDto, patch: Partial<DraftText>) =>
  editDraft(NO_DRAFT_EDITS, saved, patch)

describe('the draft editor model', () => {
  it('keeps typed text as typed, and sends it trimmed with the value it began from', () => {
    const saved = template('5', {})
    const edits = typed(saved, { name: ' Tol. ', choices: '1 %, 5 %,' })
    // The text the operator typed, commas and spaces included, is what the editor shows.
    expect(draftTextWith(saved, edits)).toMatchObject({ name: ' Tol. ', choices: '1 %, 5 %,' })
    const result = draftEditChange(batchWith([saved]), saved, edits)
    expect(result).toEqual({
      change: {
        kind: 'catalogue_draft',
        op: 'update',
        draft_id: id(51),
        update: {
          kind: 'parameter_template',
          set: { name: 'Tol.', choices: ['1 %', '5 %'] },
          base: { name: 'Tolerance', choices: [] },
        },
      },
    })
    validate('CaptureEdit', { expected_revision: '5', change: 'change' in result && result.change })
    expect(draftRetireChange(saved)).toEqual({
      kind: 'catalogue_draft',
      op: 'retire',
      draft_id: id(51),
      base: '5',
    })
  })

  it('says why a field won’t save, by field', () => {
    const saved = template('5', {})

    const problem = (patch: Partial<DraftText>) =>
      draftEditChange(batchWith([saved]), saved, typed(saved, patch))

    expect(problem({ name: '   ' })).toEqual({ problem: 'Enter a name.' })
    expect(problem({ units: 'x'.repeat(26) })).toEqual({
      problem: 'Units can be at most 25 characters.',
    })
    expect(problem({ choices: 'a, b, a' })).toEqual({
      problem: 'Each choice must be different: a is listed twice.',
    })
    expect(problem({ checkbox: true })).toEqual({
      problem: 'A checkbox template can’t have units. Clear the units first.',
    })
    // Emptied units are none, which a checkbox can have.
    expect(problem({ checkbox: true, units: '  ' })).toHaveProperty('change')
  })

  it('typing a field back to its value is no edit, and a save someone else made that matches settles it', () => {
    const saved = template('5', {})
    expect(typed(saved, { units: '%' })).toEqual(NO_DRAFT_EDITS)
    // Text that only trims to the saved value is still being typed.
    expect(draftTextWith(saved, typed(saved, { name: 'Tolerance ' })).name).toBe('Tolerance ')
    const edits = typed(saved, { units: 'ppm' })
    expect(settledDraftEdits(edits, template('6', { units: 'ppm' }))).toEqual(NO_DRAFT_EDITS)
  })

  it('shows the saved value in fields left alone, and a field saved since until kept or taken', () => {
    const saved = template('5', {})
    const edits = editDraft(typed(saved, { units: 'V' }), saved, {
      name: 'Tol.',
    })
    const now = template('6', { units: 'ppm', choices: ['1'] })
    const batch = batchWith([now])
    expect(draftTextWith(now, edits)).toMatchObject({ name: 'Tol.', units: 'V', choices: '1' })
    expect(draftConflicts(edits, batch, now)).toEqual([{ field: 'units', now: 'ppm' }])
    expect(draftEditChange(batch, now, edits)).toHaveProperty('problem')

    // Taking the new units keeps the name typed.
    const taken = takeSavedDraft(edits, 'units')
    expect(draftTextWith(now, taken)).toMatchObject({ name: 'Tol.', units: 'ppm' })
    expect(draftEditChange(batch, now, taken)).toMatchObject({
      change: { update: { set: { name: 'Tol.' }, base: { name: 'Tolerance' } } },
    })

    // Keeping mine sends my units over the value saved now.
    const kept = keepDraftEdit(edits, now, 'units')
    expect(draftEditChange(batch, now, kept)).toMatchObject({
      change: { update: { set: { units: 'V', name: 'Tol.' }, base: { units: 'ppm' } } },
    })
  })

  it('asks about a value saved after the one a pick was made over', () => {
    const before = template('5', {})
    const now = template('6', { units: 'ppm' })
    const edits = editDraft(NO_DRAFT_EDITS, now, { units: 'V' }, before)
    expect(draftConflicts(edits, batchWith([now]), now)).toEqual([{ field: 'units', now: 'ppm' }])
    expect(
      draftConflicts(editDraft(NO_DRAFT_EDITS, now, { units: 'V' }), batchWith([now]), now),
    ).toEqual([])
  })

  it('names a parent by its choice, and says when the chosen one has gone', () => {
    const parent = record({
      draft_id: id(50),
      kind: 'category',
      value: { name: 'Film', parent: null },
    })
    const child = record({
      draft_id: id(52),
      kind: 'category',
      value: { name: 'Thin', parent: ref(901) },
    })
    expect(draftText(child).parent).toBe(id(901))
    const batch = batchWith([parent, child])
    const edits = editDraft(NO_DRAFT_EDITS, child, { parent: `draft:${id(50)}` })
    expect(draftEditChange(batch, child, edits)).toMatchObject({
      change: {
        update: {
          set: { parent: { draft_id: id(50), kind: 'category' } },
          base: { parent: ref(901) },
        },
      },
    })
    expect(draftEditChange(batchWith([child]), child, edits)).toEqual({
      problem: 'The parent chosen is no longer in this batch. Choose another.',
    })
  })
})

describe('taking a proposal as a draft', () => {
  const snapshotAfter = (drafts: CaptureCatalogueDraftRecordDto[]) =>
    ({
      parts: [{ id: partId, choice: { mode: 'create', spec } }],
      lots: [],
      observations,
      catalogue_drafts: drafts,
    }) as unknown as RecordSnapshot

  const ids = () => {
    let n = 60
    return () => id((n += 1))
  }

  function created(change: ReturnType<typeof offerChange>) {
    if (change.kind !== 'catalogue_draft' || change.op !== 'create' || !change.then) {
      throw new Error('expected a create')
    }
    return { drafts: change.drafts.map((draft) => record(draft)), then: change.then }
  }

  it('drafts a category under the parent chosen, with a link for each parameter', () => {
    const change = offerChange(
      batchWith([]),
      spec,
      partId,
      { field: 'category', name: 'Thin film', reason: null },
      ids(),
      ref(901),
    )
    validate('CaptureEdit', { expected_revision: '6', change })
    const { drafts, then } = created(change)
    expect(drafts[0].value).toEqual({ name: 'Thin film', parent: ref(901) })
    const moved = applyRecordChange(snapshotAfter(drafts), then).specs.get(partId)!
    checkPartSpecDrafts(moved, drafts, { reference_drafts: [] })
    expect(moved.category).toEqual({ draft_id: id(61), kind: 'category' })
    expect(moved.parameters.map((item) => item.value)).toEqual(['10 kΩ'])
  })

  it('uses the batch’s drafts of the same records rather than drafting twins', () => {
    const film = record({
      draft_id: id(50),
      kind: 'category',
      value: { name: 'Thin film', parent: ref(901) },
    })
    const link = record({
      draft_id: id(52),
      kind: 'category_parameter',
      value: { category: { draft_id: id(50), kind: 'category' }, template: ref(903) },
    })
    const tolerance = template('7', { name: 'TOLERANCE' })
    const acme = record({ draft_id: id(53), kind: 'manufacturer', value: { name: 'Acme' } })
    const batch = batchWith([film, link, tolerance, acme])
    // Every draft exists, so only the Part's edit is sent.
    const moved = offerChange(
      batch,
      spec,
      partId,
      { field: 'category', name: 'Thin film', reason: null },
      ids(),
      ref(901),
    )
    expect(moved).toMatchObject({
      kind: 'record',
      operation: {
        reference: { draft_id: id(50), kind: 'category' },
        parameter_mappings: [
          {
            template_pk: '201',
            category_mapping: { draft_id: id(52), kind: 'category_parameter' },
          },
        ],
      },
    })
    const maker = offerChange(
      batch,
      spec,
      partId,
      { field: 'manufacturer', name: 'Acme', reason: null, number: 'A-1' },
      ids(),
    )
    expect(maker).toMatchObject({
      kind: 'record',
      operation: { company: { draft_id: id(53), kind: 'manufacturer' } },
    })
    // A template of the same name in another case is the same template; only its link is new.
    const parameter = created(
      offerChange(
        batch,
        spec,
        partId,
        { field: 'parameter', name: 'Tolerance', reason: null, value: '1%' },
        ids(),
      ),
    )
    expect(parameter.drafts.map((draft) => draft.kind)).toEqual(['category_parameter'])
    expect(parameter.then).toMatchObject({ operation: { template: { draft_id: id(51) } } })
    // Every create it sends passes the server's whole-set check.
    checkCatalogueDrafts(
      [...batch.catalogue_drafts, ...parameter.drafts],
      context,
      observations as never,
    )
  })

  it('a manufacturer chosen from a page whose maker has changed since is refused', () => {
    const { drafts, then } = created(
      offerChange(
        batchWith([]),
        spec,
        partId,
        { field: 'manufacturer', name: 'GCT', reason: null, number: 'R-10' },
        ids(),
      ),
    )
    const changed = { ...spec, manufacturer: { company: ref(909), mpn: 'R-11' } }
    const snapshot = snapshotAfter(drafts)
    snapshot.parts = [{ id: partId, choice: { mode: 'create', spec: changed } }]
    expect(() => applyRecordChange(snapshot, then as RecordChangeDto)).toThrow(
      'record_field_changed',
    )
  })

  it('says when a supplier draft holds a manufacturer’s name', () => {
    const batch = batchWith([], {
      reference_drafts: [{ draft_id: id(70), kind: 'company', value: { name: 'GCT' } }],
    })
    expect(manufacturerClash(batch, 'GCT')).toMatch(/already a new supplier/)
    expect(manufacturerClash(batch, 'Gct')).toBeUndefined()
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

/** What operators type into each field, spaces and commas included. */
const TYPED: { [F in DraftField]?: DraftText[F][] } = {
  name: ['Tolerance', ' Tol. ', 'Tolerance ', 'Tolerance band', ''],
  units: ['', '%', ' ppm', 'V'],
  choices: ['', '1, 5', '1,', ' 1 , 5 ,10', 'a, a'],
  checkbox: [true, false],
}
const FIELDS = Object.keys(TYPED) as DraftField[]

/**
 * A simulated server that applies a draft update as `applyCatalogueDraftChange` does
 * (`intake-server/src/capture/catalogue-drafts.service.ts`): `planCatalogueDraftUpdate` against the head,
 * a changed base refused as `catalogue_draft_changed`, the whole set checked with
 * `checkCatalogueDrafts` before writing, and a new version only when a value changes.
 */
function server(initial: CaptureCatalogueDraftRecordDto) {
  let head = initial
  let revision = Number(initial.version)
  return {
    read: () => head,
    update(update: CatalogueDraftUpdateDto): string | null {
      const plan = planCatalogueDraftUpdate(head.value, update)
      if ('changed' in plan) {
        return 'catalogue_draft_changed'
      }
      revision += 1
      if (!plan.write) {
        return null
      }
      const next = {
        ...head,
        value: plan.write,
        version: String(revision),
      } as CaptureCatalogueDraftRecordDto
      try {
        checkCatalogueDrafts([next], context, observations as never)
      } catch (error) {
        return (error as CatalogueDraftError).code
      }
      head = next
      return null
    },
  }
}

describe('draft editors sharing one draft', () => {
  it('never save over a value saved after they started, in any order of edits, keeps, takes and saves', () => {
    const seed = Number(process.env.DRAFT_EDITOR_SEED ?? 20261211)
    const random = generator(seed)
    const trace: unknown[] = []
    const counts = { refusedLocally: 0, conflicted: 0, kept: 0, taken: 0, accepted: 0 }
    try {
      const host = server(template('3', {}))
      const editors = [0, 1].map(() => ({ edits: NO_DRAFT_EDITS as DraftEdits }))
      for (let step = 0; step < 600; step += 1) {
        const editor = editors[random() < 0.5 ? 0 : 1]
        const saved = host.read()
        const batch = batchWith([saved])
        // The editor's render: edits the saved draft has caught up with are done.
        editor.edits = settledDraftEdits(editor.edits, saved)
        const shown = draftTextWith(saved, editor.edits)
        for (const field of FIELDS) {
          if (!Object.hasOwn(editor.edits.values, field)) {
            expect(shown[field], `seed ${seed} step ${step} ${field}`).toEqual(
              draftText(saved)[field],
            )
          }
        }
        const conflicts = draftConflicts(editor.edits, batch, saved)
        const roll = random()
        if (roll < 0.5) {
          const field = pick(random, FIELDS)
          const text = pick(random, TYPED[field] as unknown[]) as DraftText[DraftField]
          editor.edits = editDraft(editor.edits, saved, { [field]: text })
          // The editor always shows what was just typed, spaces included.
          expect(draftTextWith(saved, editor.edits)[field]).toEqual(text)
          trace.push({ step, type: field, text })
          continue
        }
        if (roll < 0.65 && conflicts.length) {
          const { field } = pick(random, conflicts)
          if (random() < 0.5) {
            editor.edits = keepDraftEdit(editor.edits, saved, field)
            counts.kept += 1
            expect(
              draftConflicts(editor.edits, batch, saved).map((item) => item.field),
            ).not.toContain(field)
          } else {
            editor.edits = takeSavedDraft(editor.edits, field)
            counts.taken += 1
            expect(draftTextWith(saved, editor.edits)[field]).toEqual(draftText(saved)[field])
          }
          trace.push({ step, resolve: field })
          continue
        }
        if (!Object.keys(editor.edits.bases).length) {
          continue
        }
        const result = draftEditChange(batch, saved, editor.edits)
        trace.push({ step, save: result })
        if (conflicts.length) {
          expect(result).toHaveProperty('problem')
          counts.conflicted += 1
        }
        if ('problem' in result) {
          counts.refusedLocally += 1
          continue
        }
        const change = result.change
        if (change.kind !== 'catalogue_draft' || change.op !== 'update') {
          throw new Error('expected an update')
        }
        // A save the model allows is never refused: its bases are what the server holds.
        expect(host.update(change.update), `seed ${seed} step ${step}`).toBeNull()
        counts.accepted += 1
        const after = host.read()
        for (const field of Object.keys(saved.value)) {
          const was = (saved.value as Record<string, unknown>)[field]
          const now = (after.value as Record<string, unknown>)[field]
          if (!sameValue(was, now)) {
            expect(
              Object.hasOwn(editor.edits.bases, field),
              `seed ${seed} step ${step} ${field}`,
            ).toBe(true)
          }
        }
        editor.edits = NO_DRAFT_EDITS
      }
      expect(counts.conflicted).toBeGreaterThan(1)
      expect(counts.kept).toBeGreaterThan(1)
      expect(counts.taken).toBeGreaterThan(1)
      expect(counts.accepted).toBeGreaterThan(5)
      expect(counts.refusedLocally).toBeGreaterThan(1)
    } catch (error) {
      console.error(`draft editor seed ${seed}: ${JSON.stringify(trace)}`)
      throw error
    }
  })
})

describe('a link to a draft', () => {
  const { records } = projectRecords({
    capture: catalogueBatch,
    processing: undefined,
    lotGroups: null,
    catalogueCreation: true,
    settings: DEFAULT_DECISION_SETTINGS,
  })

  it('opens that draft’s record in Review › Records, whatever its kind', () => {
    for (const [name, label] of [
      ['memory', 'Memory (new)'],
      ['grade', 'Grade (new)'],
      ['gradeLink', 'Grade in EPROM (new link)'],
      ['maker', 'SEEQ (new)'],
    ] as const) {
      const parsed = parseBatchRoute(draftHref(catalogueBatch, DRAFTS[name])!)
      const route = parsed.kind === 'route' ? parsed.route : null
      if (route?.tab !== 'review' || route.view !== 'records') {
        throw new Error('not a records route')
      }
      const type = route.recordType as Parameters<typeof recordForKey>[1]
      const ofType = records.filter((record) => record.type === type)
      expect(recordForKey(ofType, type, `${type}:${route.recordId}`)?.label).toBe(label)
    }
  })

  it('is none once the draft is retired, and a key no record has opens none', () => {
    expect(draftHref({ ...catalogueBatch, catalogue_drafts: [] }, DRAFTS.grade)).toBeUndefined()
    expect(recordForKey(records, 'category', null)).toBeNull()
    expect(recordForKey(records, 'category', 'category:999')).toBeNull()
  })
})

describe('what a picker’s choice stands for', () => {
  it('is the record read, or the batch’s draft, and nothing once neither is there', () => {
    const batch = catalogueBatch
    const read = batch.observations.find(({ mapping }) => mapping?.kind === 'parameter_template')!
    const chosen = chosenRecord(batch, 'parameter_template', read.id)!
    expect([existingPk(chosen), chosen]).toMatchObject([read.pk, { observation_id: read.id }])

    const draft = batch.catalogue_drafts.find(({ kind }) => kind === 'parameter_template')!
    const drafted = chosenRecord(batch, 'parameter_template', `draft:${draft.draft_id}`)!
    expect([existingPk(drafted), drafted]).toMatchObject(['', { draft_id: draft.draft_id }])

    expect(chosenRecord(batch, 'category', read.id)).toBeUndefined()
    expect(chosenRecord(batch, 'parameter_template', '')).toBeUndefined()
  })
})
