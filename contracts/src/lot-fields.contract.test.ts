import { check, fc } from '@invimport/test-kit/sequence'
import type { TSchema } from '@sinclair/typebox'
import { assert, describe, test } from 'vitest'
import {
  StageProposal,
  validate,
  type BatchMatchDto,
  type CaptureSnapshotDto,
  type ProcessingSnapshotDto,
} from './index.ts'
import { lotFields, type LotField, type LotFieldValue, type LotFieldsInput } from './lot-fields.ts'
import { valueOutcome } from './value-outcome.ts'

const context = '3c8d2e51-6e3b-4f9c-8d22-8b7c6d5e4f03'
const id = (n: number) => `3c8d2e51-6e3b-4f9c-8d22-${n.toString(16).padStart(12, '0')}`

const part = id(10)
const lot = id(110)
const otherLot = id(111)

const observation = (n: number, model: string, pk: string, label: string, mapping?: object) => ({
  id: id(n),
  model,
  pk,
  ...(mapping ? { mapping } : {}),
  target_context_id: context,
  label,
  observed_at: '2026-12-01T00:00:00.000Z',
})
const observations = [
  observation(901, 'category', '81', 'Regulators', { kind: 'category' }),
  observation(903, 'parameter_template', '201', 'Output voltage', {
    kind: 'parameter_template',
    model_type: 'part.part',
    enabled: true,
  }),
  observation(905, 'category_parameter', '301', 'Regulators · Output voltage', {
    kind: 'category_parameter',
    category_id: '81',
    template_id: '201',
  }),
  observation(909, 'company', '12', 'National Semiconductor', {
    kind: 'company',
    manufacturer: true,
    supplier: false,
  }),
  observation(911, 'part', '77', 'LM337T'),
  observation(912, 'part', '88', 'LM317T'),
]
const ref = (n: number) => {
  const found = observations.find((item) => item.id === id(n))!
  return { observation_id: found.id, target_context_id: context, model: found.model, pk: found.pk }
}

interface CaptureShape {
  lot?: object
  lots?: object[]
  choice?: object
  stock?: object
}

function capture(shape: CaptureShape = {}): CaptureSnapshotDto {
  const base = (lotId: string, extra: object = {}) => ({
    id: lotId,
    label: 'Regulator tube',
    revision: '1',
    contribution_key: id(410),
    part_subject_id: part,
    quantity: { mode: 'inherit' },
    location: { mode: 'inherit' },
    origin: 'agent',
    ...extra,
  })
  const value = {
    id: id(1),
    revision: '9',
    target_context_id: context,
    defaults: { quantity: { mode: 'unset' }, location: { mode: 'unset' } },
    parts: [
      { id: part, label: 'Regulator', revision: '1', choice: shape.choice ?? { mode: 'unset' } },
    ],
    lots: [base(lot, shape.lot), ...(shape.lots ?? []).map((extra) => base(otherLot, extra))],
    notes: [],
    observations,
    ...(shape.stock ? { stock: shape.stock } : {}),
  }
  return value as unknown as CaptureSnapshotDto
}

const photo = {
  kind: 'media_version',
  evidence_id: id(800),
  version_id: id(801),
  sha256: 'b'.repeat(64),
}
const photoRef = { kind: 'media_version', version_id: id(801) }
const datasheet = { kind: 'web_page', url: 'https://example.com/lm337.pdf', title: 'LM337' }
const observationSet = { kind: 'observation_set', lot_id: lot, version: '1' }

/** Each output is checked against its contract, so no fixture is one the server could not hold. */
function checked<T extends object>(value: T): T {
  validate('StageProposal', value)
  return value
}

const material = { prompt: 'Which part number is printed on the tube?', free_text: true }

const examineIdentity = (values: object) =>
  checked({
    schema_version: 'examine-identity/2',
    subject_id: lot,
    summary: 'Examine read the label.',
    sources: [photo],
    relies_on: { fields: ['identity'], sources: [photo, observationSet] },
    markings: [{ observation_id: id(500), text: ['LM317T'] }],
    candidates: [],
    ...values,
  })

const examineFacts = (values: object) =>
  checked({
    schema_version: 'examine-facts/1',
    subject_id: lot,
    summary: 'Examine read the stock details.',
    sources: [photo],
    relies_on: { fields: ['quantity'], sources: [photo, observationSet] },
    ...values,
  })

const researchIdentity = (values: object) =>
  checked({
    schema_version: 'research-identity/1',
    subject_id: lot,
    summary: 'Research identified the part.',
    sources: [photo, datasheet],
    relies_on: { fields: ['identity'], sources: [photo] },
    resolution: 'resolved',
    ...values,
  })

const research = (values: object, subject = lot) =>
  checked({
    schema_version: 'research/1',
    subject_id: subject,
    summary: 'Research read the datasheet.',
    sources: [photo, datasheet],
    relies_on: { fields: ['research'], sources: [photo] },
    ...values,
  })

const proposal = (n: number, value: object) => ({
  id: id(n),
  message_id: id(n + 1),
  value,
  currentness: { state: 'current' },
})
const job = (n: number, stage: string, proposals: object[]) => ({
  id: id(n),
  subject_id: lot,
  stage,
  state: 'ready',
  proposals,
  questions: [],
})
const processing = (jobs: object[]) =>
  ({ batch_id: id(1), jobs, pipeline: 'match' }) as unknown as ProcessingSnapshotDto

interface MatchShape {
  merged?: object[]
  state?: string
  settled?: boolean
  keys?: object[]
  identity?: object
  outcome?: object
  target?: object
  candidates?: object[]
}

const match = (shape: MatchShape = {}) =>
  ({
    batch_id: id(1),
    capture_revision: '9',
    pipeline: 'match',
    lots: [
      {
        lot_id: lot,
        identity: shape.identity ?? { kind: 'examine', proposal_id: id(600) },
        identity_revision: '2',
        state: shape.state ?? 'clear',
        generation: '2',
        settled_generation: shape.settled === false ? '1' : '2',
        keys: shape.keys ?? [],
        searchable: true,
        candidates: shape.candidates ?? [],
        waits: [],
        merged: shape.merged ?? [],
        ...(shape.outcome ? { outcome: shape.outcome } : {}),
        ...(shape.target ? { target: shape.target } : {}),
      },
    ],
    questions: [],
  }) as unknown as BatchMatchDto

/**
 * Publishing a lot's current facts record its quantity on an agent lot as the estimate, unless the
 * operator has edited the lot (`agents/tools/handlers.service.ts` → `recordLotEstimate`). A lot
 * the test gives an estimate keeps it.
 */
function recordEstimate(
  snapshot: CaptureSnapshotDto,
  processing: ProcessingSnapshotDto | undefined,
  lotId: string,
) {
  const formed = snapshot.lots.find((item) => item.id === lotId)
  if (
    !formed ||
    formed.origin !== 'agent' ||
    formed.operator_edited ||
    formed.retired ||
    'estimated_quantity' in formed
  ) {
    return snapshot
  }
  const facts = (processing?.jobs ?? [])
    .flatMap((item) => item.proposals)
    .find(
      (item) =>
        item.currentness?.state === 'current' &&
        item.value.schema_version === 'examine-facts/1' &&
        item.value.subject_id === lotId,
    )?.value as { quantity?: { value?: string } } | undefined
  const value = facts?.quantity?.value
  if (value === undefined) {
    return snapshot
  }
  const recorded = structuredClone(snapshot)
  const target = recorded.lots.find((item) => item.id === lotId)
  Object.assign(target ?? {}, { estimated_quantity: value })
  return recorded
}

function fields(input: Partial<LotFieldsInput>, lotId = lot) {
  const snapshot = recordEstimate(input.capture ?? capture(), input.processing, lotId)
  return lotFields(
    { processing: undefined, mediaKinds: new Map(), ...input, capture: snapshot },
    lotId,
  )
}

const byKey = (all: readonly LotField[], key: string) => {
  const found = all.find((item) => item.key === key)
  assert.ok(found, `no ${key} field`)
  return found
}

const examineJob = (...proposals: object[]) => job(700, 'examine', proposals)
const researchJob = (...proposals: object[]) => job(701, 'research', proposals)

const PROVISIONAL = {
  low_confidence: 'provisional' as const,
  important_fields: ['quantity' as const],
}
const HOLDING = { low_confidence: 'holding' as const, important_fields: ['quantity' as const] }

const twoCandidates = examineIdentity({
  candidates: [
    {
      mpn: 'LM317T',
      manufacturer: 'Texas Instruments',
      confidence: 'high',
      sources: [photoRef],
      reason: 'Printed on the tube.',
    },
    { mpn: 'LM317', manufacturer: 'ON Semi', confidence: 'low', sources: [photoRef] },
  ],
  maker: {
    name: 'National Semiconductor',
    method: 'logo',
    confidence: 'medium',
    sources: [photoRef],
  },
  questions: { mpn: material },
})

const merged = (mpn: string | null, manufacturer: string | null, stage = 'examine', from = 600) => [
  ...(mpn ? [{ field: 'mpn', value: mpn, stage, proposal_id: id(from) }] : []),
  ...(manufacturer
    ? [{ field: 'manufacturer', value: manufacturer, stage, proposal_id: id(from) }]
    : []),
]

describe('identity', () => {
  test('before Match merges, Examine’s identity is read as Review reads it: the maker first', () => {
    const all = fields({ processing: processing([examineJob(proposal(600, twoCandidates))]) })
    const mpn = byKey(all, 'mpn')
    const maker = byKey(all, 'manufacturer')
    assert.strictEqual(mpn.value, 'LM317T')
    assert.strictEqual(mpn.confidence, 'high')
    assert.strictEqual(maker.value, 'National Semiconductor')
    assert.strictEqual(maker.path, 'examine-identity/2:maker')
    assert.isTrue(mpn.asks)
    assert.deepEqual(mpn.question, material)
    // The other candidates, each with its level, sources and reason; repeats are listed once.
    // Ranked candidates are not alternatives, so they never make the value conflict.
    assert.deepEqual(
      mpn.candidates?.map((item) => [item.value, item.confidence]),
      [['LM317', 'low']],
    )
    assert.deepEqual(
      maker.candidates?.map((item) => item.value),
      ['Texas Instruments', 'ON Semi'],
    )
    assert.deepEqual(mpn.alternatives, [])
    assert.isFalse(mpn.conflict)
    // Match hasn't searched with it yet.
    assert.deepEqual(mpn.notImportable, ['unsearched'])
    assert.isFalse(mpn.operator)
  })

  test('once Match searched the pair, the identity can be imported as given', () => {
    const all = fields({
      processing: processing([examineJob(proposal(600, twoCandidates))]),
      match: match({
        merged: merged('LM317T', 'National Semiconductor'),
        keys: [{ kind: 'mpn', mpn: 'LM317T', manufacturer: 'National Semiconductor' }],
      }),
    })
    assert.deepEqual(byKey(all, 'mpn').notImportable, [])
    assert.deepEqual(byKey(all, 'manufacturer').notImportable, [])
    assert.strictEqual(valueOutcome(byKey(all, 'mpn'), PROVISIONAL).used, 'accepted')
  })

  test('a pair taken from two candidates that Match never searched together is not importable', () => {
    const all = fields({
      processing: processing([examineJob(proposal(600, twoCandidates))]),
      match: match({
        merged: merged('LM317T', 'National Semiconductor'),
        keys: [
          { kind: 'mpn', mpn: 'LM317T', manufacturer: 'Texas Instruments' },
          { kind: 'mpn', mpn: 'LM317', manufacturer: 'National Semiconductor' },
        ],
      }),
    })
    assert.deepEqual(byKey(all, 'mpn').notImportable, ['unsearched'])
    assert.deepEqual(valueOutcome(byKey(all, 'mpn'), PROVISIONAL).reasons, ['unsearched'])
  })

  test('a Research MPN after a search by NSN alone is not importable until searched with', () => {
    const amendment = researchIdentity({
      mpn: 'LM317T',
      mpn_evidence: { confidence: 'high', sources: [datasheet] },
      manufacturer: 'National Semiconductor',
      manufacturer_evidence: { confidence: 'high', sources: [datasheet] },
    })
    const jobs = processing([
      examineJob(proposal(600, examineIdentity({}))),
      researchJob(proposal(620, amendment)),
    ])
    const researched = merged('LM317T', 'National Semiconductor', 'research', 620)
    const bySearch = (keys: object[]) =>
      byKey(fields({ processing: jobs, match: match({ merged: researched, keys }) }), 'mpn')
    const nsnOnly = bySearch([{ kind: 'nsn', nsn: '5961-01-123-4567' }])
    assert.deepEqual(nsnOnly.notImportable, ['unsearched'])
    assert.strictEqual(nsnOnly.path, 'research-identity/1:mpn_evidence')
    assert.isFalse(nsnOnly.asks)
    // A weak search by the MPN alone didn't search the pair.
    const weak = bySearch([{ kind: 'mpn', mpn: 'LM317T' }])
    assert.deepEqual(weak.notImportable, ['unsearched'])
    const searched = bySearch([
      { kind: 'mpn', mpn: 'LM317T', manufacturer: 'National Semiconductor Corp.' },
    ])
    assert.deepEqual(searched.notImportable, [])
  })

  test('a searched pair whose manufacturer names no catalogue company is not importable', () => {
    const jobs = processing([examineJob(proposal(600, twoCandidates))])
    const pair = (manufacturer: string) =>
      fields({
        processing: jobs,
        match: match({
          merged: merged('LM317T', manufacturer),
          keys: [{ kind: 'mpn', mpn: 'LM317T', manufacturer }],
        }),
      })
    const unknown = pair('Acme Regulators')
    for (const key of ['mpn', 'manufacturer']) {
      assert.deepEqual(byKey(unknown, key).notImportable, ['edit_refuses'], key)
      assert.strictEqual(valueOutcome(byKey(unknown, key), PROVISIONAL).used, 'provisional')
    }
    const known = pair('National Semiconductor')
    assert.deepEqual(byKey(known, 'mpn').notImportable, [])
  })

  test.each([
    { order: 'the lot first', first: lot },
    { order: 'the sibling first', first: otherLot },
  ])('on a shared draft Part each lot reads its own identity, with $order', ({ first }) => {
    const amendment = researchIdentity({
      mpn: 'LM337T',
      mpn_evidence: { confidence: 'high', sources: [datasheet] },
      manufacturer: 'National Semiconductor',
      manufacturer_evidence: { confidence: 'high', sources: [datasheet] },
    })
    const jobs = processing([
      examineJob(proposal(600, examineIdentity({})), proposal(602, examineIdentity({}))),
      researchJob(proposal(620, amendment)),
    ])
    const settled = (lotId: string, mpn: string, stage: string, from: number) => ({
      ...match().lots[0],
      lot_id: lotId,
      merged: merged(mpn, 'National Semiconductor', stage, from),
      keys: [{ kind: 'mpn', mpn, manufacturer: 'National Semiconductor' }],
    })
    const own = settled(lot, 'LM337T', 'research', 620)
    const sibling = settled(otherLot, 'LM317T', 'examine', 602)
    const lots = first === lot ? [own, sibling] : [sibling, own]
    const spec = {
      name: 'Regulator',
      category: ref(901),
      parameters: [],
      manufacturer: null,
      supplier: null,
      tags: [],
    }
    const input = {
      processing: jobs,
      capture: capture({ choice: { mode: 'create', spec }, lots: [{}] }),
      match: { ...match(), lots } as unknown as BatchMatchDto,
    }
    const mpn = byKey(fields(input), 'mpn')
    assert.strictEqual(mpn.value, 'LM337T')
    assert.deepEqual(mpn.notImportable, ['shared_draft'])
    assert.strictEqual(valueOutcome(mpn, PROVISIONAL).used, 'provisional')
    assert.strictEqual(byKey(fields(input, otherLot), 'mpn').value, 'LM317T')
  })

  test('every Examine candidate and maker keeps its level, whatever gives the pick', () => {
    const typed = examineIdentity({
      candidates: [
        { type: 'Voltage regulator', confidence: 'medium', sources: [photoRef] },
        { mpn: 'LM317T', confidence: 'high', sources: [photoRef] },
      ],
      maker: {
        name: 'National Semiconductor',
        method: 'logo',
        confidence: 'low',
        sources: [photoRef],
      },
    })
    const all = fields({ processing: processing([examineJob(proposal(600, typed))]) })
    const others = all.filter((field) => field.field === 'other')
    assert.lengthOf(others, 1)
    const [shown] = others
    assert.strictEqual(shown.text, 'Voltage regulator')
    assert.strictEqual(shown.confidence, 'medium')
    assert.strictEqual(shown.shownOnly, 'no_import_target')
    assert.strictEqual(valueOutcome(shown, HOLDING).used, 'shown')
    // The MPN candidate is selected, and the maker is the manufacturer: neither is repeated.
    assert.strictEqual(byKey(all, 'mpn').value, 'LM317T')
    assert.strictEqual(byKey(all, 'manufacturer').value, 'National Semiconductor')
  })

  test('an amendment’s levels stay placed once Research’s catalogue choice gives the pick', () => {
    const amendment = researchIdentity({
      mpn: 'LM317T',
      mpn_evidence: { confidence: 'medium', sources: [datasheet] },
      manufacturer: 'National Semiconductor',
      manufacturer_evidence: { confidence: 'low', sources: [datasheet] },
    })
    const catalogue = research({
      manufacturer: {
        company: {
          choice: 'existing',
          reference: ref(909),
          sources: [datasheet],
          confidence: 'high',
        },
        mpn: 'LM337T',
        sources: [datasheet],
        confidence: 'high',
      },
    })
    const all = fields({
      processing: processing([
        examineJob(proposal(600, examineIdentity({}))),
        researchJob(proposal(620, amendment), proposal(720, catalogue)),
      ]),
      match: match({ merged: merged('LM317T', 'National Semiconductor', 'research', 620) }),
    })
    assert.strictEqual(byKey(all, 'mpn').value, 'LM337T')
    const others = all.filter((field) => field.field === 'other')
    assert.sameDeepMembers(
      others.map((field) => [field.path, field.confidence]),
      [
        ['research-identity/1:mpn_evidence', 'medium'],
        ['research-identity/1:manufacturer_evidence', 'low'],
      ],
    )
    for (const other of others) {
      assert.strictEqual(valueOutcome(other, HOLDING).used, 'shown')
      assert.isFalse(valueOutcome(other, HOLDING).asked)
    }
  })

  test('two amendments with the same alias at one level each show it once', () => {
    const amendment = () =>
      researchIdentity({
        resolution: 'unresolved',
        aliases: [{ value: 'LM337', kind: 'mpn', sources: [datasheet], confidence: 'medium' }],
      })
    const all = fields({
      processing: processing([
        examineJob(proposal(600, examineIdentity({}))),
        researchJob(proposal(620, amendment()), proposal(622, amendment())),
      ]),
    })
    assert.lengthOf(
      all.filter((field) => field.field === 'alias'),
      2,
    )
    assert.deepEqual(
      all.filter((field) => field.field === 'other'),
      [],
    )
  })

  test('a lower-ranked candidate is listed, not a conflict, so a searched High pick is accepted', () => {
    const all = fields({
      processing: processing([examineJob(proposal(600, twoCandidates))]),
      match: match({
        merged: merged('LM317T', 'National Semiconductor'),
        keys: [{ kind: 'mpn', mpn: 'LM317T', manufacturer: 'National Semiconductor' }],
      }),
    })
    const mpn = byKey(all, 'mpn')
    assert.deepEqual(
      mpn.candidates?.map((item) => item.value),
      ['LM317'],
    )
    assert.isFalse(mpn.conflict)
    assert.strictEqual(valueOutcome(mpn, PROVISIONAL).used, 'accepted')
  })

  test('a candidate repeating the pick at its level keeps its own sources and reason', () => {
    const repeated = examineIdentity({
      candidates: [
        {
          mpn: 'LM317T',
          manufacturer: 'Texas Instruments',
          confidence: 'high',
          sources: [photoRef],
        },
        { mpn: 'LM317T', confidence: 'high', sources: [photoRef], reason: 'On the reel.' },
      ],
    })
    const all = fields({ processing: processing([examineJob(proposal(600, repeated))]) })
    assert.strictEqual(byKey(all, 'mpn').origin, `${id(600)}#/candidates/0`)
    assert.strictEqual(byKey(all, 'manufacturer').origin, `${id(600)}#/candidates/0`)
    const others = all.filter((field) => field.field === 'other')
    assert.deepEqual(
      others.map((field) => [field.origin, field.sources, field.reason]),
      [[`${id(600)}#/candidates/1`, 1, 'On the reel.']],
    )
  })

  test('two candidates naming one MPN at different levels each keep their level', () => {
    const twice = examineIdentity({
      candidates: [
        {
          mpn: 'LM317T',
          manufacturer: 'Texas Instruments',
          confidence: 'high',
          sources: [photoRef],
        },
        { mpn: 'LM317T', confidence: 'low', sources: [photoRef] },
        { mpn: 'LM338', confidence: 'high', sources: [photoRef] },
      ],
    })
    const all = fields({ processing: processing([examineJob(proposal(600, twice))]) })
    // The first candidate gives both fields; the third is a ranked candidate, not taken by them.
    assert.strictEqual(byKey(all, 'mpn').value, 'LM317T')
    assert.deepEqual(
      byKey(all, 'mpn').candidates?.map((item) => item.value),
      ['LM338'],
    )
    const others = all.filter((field) => field.field === 'other')
    assert.deepEqual(
      others.map((field) => [field.text, field.confidence]),
      [['LM317T', 'low']],
    )
  })

  test('a manufacturer with no MPN has no pair to search, so is not unsearched', () => {
    const makerOnly = examineIdentity({
      maker: {
        name: 'National Semiconductor',
        method: 'logo',
        confidence: 'high',
        sources: [photoRef],
      },
    })
    const maker = byKey(
      fields({ processing: processing([examineJob(proposal(600, makerOnly))]) }),
      'manufacturer',
    )
    assert.deepEqual(maker.notImportable, [])
    assert.isUndefined(maker.shownOnly, 'Match has not settled yet')
  })

  test('a search requested and not yet settled covers nothing', () => {
    const all = fields({
      processing: processing([examineJob(proposal(600, twoCandidates))]),
      match: match({
        merged: merged('LM317T', 'National Semiconductor'),
        state: 'searching',
        settled: false,
        keys: [{ kind: 'mpn', mpn: 'LM317T', manufacturer: 'National Semiconductor' }],
      }),
    })
    assert.deepEqual(byKey(all, 'mpn').notImportable, ['unsearched'])
  })

  test('Research’s catalogue choice is the MPN when it applies, and then does not ask', () => {
    const output = research({
      manufacturer: {
        company: {
          choice: 'existing',
          reference: ref(909),
          sources: [datasheet],
          confidence: 'high',
        },
        mpn: 'LM337T',
        sources: [datasheet],
        confidence: 'high',
        alternatives: [{ value: 'LM337', sources: [datasheet], confidence: 'low' }],
      },
    })
    const all = fields({
      processing: processing([
        examineJob(proposal(600, twoCandidates)),
        researchJob(proposal(720, output)),
      ]),
      match: match({ merged: merged('LM317T', 'National Semiconductor') }),
    })
    const mpn = byKey(all, 'mpn')
    assert.strictEqual(mpn.value, 'LM337T')
    assert.strictEqual(mpn.step, 'research')
    assert.strictEqual(mpn.path, 'research/1:manufacturer')
    assert.isFalse(mpn.asks)
    assert.isTrue(mpn.conflict, 'Examine’s replaced MPN is an earlier value in conflict')
    // Research's alternative; Examine's candidates stay listed with their levels.
    assert.deepEqual(
      mpn.alternatives.map((item) => item.value),
      ['LM337'],
    )
    assert.deepEqual(
      mpn.candidates?.map((item) => item.value),
      ['LM317T', 'LM317'],
    )
    const maker = byKey(all, 'manufacturer')
    assert.strictEqual(maker.value, 'National Semiconductor')
    assert.strictEqual(maker.path, 'research/1:manufacturer.company')
    assert.isFalse(all.some((item) => item.key === 'research_mpn'))
  })

  test('an MPN Examine could not determine asks, and is held until Match settles', () => {
    const identity = examineIdentity({
      maker: {
        name: 'National Semiconductor',
        method: 'logo',
        confidence: 'high',
        sources: [photoRef],
      },
      undetermined: { mpn: { why: 'The marking is worn away.' } },
      questions: { mpn: material },
    })
    const jobs = processing([examineJob(proposal(600, identity))])
    const before = byKey(fields({ processing: jobs }), 'mpn')
    assert.isFalse(before.determined)
    assert.strictEqual(before.why, 'The marking is worn away.')
    assert.isNull(before.value)
    assert.deepEqual(valueOutcome(before, PROVISIONAL), {
      used: 'held',
      from: 'agent',
      reasons: [],
      holds: { stages: true, approval: true },
      asked: true,
    })
    // Match settles with the manufacturer alone: nothing can import either, and the line stays.
    const after = fields({
      processing: jobs,
      match: match({ merged: merged(null, 'National Semiconductor') }),
    })
    assert.strictEqual(byKey(after, 'mpn').shownOnly, 'identity_incomplete')
    assert.deepEqual(valueOutcome(byKey(after, 'mpn'), PROVISIONAL), {
      used: 'blank',
      from: 'agent',
      reasons: [],
      asked: true,
    })
    const maker = byKey(after, 'manufacturer')
    assert.strictEqual(maker.shownOnly, 'identity_incomplete')
    assert.strictEqual(valueOutcome(maker, HOLDING).used, 'shown')
  })

  test('a Low MPN held by the setting stops holding once Match settles with no manufacturer', () => {
    const identity = examineIdentity({
      candidates: [{ mpn: 'LM317T', confidence: 'low', sources: [photoRef] }],
      undetermined: { manufacturer: { why: 'No logo or name.' } },
      questions: { mpn: material, manufacturer: material },
    })
    const jobs = processing([examineJob(proposal(600, identity))])
    assert.strictEqual(
      valueOutcome(byKey(fields({ processing: jobs }), 'mpn'), HOLDING).used,
      'held',
    )
    const settled = fields({ processing: jobs, match: match({ merged: merged('LM317T', null) }) })
    for (const key of ['mpn', 'manufacturer']) {
      const outcome = valueOutcome(byKey(settled, key), HOLDING)
      assert.notStrictEqual(outcome.used, 'held', key)
      assert.notStrictEqual(outcome.used, 'provisional', key)
      assert.isTrue(outcome.asked, key)
    }
  })

  test('a Match decision, an operator identity or the Part’s own MPN is the operator’s', () => {
    const jobs = processing([examineJob(proposal(600, twoCandidates))])
    const decided = match({
      merged: merged('LM317T', 'National Semiconductor'),
      state: 'decided',
      outcome: {
        schema_version: 'bench-intake-match-outcome/1',
        lot_id: lot,
        revision: '1',
        basis: { kind: 'decision', decision: 'new_part' },
        research: { stage: 'research', mode: 'full' },
        images: { stage: 'images', mode: 'full' },
      },
    })
    assert.isTrue(byKey(fields({ processing: jobs, match: decided }), 'mpn').operator)
    const spec = {
      name: 'Regulator',
      category: ref(901),
      parameters: [],
      manufacturer: { company: ref(909), mpn: 'LM317T' },
      supplier: null,
      tags: [],
    }
    const own = fields({
      processing: jobs,
      capture: capture({ choice: { mode: 'create', spec } }),
      match: match({ merged: merged('LM317T', 'National Semiconductor') }),
    })
    assert.isTrue(byKey(own, 'mpn').operator)
    assert.isTrue(byKey(own, 'manufacturer').operator)
  })
})

describe('facts', () => {
  const facts = examineFacts({
    quantity: {
      value: '50',
      basis: 'Estimated from how full the bag is.',
      confidence: 'low',
      sources: [photoRef],
      alternatives: [{ value: '100', confidence: 'medium', sources: [photoRef] }],
      question: { prompt: 'How many resistors are in the bag?', free_text: true },
    },
    packaging: {
      value: { kind: 'tube', seal: 'opened' },
      confidence: 'high',
      sources: [photoRef],
      alternatives: [
        { value: { kind: 'bag', seal: 'unknown' }, confidence: 'low', sources: [photoRef] },
      ],
    },
    date_code: { value: '8'.repeat(120), confidence: 'high', sources: [photoRef] },
    condition: {
      value: 'scuffed',
      confidence: 'medium',
      alternatives: [{ value: 'new', confidence: 'low', sources: [photoRef] }],
    },
  })
  const jobs = processing([examineJob(proposal(640, facts))])

  test('a fact Review’s Confirm mapping drops gets no field, and its level is shown only', () => {
    const blank = examineFacts({
      date_code: { value: ' ', confidence: 'high', sources: [photoRef] },
      packaging: {
        value: { kind: 'Cut\ttape', seal: 'sealed' },
        confidence: 'low',
        sources: [photoRef],
      },
      condition: {
        value: 'new',
        confidence: 'high',
        sources: [photoRef],
        alternatives: [{ value: ' ', confidence: 'low', sources: [photoRef] }],
      },
    })
    const all = fields({ processing: processing([examineJob(proposal(640, blank))]) })
    assert.isFalse(all.some((field) => field.key === 'date_code' || field.key === 'packaging'))
    assert.deepEqual(byKey(all, 'condition').alternatives, [])
    const others = all.filter((field) => field.field === 'other')
    assert.sameMembers(
      others.map((field) => field.origin),
      [`${id(640)}#/date_code`, `${id(640)}#/packaging`, `${id(640)}#/condition/alternatives/0`],
    )
    for (const other of others) {
      assert.strictEqual(valueOutcome(other, HOLDING).used, 'shown')
      assert.isFalse(valueOutcome(other, HOLDING).asked)
    }
  })

  test('each fact holds its typed value and alternatives, and every one asks', () => {
    const all = fields({ processing: jobs })
    const packaging = byKey(all, 'packaging')
    assert.deepEqual(packaging.value, { kind: 'tube', seal: 'opened' })
    assert.deepEqual(packaging.alternatives[0].value, { kind: 'bag', seal: 'unknown' })
    assert.strictEqual(packaging.path, 'examine-facts/1:packaging')
    assert.strictEqual(packaging.alternatives[0].path, 'examine-facts/1:packaging.alternatives[]')
    for (const key of ['quantity', 'packaging', 'date_code', 'condition']) {
      assert.isTrue(byKey(all, key).asks, key)
    }
    const quantity = byKey(all, 'quantity')
    assert.isTrue(quantity.conflict)
    assert.strictEqual(quantity.question?.prompt, 'How many resistors are in the bag?')
  })

  test('the import mappings Review’s Confirm uses decide what can be imported as given', () => {
    const all = fields({ processing: jobs })
    const dateCode = byKey(all, 'date_code')
    assert.isFalse(dateCode.editable, 'longer than a stock batch')
    assert.deepEqual(dateCode.notImportable, ['edit_refuses'])
    assert.deepEqual(valueOutcome(dateCode, PROVISIONAL).reasons, ['edit_refuses'])
    const condition = byKey(all, 'condition')
    assert.isFalse(condition.editable, 'scuffed names no condition')
    assert.isTrue(condition.alternatives[0].editable, 'new does')
    assert.strictEqual(condition.alternatives[0].text, 'Unopened', 'shown as the status it maps to')
    assert.isTrue(byKey(all, 'packaging').editable)
  })

  test('a field Examine could not determine keeps why and its question', () => {
    const undetermined = examineFacts({
      quantity: { determined: false, why: 'The bag is opaque.', question: material },
    })
    const quantity = byKey(
      fields({ processing: processing([examineJob(proposal(640, undetermined))]) }),
      'quantity',
    )
    assert.isFalse(quantity.determined)
    assert.strictEqual(quantity.why, 'The bag is opaque.')
    assert.deepEqual(quantity.question, material)
    assert.strictEqual(valueOutcome(quantity, PROVISIONAL).used, 'held')
  })

  test('the operator’s quantity is theirs, whatever Examine gave', () => {
    const own = fields({
      processing: jobs,
      capture: capture({ lot: { quantity: { mode: 'set', value: '100' } } }),
    })
    assert.isTrue(byKey(own, 'quantity').operator)
    assert.isFalse(byKey(fields({ processing: jobs }), 'quantity').operator)
  })

  test.each([
    {
      how: 'set on the lot',
      stock: { lots: [{ lot_id: lot, batch: { mode: 'set', value: '8231' } }] },
      operator: true,
    },
    {
      how: 'cleared on the lot',
      stock: { lots: [{ lot_id: lot, batch: { mode: 'clear' } }] },
      operator: true,
    },
    {
      how: 'unknown on the lot',
      stock: { lots: [{ lot_id: lot, batch: { mode: 'unknown' } }] },
      operator: true,
    },
    {
      how: 'inherited from a set default',
      stock: { defaults: { batch: { mode: 'set', value: '7701' } } },
      operator: true,
    },
    { how: 'inherited from an unset default', stock: { defaults: {} }, operator: false },
  ])('a date code $how: the operator’s is $operator', ({ stock, operator }) => {
    const value = { defaults: {}, lots: [], ...stock }
    validate('CaptureStockDetails', value)
    const all = fields({ processing: jobs, capture: capture({ stock: value }) })
    assert.strictEqual(byKey(all, 'date_code').operator, operator)
    // Rule 1 wins over every agent value.
    assert.strictEqual(
      valueOutcome(byKey(all, 'date_code'), HOLDING).used,
      operator ? 'accepted' : 'provisional',
    )
  })

  test.each([
    { field: 'packaging', selection: { mode: 'set', value: { kind: 'reel' } } },
    { field: 'packaging', selection: { mode: 'clear' } },
    { field: 'packaging', selection: { mode: 'unknown' } },
    { field: 'condition', selection: { mode: 'set', value: 'ok' } },
    { field: 'condition', selection: { mode: 'clear' } },
    { field: 'condition', selection: { mode: 'unknown' } },
  ])('$field $selection.mode on the lot is the operator’s', ({ field, selection }) => {
    const stock = { defaults: {}, lots: [{ lot_id: lot, [field]: selection }] }
    validate('CaptureStockDetails', stock)
    const all = fields({ processing: jobs, capture: capture({ stock }) })
    assert.isTrue(byKey(all, field).operator)
    assert.strictEqual(valueOutcome(byKey(all, field), HOLDING).used, 'accepted')
  })

  test('packaging inherited from a set default is the operator’s', () => {
    const stock = { defaults: { packaging: { mode: 'set', value: { kind: 'tray' } } }, lots: [] }
    validate('CaptureStockDetails', stock)
    const all = fields({ processing: jobs, capture: capture({ stock }) })
    assert.isTrue(byKey(all, 'packaging').operator)
    assert.isFalse(byKey(all, 'condition').operator, 'condition has no batch default')
  })

  test('a Low quantity of 50 is provisional and asked by default, held and asked under hold', () => {
    const quantity = byKey(fields({ processing: jobs }), 'quantity')
    assert.deepEqual(valueOutcome(quantity, PROVISIONAL), {
      used: 'provisional',
      from: 'agent',
      reasons: ['low', 'conflict'],
      asked: true,
    })
    assert.deepEqual(valueOutcome(quantity, HOLDING), {
      used: 'held',
      from: 'agent',
      reasons: [],
      holds: { stages: false, approval: true },
      asked: true,
    })
  })

  test('a quantity Review withdrew is shown only, never placed, asked or held', () => {
    // The operator edited the lot, so the newer facts' 50 was never recorded over the estimate 10.
    const all = fields({
      processing: jobs,
      capture: capture({ lot: { estimated_quantity: '10' } }),
    })
    assert.isFalse(all.some((field) => field.key === 'quantity'))
    const quantity = all.find((field) => field.origin === `${id(640)}#/quantity`)
    assert.strictEqual(quantity?.field, 'other')
    assert.strictEqual(valueOutcome(quantity!, HOLDING).used, 'shown')
  })

  test.each([
    { maker: 'an agent', origin: 'agent', fallback: 'set', given: false },
    { maker: 'the operator', origin: undefined, fallback: 'set', given: true },
    { maker: 'the operator', origin: undefined, fallback: 'unset', given: false },
  ] as const)(
    'a lot $maker made, inheriting a $fallback default: the operator gave it is $given',
    ({ origin, fallback, given }) => {
      const snapshot = capture({ lot: { origin } })
      snapshot.defaults.quantity =
        fallback === 'set' ? { mode: 'set', value: '25' } : { mode: 'unset' }
      const all = fields({ processing: jobs, capture: snapshot })
      if (origin === undefined && !given) {
        // Review never takes Examine's estimate for an operator lot, so there is no value to place.
        assert.isFalse(all.some((field) => field.key === 'quantity'))
        return
      }
      const quantity = byKey(all, 'quantity')
      assert.strictEqual(quantity.operator, given)
      assert.strictEqual(valueOutcome(quantity, HOLDING).used, given ? 'accepted' : 'held')
      assert.strictEqual(valueOutcome(quantity, HOLDING).asked, !given)
    },
  )
})

describe('tags', () => {
  const facts = examineFacts({
    nos_signals: { value: ['factory seal'], confidence: 'high', sources: [photoRef] },
  })
  const identity = examineIdentity({
    nsn: { value: '5961-01-123-4567', confidence: 'high', sources: [photoRef] },
  })
  const jobs = processing([examineJob(proposal(600, identity), proposal(640, facts))])

  test('NOS signals and the NSN are suggestions at every level, never the operator’s or asked', () => {
    const all = fields({ processing: jobs })
    const nos = byKey(all, 'nos')
    assert.strictEqual(nos.shownOnly, 'agent_tag')
    assert.deepEqual(nos.tag, { tag: 'NOS', present: false })
    assert.isFalse(nos.asks)
    assert.deepEqual(byKey(all, 'nsn').tag, { tag: 'nsn:5961-01-123-4567', present: false })
    assert.strictEqual(valueOutcome(nos, HOLDING).used, 'shown')
  })

  test('NOS conflicts only when an alternative lists other signals, as Review compares them', () => {
    const nosWith = (alternative: string[]) =>
      byKey(
        fields({
          processing: processing([
            examineJob(
              proposal(
                640,
                examineFacts({
                  nos_signals: {
                    value: ['factory seal'],
                    confidence: 'high',
                    sources: [photoRef],
                    alternatives: [{ value: alternative, confidence: 'low', sources: [photoRef] }],
                  },
                }),
              ),
            ),
          ]),
        }),
        'nos',
      )
    assert.isFalse(nosWith(['factory seal']).conflict)
    assert.isTrue(nosWith(['date code 1987']).conflict)
  })

  test('the operator’s tag selection leaves the suggestions, marking a tag the lot holds', () => {
    const stock = { defaults: {}, lots: [{ lot_id: lot, tags: { mode: 'set', value: ['nos'] } }] }
    validate('CaptureStockDetails', stock)
    const all = fields({ processing: jobs, capture: capture({ stock }) })
    assert.deepEqual(byKey(all, 'nos').tag, { tag: 'NOS', present: true })
    assert.isFalse(byKey(all, 'nos').operator)
    assert.deepEqual(byKey(all, 'nsn').tag?.present, false)
  })
})

describe('Research', () => {
  const output = research({
    name: { text: 'LM337T regulator', sources: [datasheet], confidence: 'high' },
    type: { text: 'Linear regulator', sources: [datasheet], confidence: 'low' },
    description: {
      text: 'Adjustable negative regulator',
      sources: [datasheet],
      confidence: 'medium',
      alternatives: [{ value: 'Negative regulator', sources: [datasheet], confidence: 'low' }],
    },
    category: { choice: 'existing', reference: ref(901), sources: [datasheet], confidence: 'high' },
    parameters: [
      {
        name: 'Output voltage',
        value: '-1.2 V',
        template: ref(903),
        category_mapping: ref(905),
        sources: [datasheet],
        confidence: 'high',
      },
      {
        name: 'Dropout',
        value: '2 V',
        template: null,
        category_mapping: null,
        sources: [datasheet],
        confidence: 'high',
      },
    ],
    datasheet: { url: datasheet.url, sources: [datasheet] },
  })
  const jobs = processing([researchJob(proposal(720, output))])

  test('a value with an import target is Review’s candidate; one without is shown only', () => {
    const all = fields({ processing: jobs })
    for (const key of ['name', 'description', 'category', 'parameter:template:201']) {
      const field = byKey(all, key)
      assert.isUndefined(field.shownOnly, key)
      assert.isFalse(field.asks, key)
      assert.strictEqual(field.step, 'research', key)
    }
    assert.strictEqual(byKey(all, 'type').shownOnly, 'no_import_target')
    assert.strictEqual(byKey(all, 'parameter:index:1').shownOnly, 'no_import_target')
    // The datasheet has no level, so it gets no field.
    assert.isFalse(all.some((item) => item.path.includes('datasheet')))
    // A Low value Research gives is provisional and never asked.
    assert.deepEqual(valueOutcome(byKey(all, 'description'), HOLDING), {
      used: 'provisional',
      from: 'agent',
      reasons: ['medium', 'conflict'],
      asked: false,
    })
    assert.strictEqual(valueOutcome(byKey(all, 'type'), HOLDING).used, 'shown')
  })

  test.each([
    { confidence: 'high', used: 'accepted' },
    { confidence: 'medium', used: 'provisional' },
    { confidence: 'low', used: 'provisional' },
  ] as const)('a $confidence name is $used, and never asked', ({ confidence, used }) => {
    const named = research({ name: { text: 'LM337T', sources: [datasheet], confidence } })
    const name = byKey(
      fields({ processing: processing([researchJob(proposal(720, named))]) }),
      'name',
    )
    for (const settings of [PROVISIONAL, HOLDING]) {
      const outcome = valueOutcome(name, settings)
      assert.strictEqual(outcome.used, used)
      assert.isFalse(outcome.asked)
    }
  })

  test('a category proposed new has no import target', () => {
    const proposed = research({
      category: {
        choice: 'proposed_new',
        name: 'Negative regulators',
        reason: 'None fits.',
        sources: [datasheet],
        confidence: 'high',
      },
    })
    const all = fields({ processing: processing([researchJob(proposal(720, proposed))]) })
    assert.strictEqual(byKey(all, 'category').shownOnly, 'no_import_target')
  })

  test('on a draft Part other lots share, a Research value cannot be imported as given', () => {
    const shared = fields({
      processing: jobs,
      capture: capture({
        choice: {
          mode: 'create',
          spec: {
            name: 'Regulator',
            category: ref(901),
            parameters: [],
            manufacturer: null,
            supplier: null,
            tags: [],
          },
        },
        lots: [{}],
      }),
    })
    assert.deepEqual(byKey(shared, 'description').notImportable, ['shared_draft'])
    // The spec holds a name, so the operator has given it.
    assert.isTrue(byKey(shared, 'name').operator)
    assert.isFalse(byKey(shared, 'description').operator)
  })

  test('for an existing Part, only a key parameter fill counts, and only once confirmed', () => {
    const decided = match({
      state: 'decided',
      outcome: {
        schema_version: 'bench-intake-match-outcome/1',
        lot_id: lot,
        revision: '1',
        basis: { kind: 'decision', decision: 'fill_gaps' },
        research: { stage: 'research', mode: 'gaps', fields: ['parameters'] },
        images: { stage: 'images', mode: 'stock', part_image: false },
      },
      target: { part_pk: '77', name: 'LM337T' },
      candidates: [
        {
          kind: 'part',
          part: { pk: '77', name: 'LM337T', has_image: true },
          reasons: [],
          missing: [{ kind: 'parameter', template: '201', name: 'Output voltage' }],
        },
      ],
    })
    // Capture maps the lot's Part to the Part Match decided, as Review needs to show it.
    const mapped = capture({ choice: { mode: 'set', value: ref(911) } })
    // A Part Capture maps to an existing one takes no Research value, with or without a decision.
    const undecided = fields({ processing: jobs, capture: mapped })
    assert.strictEqual(byKey(undecided, 'name').shownOnly, 'existing_part')
    assert.strictEqual(byKey(undecided, 'parameter:template:201').shownOnly, 'existing_part')
    // A sibling's decision for the Part is the Part's, as Review's record reads it, but gives this
    // lot no fill of its own.
    const sibling = structuredClone(decided)
    const row = sibling.lots[0] as unknown as { lot_id: string; outcome: { lot_id: string } }
    row.lot_id = otherLot
    row.outcome.lot_id = otherLot
    const shared = fields({
      processing: jobs,
      match: sibling,
      capture: capture({ choice: { mode: 'set', value: ref(911) }, lots: [{}] }),
    })
    assert.strictEqual(byKey(shared, 'name').shownOnly, 'existing_part')
    assert.strictEqual(byKey(shared, 'parameter:template:201').shownOnly, 'existing_part')
    const all = fields({ processing: jobs, match: decided, capture: mapped })
    assert.strictEqual(byKey(all, 'parameter:template:201').shownOnly, 'gap_fill_unconfirmed')
    assert.strictEqual(byKey(all, 'name').shownOnly, 'existing_part')
    const confirmedFill = [
      {
        lot_id: lot,
        part_pk: '77',
        template_pk: '201',
        value: '-1.2 V',
        source: { kind: 'research', proposal_id: id(720) } as never,
      },
    ]
    const confirmed = fields({
      processing: jobs,
      match: decided,
      capture: mapped,
      fillConfirmations: confirmedFill,
    })
    const fill = byKey(confirmed, 'parameter:template:201')
    assert.isTrue(fill.operator)
    assert.strictEqual(valueOutcome(fill, PROVISIONAL).used, 'accepted')
    // A kept confirmation counts only while Match still finds the parameter missing.
    const rechecked = structuredClone(decided)
    rechecked.lots[0].candidates[0] = { ...rechecked.lots[0].candidates[0], missing: [] } as never
    const stale = byKey(
      fields({
        processing: jobs,
        match: rechecked,
        capture: mapped,
        fillConfirmations: confirmedFill,
      }),
      'parameter:template:201',
    )
    assert.isFalse(stale.operator)
    assert.strictEqual(stale.shownOnly, 'existing_part')
    assert.strictEqual(valueOutcome(stale, PROVISIONAL).used, 'shown')
    // A lot adding stock fills no gap, even where its Part has one and a confirmation is kept.
    const adding = structuredClone(decided)
    const outcome = adding.lots[0].outcome as unknown as { basis: { decision: string } }
    outcome.basis.decision = 'add_stock'
    const added = byKey(
      fields({
        processing: jobs,
        match: adding,
        capture: mapped,
        fillConfirmations: confirmedFill,
      }),
      'parameter:template:201',
    )
    assert.isFalse(added.operator)
    assert.strictEqual(added.shownOnly, 'existing_part')
    // While Capture maps the Part elsewhere, the decision is not the lot's, so there is no fill.
    const elsewhere = byKey(
      fields({
        processing: jobs,
        match: decided,
        capture: capture({ choice: { mode: 'set', value: ref(912) } }),
        fillConfirmations: confirmedFill,
      }),
      'parameter:template:201',
    )
    assert.notStrictEqual(elsewhere.shownOnly, 'gap_fill_unconfirmed')
    assert.isFalse(elsewhere.operator)
    // A template Research gives twice: the fill takes its first reading, as Review's fill does.
    const repeated = research({
      parameters: [0, 1].map((index) => ({
        name: 'Output voltage',
        value: index === 0 ? '-1.2 V' : '-1.25 V',
        template: ref(903),
        category_mapping: ref(905),
        sources: [datasheet],
        confidence: 'high',
      })),
    })
    const twice = fields({
      processing: processing([researchJob(proposal(721, repeated))]),
      match: decided,
      capture: mapped,
      fillConfirmations: confirmedFill,
    })
    assert.isTrue(byKey(twice, 'parameter:index:0').operator)
    assert.isFalse(byKey(twice, 'parameter:index:1').operator)
    assert.strictEqual(byKey(twice, 'parameter:index:1').shownOnly, 'existing_part')
  })

  test.each([
    { order: 'the mapped reading first', mapped: 0 },
    { order: 'the unmapped reading first', mapped: 1 },
  ])('a template given twice keys each reading by its index, with $order', ({ mapped }) => {
    const reading = (value: string, mapping: object | null) => ({
      name: 'Output voltage',
      value,
      template: ref(903),
      category_mapping: mapping,
      sources: [datasheet],
      confidence: 'high',
    })
    const readings = [reading('-1.2 V', ref(905)), reading('-1.25 V', null)]
    const twice = research({
      category: {
        choice: 'existing',
        reference: ref(901),
        sources: [datasheet],
        confidence: 'high',
      },
      parameters: mapped === 0 ? readings : [...readings].reverse(),
    })
    const all = fields({ processing: processing([researchJob(proposal(720, twice))]) })
    const mappedField = byKey(all, `parameter:index:${mapped}`)
    const other = byKey(all, `parameter:index:${1 - mapped}`)
    assert.strictEqual(mappedField.text, '-1.2 V')
    assert.isUndefined(mappedField.shownOnly)
    assert.strictEqual(other.text, '-1.25 V')
    assert.strictEqual(other.shownOnly, 'no_import_target')
    const keys = all.map((field) => field.key)
    assert.strictEqual(new Set(keys).size, keys.length, 'keys are unique')
  })

  test('aliases and cross-references are shown only', () => {
    const amendment = researchIdentity({
      aliases: [{ value: 'LM337', kind: 'mpn', sources: [datasheet], confidence: 'medium' }],
      cross_references: [
        {
          mpn: 'KA337',
          manufacturer: 'Fairchild',
          relation: 'equivalent',
          sources: [datasheet],
          confidence: 'low',
        },
      ],
    })
    const all = fields({ processing: processing([researchJob(proposal(620, amendment))]) })
    const shown = all.filter((item) => item.field === 'alias' || item.field === 'cross_reference')
    assert.deepEqual(
      shown.map((item) => [item.text, item.shownOnly]),
      [
        ['LM337', 'no_import_target'],
        ['KA337 · Fairchild', 'no_import_target'],
      ],
    )
  })
})

/** Every path in a schema that holds an object with a `confidence`, indices written `[]`. */
function levelPaths(schema: TSchema, path: string, out: Set<string>) {
  const node = schema as {
    properties?: Record<string, TSchema>
    items?: TSchema
    anyOf?: TSchema[]
  }
  if (node.properties?.confidence) {
    out.add(path)
  }
  for (const [name, child] of Object.entries(node.properties ?? {})) {
    if (name !== 'confidence') {
      levelPaths(child, path.endsWith(':') ? `${path}${name}` : `${path}.${name}`, out)
    }
  }
  if (node.items) {
    levelPaths(node.items, `${path}[]`, out)
  }
  for (const branch of node.anyOf ?? []) {
    levelPaths(branch, path, out)
  }
}

test('lotFields places every value with a level that a registered output schema can carry', () => {
  const expected = new Set<string>()
  for (const schema of StageProposal.anyOf) {
    const version = (schema.properties.schema_version as { const: string }).const
    levelPaths(schema, `${version}:`, expected)
  }

  const identity = examineIdentity({
    candidates: [
      { mpn: 'LM317T', manufacturer: 'Texas Instruments', confidence: 'high', sources: [photoRef] },
      { mpn: 'LM317', confidence: 'low', sources: [photoRef] },
    ],
    maker: {
      name: 'National Semiconductor',
      method: 'logo',
      confidence: 'medium',
      sources: [photoRef],
    },
    nsn: { value: '5961-01-123-4567', confidence: 'high', sources: [photoRef] },
  })
  const alternative = (value: unknown) => [{ value, confidence: 'low', sources: [photoRef] }]
  const facts = examineFacts({
    quantity: {
      value: '50',
      basis: 'Counted.',
      confidence: 'high',
      sources: [photoRef],
      alternatives: alternative('60'),
    },
    packaging: {
      value: { kind: 'tube', seal: 'sealed' },
      confidence: 'high',
      alternatives: alternative({ kind: 'bag', seal: 'opened' }),
    },
    date_code: { value: '8231', confidence: 'high', alternatives: alternative('8281') },
    condition: { value: 'new', confidence: 'high', alternatives: alternative('used') },
    nos_signals: {
      value: ['factory seal'],
      confidence: 'low',
      alternatives: alternative(['resealed']),
    },
  })
  const amendment = researchIdentity({
    mpn: 'LM337T',
    mpn_evidence: { confidence: 'high', sources: [datasheet] },
    manufacturer: 'National Semiconductor',
    manufacturer_evidence: { confidence: 'high', sources: [datasheet] },
    aliases: [{ value: 'LM337', kind: 'mpn', sources: [datasheet], confidence: 'medium' }],
    cross_references: [
      { mpn: 'KA337', relation: 'equivalent', sources: [datasheet], confidence: 'low' },
    ],
  })
  const alt = (value: string) => [{ value, sources: [datasheet], confidence: 'low' }]
  const catalogue = research({
    name: { text: 'LM337T', sources: [datasheet], confidence: 'high', alternatives: alt('LM337') },
    type: { text: 'Regulator', sources: [datasheet], confidence: 'high', alternatives: alt('IC') },
    description: {
      text: 'Negative regulator',
      sources: [datasheet],
      confidence: 'high',
      alternatives: alt('Regulator'),
    },
    category: { choice: 'existing', reference: ref(901), sources: [datasheet], confidence: 'high' },
    manufacturer: {
      company: {
        choice: 'existing',
        reference: ref(909),
        sources: [datasheet],
        confidence: 'high',
      },
      mpn: 'LM337T',
      sources: [datasheet],
      confidence: 'high',
      alternatives: alt('LM337'),
    },
    parameters: [
      {
        name: 'Output voltage',
        value: '-1.2 V',
        template: ref(903),
        category_mapping: ref(905),
        sources: [datasheet],
        confidence: 'high',
        alternatives: alt('-1.25 V'),
      },
    ],
  })
  const placed = new Set<string>()
  // Only a pick can leave a level unshown; a builder that names a wrong origin shows here.
  const pickLeftovers = new Set([
    'examine-identity/2:candidates[]',
    'examine-identity/2:maker',
    'research-identity/1:mpn_evidence',
    'research-identity/1:manufacturer_evidence',
  ])
  // The fields' own placement: the sweep's `other` fields would make every path pass.
  const place = (all: readonly LotField[]) => {
    for (const other of all.filter((item) => item.field === 'other')) {
      assert.isTrue(pickLeftovers.has(other.path), `${other.origin} fell to the sweep`)
    }
    for (const field of all.filter((item) => item.field !== 'other')) {
      placed.add(field.path)
      for (const other of [...field.alternatives, ...(field.candidates ?? [])]) {
        placed.add(other.path)
      }
    }
  }
  // Examine's own identity before Match merges, then an amendment Match merged with a catalogue.
  place(
    fields({ processing: processing([examineJob(proposal(600, identity), proposal(640, facts))]) }),
  )
  place(
    fields({
      processing: processing([
        examineJob(proposal(600, identity)),
        researchJob(proposal(620, amendment), proposal(720, catalogue)),
      ]),
      match: match({ merged: merged('LM337T', 'National Semiconductor', 'research', 620) }),
    }),
  )
  place(
    fields({
      processing: processing([researchJob(proposal(620, amendment))]),
      match: match({ merged: merged('LM337T', 'National Semiconductor', 'research', 620) }),
    }),
  )
  const missing = [...expected].filter((path) => !placed.has(path))
  assert.deepEqual(missing, [], 'level-bearing values lotFields does not place')
  assert.isAbove(expected.size, 20, 'the walk found the output schemas’ values')
})

/** Each value with a level in an output: its path, the strings that name it, and its level. */
function identityLevels(output: object) {
  type Found = { path: string; pointer: string; names: string[]; confidence: string }
  const out: Found[] = []
  const walk = (
    value: unknown,
    path: string,
    pointer: string,
    parent?: Record<string, unknown>,
    key = '',
  ) => {
    if (Array.isArray(value)) {
      value.forEach((item, index) => walk(item, `${path}[]`, `${pointer}/${index}`))
      return
    }
    if (!value || typeof value !== 'object') {
      return
    }
    const node = value as Record<string, unknown>
    if (typeof node.confidence === 'string') {
      // An `mpn_evidence` names the level of its sibling `mpn`.
      const named = key.endsWith('_evidence') ? parent?.[key.slice(0, -'_evidence'.length)] : null
      const names = [named, node.value, node.mpn, node.name, node.manufacturer, node.type]
        .concat([node.description])
        .filter((item): item is string => typeof item === 'string')
      if (names.length) {
        out.push({ path, pointer, names, confidence: node.confidence })
      }
    }
    for (const [name, child] of Object.entries(node)) {
      if (name !== 'sources') {
        walk(
          child,
          path.endsWith(':') ? `${path}${name}` : `${path}.${name}`,
          `${pointer}/${name}`,
          node,
          name,
        )
      }
    }
  }
  walk(output, `${(output as { schema_version: string }).schema_version}:`, '')
  return out
}

/** Whether a placed value shows a level: the same path and level, and a part of its text naming it. */
const shows = (
  value: LotFieldValue,
  level: { path: string; names: string[]; confidence: string },
) =>
  value.path === level.path &&
  value.confidence === level.confidence &&
  level.names.some((name) =>
    value.text.split(' · ').some((part) => part.trim().toLowerCase() === name.toLowerCase()),
  )

test('every identity value with a level is placed with its level, whatever gives the pick', () => {
  const identity = examineIdentity({
    candidates: [
      { mpn: 'LM317T', manufacturer: 'Texas Instruments', confidence: 'high', sources: [photoRef] },
      { mpn: 'LM317', confidence: 'low', sources: [photoRef] },
      { manufacturer: 'ON Semi', confidence: 'medium', sources: [photoRef] },
      { type: 'Voltage regulator', confidence: 'medium', sources: [photoRef] },
    ],
    maker: {
      name: 'National Semiconductor',
      method: 'logo',
      confidence: 'medium',
      sources: [photoRef],
    },
  })
  const amendment = researchIdentity({
    mpn: 'LM337T',
    mpn_evidence: { confidence: 'high', sources: [datasheet] },
    manufacturer: 'Fairchild',
    manufacturer_evidence: { confidence: 'medium', sources: [datasheet] },
    aliases: [{ value: 'LM337', kind: 'mpn', sources: [datasheet], confidence: 'medium' }],
    cross_references: [
      { mpn: 'KA337', relation: 'equivalent', sources: [datasheet], confidence: 'low' },
    ],
  })
  const examined = processing([examineJob(proposal(600, identity))])
  const researched = processing([
    examineJob(proposal(600, identity)),
    researchJob(proposal(620, amendment)),
  ])
  const scenarios = [
    { name: 'Examine before Match', input: { processing: examined }, outputs: [identity] },
    {
      name: 'Match merged Examine',
      input: {
        processing: examined,
        match: match({ merged: merged('LM317T', 'National Semiconductor') }),
      },
      outputs: [identity],
    },
    {
      name: 'Match merged Research',
      input: {
        processing: researched,
        match: match({ merged: merged('LM337T', 'Fairchild', 'research', 620) }),
      },
      outputs: [identity, amendment],
    },
  ]
  for (const scenario of scenarios) {
    const all = fields(scenario.input)
    const values = all.flatMap((field) => [
      field,
      ...field.alternatives,
      ...(field.candidates ?? []),
    ])
    for (const level of scenario.outputs.flatMap((output) => identityLevels(output))) {
      assert.ok(
        values.some((value) => shows(value, level)),
        `${scenario.name}: ${level.names.join(' / ')} at ${level.confidence} is not placed`,
      )
    }
  }
})

describe('every level over random identities', () => {
  const MPNS = ['LM317T', 'LM317', 'lm317t', 'LM338']
  const MAKERS = ['Texas Instruments', 'National Semiconductor', 'ON Semi']
  const LEVELS = ['high', 'medium', 'low'] as const
  const level = fc.constantFrom(...LEVELS)
  const maybe = <T>(arb: fc.Arbitrary<T>) => fc.option(arb, { nil: undefined })
  const candidate = fc.record({
    mpn: maybe(fc.constantFrom(...MPNS)),
    manufacturer: maybe(fc.constantFrom(...MAKERS)),
    type: maybe(fc.constant('Voltage regulator')),
    confidence: level,
  })
  const world = fc.record({
    candidates: fc.array(candidate, { maxLength: 4 }),
    maker: maybe(fc.record({ name: fc.constantFrom(...MAKERS), confidence: level })),
    amendment: maybe(
      fc.record({
        mpn: fc.constantFrom(...MPNS),
        mpnLevel: level,
        manufacturer: fc.constantFrom(...MAKERS),
        makerLevel: level,
        alias: maybe(level),
      }),
    ),
    // A second amendment repeating the first one's alias.
    repeat: fc.boolean(),
    catalogue: fc.boolean(),
    pick: fc.constantFrom('none', 'examine', 'research'),
  })

  test('each value with a level in the lot’s outputs is placed once with its level', async () => {
    await check('contracts/lot-fields-levels', 'identity', [world], (drawn) => {
      const named = drawn.candidates.filter((item) => item.mpn || item.manufacturer || item.type)
      const identity = examineIdentity({
        candidates: named.map(({ mpn, manufacturer, type, confidence }) => ({
          ...(mpn ? { mpn } : {}),
          ...(manufacturer ? { manufacturer } : {}),
          ...(type ? { type } : {}),
          confidence,
          sources: [photoRef],
        })),
        ...(drawn.maker
          ? {
              maker: {
                name: drawn.maker.name,
                method: 'logo',
                confidence: drawn.maker.confidence,
                sources: [photoRef],
              },
            }
          : {}),
      })
      const outputs: { id: string; value: object }[] = [{ id: id(600), value: identity }]
      const examined = [proposal(600, identity)]
      const researched: object[] = []
      const given = drawn.amendment
      if (given) {
        const amendment = researchIdentity({
          mpn: given.mpn,
          mpn_evidence: { confidence: given.mpnLevel, sources: [datasheet] },
          manufacturer: given.manufacturer,
          manufacturer_evidence: { confidence: given.makerLevel, sources: [datasheet] },
          ...(given.alias
            ? {
                aliases: [
                  { value: 'LM337', kind: 'mpn', sources: [datasheet], confidence: given.alias },
                ],
              }
            : {}),
        })
        outputs.push({ id: id(620), value: amendment })
        researched.push(proposal(620, amendment))
        if (drawn.repeat && given.alias) {
          const again = researchIdentity({
            resolution: 'unresolved',
            aliases: [
              { value: 'LM337', kind: 'mpn', sources: [datasheet], confidence: given.alias },
            ],
          })
          outputs.push({ id: id(622), value: again })
          researched.push(proposal(622, again))
        }
      }
      if (drawn.catalogue) {
        const catalogue = research({
          manufacturer: {
            company: {
              choice: 'existing',
              reference: ref(909),
              sources: [datasheet],
              confidence: 'high',
            },
            mpn: 'LM337T',
            sources: [datasheet],
            confidence: 'medium',
          },
        })
        outputs.push({ id: id(720), value: catalogue })
        researched.push(proposal(720, catalogue))
      }
      const jobs = [
        examineJob(...examined),
        ...(researched.length ? [researchJob(...researched)] : []),
      ]
      const firstMpn = named.find((item) => item.mpn)?.mpn
      const mergedPick =
        drawn.pick === 'research' && given
          ? merged(given.mpn, given.manufacturer, 'research', 620)
          : drawn.pick === 'examine' && firstMpn
            ? merged(firstMpn, null)
            : undefined
      const all = fields({
        processing: processing(jobs),
        ...(mergedPick ? { match: match({ merged: mergedPick, settled: false }) } : {}),
      })
      const values = all.flatMap((field) => [
        field,
        ...field.alternatives,
        ...(field.candidates ?? []),
      ])
      const levels = new Map(
        outputs.flatMap(({ id: proposalId, value }) =>
          identityLevels(value).map((at): [string, typeof at] => [
            `${proposalId}#${at.pointer}`,
            at,
          ]),
        ),
      )
      const placedAt = new Set(values.map((value) => value.origin))
      const own = new Set(
        all
          .filter((field) => field.field !== 'other')
          .flatMap((field) => [field, ...field.alternatives, ...(field.candidates ?? [])])
          .map((value) => value.origin),
      )
      for (const [origin, at] of levels) {
        assert.ok(placedAt.has(origin), `${at.names.join(' / ')} at ${origin} is not placed`)
      }
      for (const other of all.filter((field) => field.field === 'other')) {
        assert.isFalse(own.has(other.origin), `${other.origin} is shown twice`)
      }
      // Each value names the level it shows: the same level and one of its names.
      for (const value of values.filter((item) => item.origin && levels.has(item.origin))) {
        const at = levels.get(value.origin!)!
        assert.strictEqual(value.confidence, at.confidence, `${value.origin}: level`)
        assert.ok(shows(value, at), `${value.origin}: ${value.text} does not name ${at.names}`)
      }
    })
  })
})
