import { assert, describe, test } from 'vitest'
import type {
  BatchRecordDto,
  BatchRecordsDto,
  CaptureSnapshotDto,
  MediaSnapshotDto,
  RecordOriginDto,
} from '@invimport/contracts'
import type { EffectsPlan } from '#/execution/effects/effects-plan.ts'
import { noteEffectKey } from '#/execution/effects/stock-steps.ts'
import {
  decodeRecordBasis,
  MAX_RECORD_BASIS_BYTES,
  type RecordBasis,
} from '#/execution/record-files/basis.ts'
import { everyEffectPlan, EXISTING_PART, id } from '#test/support/effects-run-plan.ts'
import { changesPlan, everyChange } from '#test/support/existing-part-changes.ts'
import { newRecordsPlan } from '#test/support/new-records-plan.ts'
import { EXISTING_SUBJECT, planRecords, type Credits } from '#test/support/plan-records.ts'
import { reviewVectorSnapshot } from '#test/support/review-vectors.ts'
import { recordBasis, type RecordBasisInput } from './record-basis.ts'

const { plan, keys } = everyEffectPlan()
const PROPOSAL = id(980)

type Entry = NonNullable<Extract<RecordOriginDto, { kind: 'step' }>['sources']>['entries'][number]

describe('record-basis', () => {
  const step = (fields: object = {}, entries: Entry[] = []): RecordOriginDto => ({
    kind: 'step',
    step: 'research',
    proposal_id: PROPOSAL,
    confidence: 'high',
    sources: {
      count: entries.length,
      kinds: [],
      entries,
      conflict: false,
      conflicting: 0,
      others: [],
    },
    ...fields,
  })

  const isRead = (records: Credits | BatchRecordsDto): records is BatchRecordsDto =>
    Array.isArray(records.records)

  /** Records that say nothing of the batch, as when it has changed since. */
  const NOTHING: BatchRecordsDto = { batch_id: id(1), revision: '1', counts: [], records: [] }

  function basisOf(
    of: EffectsPlan,
    credits: Credits | BatchRecordsDto,
    fields: Partial<RecordBasisInput> = {},
  ): RecordBasis {
    const { bytes, digest } = recordBasis({
      plan: of,
      snapshot: { ...reviewVectorSnapshot, observations: [] },
      records: isRead(credits) ? credits : planRecords(of, credits),
      currentProposals: new Set([PROPOSAL]),
      media: undefined,
      madeAt: new Date('2026-12-01T00:00:00Z'),
      ...fields,
    })
    assert.isAtMost(bytes.length, MAX_RECORD_BASIS_BYTES)
    return decodeRecordBasis(bytes, digest.toString('hex'))
  }

  const subject = plan.parts.find((part) => !part.prior)!.subjectId

  const valueOf = (basis: RecordBasis, key: string, field: string) =>
    basis.values[key]?.find((value) => value.field === field)

  test('an accepted agent value is the agent’s; one the operator confirmed only agrees', () => {
    const basis = basisOf(plan, {
      [`part:${subject}`]: { category: step() },
      [`manufacturer_part:${subject}`]: {
        company: step({ used: 'provisional' }),
        mpn: step({ used: 'accepted' }),
      },
      [`supplier_part:${subject}`]: { company: step(), sku: step() },
      [`parameter:${subject}:11`]: { value: step({ used: 'accepted' }) },
    })

    assert.deepEqual(valueOf(basis, keys.createPart, 'name'), {
      field: 'name',
      given_by: 'operator',
    })
    assert.deepEqual(valueOf(basis, keys.createPart, 'category'), {
      field: 'category',
      given_by: 'operator',
      agrees_with: [{ stage: 'research', proposal_id: PROPOSAL, confidence: 'high', sources: [] }],
    })
    assert.strictEqual(valueOf(basis, keys.manufacturer, 'manufacturer')?.given_by, 'not_recorded')
    assert.strictEqual(valueOf(basis, keys.manufacturer, 'MPN')?.given_by, 'agent')
    assert.strictEqual(valueOf(basis, keys.parameter, 'data')?.given_by, 'agent')
    assert.isUndefined(valueOf(basis, keys.parameter, 'template'))
  })

  test('a stale proposal is never named as agreeing with the operator', () => {
    const basis = basisOf(
      plan,
      { [`part:${subject}`]: { category: step() } },
      { currentProposals: new Set() },
    )

    assert.deepEqual(valueOf(basis, keys.createPart, 'category'), {
      field: 'category',
      given_by: 'operator',
    })
  })

  test('a new Part with no tags says nobody gave any', () => {
    assert.isUndefined(valueOf(basisOf(plan, {}), keys.createPart, 'tags'))
    const tagged = newRecordsPlan({ version: 5, makes: 'file', tags: ['Passive'] })
    const basis = basisOf(tagged.plan, {})
    assert.strictEqual(valueOf(basis, tagged.keys.createPart, 'tags')?.given_by, 'operator')
  })

  test('a field Records shows with no value credits nobody', () => {
    const described = newRecordsPlan({ version: 5, makes: 'file', description: 'A resistor' })
    const records = planRecords(described.plan)
    for (const field of records.records.flatMap((record) => record.fields)) {
      if (field.name === 'description') {
        field.value = null
      }
    }
    assert.strictEqual(
      valueOf(basisOf(described.plan, records), described.keys.createPart, 'description')?.given_by,
      'not_recorded',
    )
  })

  test('what only the operator can choose is the operator’s', () => {
    const chosen = newRecordsPlan({ version: 5, logo: true })
    const basis = basisOf(chosen.plan, NOTHING)
    const given = (key: string, field: string) => valueOf(basis, key, field)

    for (const value of [
      given(chosen.keys.newStock, 'location'),
      given(chosen.keys.photo, 'photo'),
      given(chosen.keys.file, 'file'),
      given(chosen.keys.createCompany, 'name'),
      given(chosen.keys.createCompany, 'roles'),
      given(chosen.keys.createCompany, 'logo'),
    ]) {
      assert.deepEqual(value, { field: value!.field, given_by: 'operator' })
    }
    assert.strictEqual(
      valueOf(basisOf(plan, NOTHING), keys.createdImage, 'image')?.given_by,
      'operator',
    )
    assert.notProperty(basis.values, chosen.keys.createLocation)
  })

  test('what nothing records says so, and what the app works out is the app’s', () => {
    const basis = basisOf(plan, NOTHING)

    assert.strictEqual(valueOf(basis, keys.createPart, 'name')?.given_by, 'not_recorded')
    assert.strictEqual(valueOf(basis, keys.link, 'barcode')?.given_by, 'app')
    const unnamed: RecordOriginDto = { kind: 'estimate', step: 'examine', used: 'accepted' }
    const unanswered: RecordOriginDto = {
      kind: 'estimate',
      step: 'examine',
      proposal_id: PROPOSAL,
    }
    const why = {
      kind: 'undetermined',
      step: 'examine',
      proposal_id: PROPOSAL,
      why: 'Worn',
    } as const
    for (const origin of [unnamed, unanswered, why]) {
      const read = basisOf(plan, {
        [`stock_item:${keys.createdStock}`]: { quantity: origin },
      })
      assert.strictEqual(valueOf(read, keys.createdStock, 'quantity')?.given_by, 'not_recorded')
    }
  })

  test('stock details and tags are credited by the names Records gives them', () => {
    const { plan: stock } = newRecordsPlan({
      version: 5,
      makes: 'stock',
      details: {
        batch: '9402',
        packaging: 'tube',
        status: '10',
        notes: 'Bent',
        purchase_price: '1.5',
        purchase_price_currency: 'AUD',
      },
      stockTags: ['NOS'],
    })
    const [line] = stock.operations
    const agent = step({ used: 'accepted' })
    const basis = basisOf(stock, {
      [`stock_item:${line!.operationKey}`]: {
        quantity: { kind: 'estimate', step: 'examine', proposal_id: PROPOSAL, used: 'accepted' },
        batch: agent,
        packaging: agent,
        condition: agent,
      },
    })
    const tags = stock.effects.find(({ kind }) => kind === 'stock_tags')!

    for (const field of ['quantity', 'batch', 'packaging', 'status']) {
      assert.strictEqual(valueOf(basis, line!.operationKey, field)?.given_by, 'agent', field)
    }
    assert.propertyVal(valueOf(basis, line!.operationKey, 'quantity'), 'estimate', true)
    assert.notProperty(valueOf(basis, line!.operationKey, 'batch'), 'estimate')
    for (const field of ['purchase_price', 'purchase_price_currency']) {
      assert.strictEqual(valueOf(basis, line!.operationKey, field)?.given_by, 'operator', field)
    }
    assert.isUndefined(valueOf(basis, line!.operationKey, 'notes'))
    const note = noteEffectKey(line!.operationKey)
    assert.strictEqual(valueOf(basis, note, 'text')?.given_by, 'operator')
    assert.strictEqual(valueOf(basis, note, 'title')?.given_by, 'app')
    assert.strictEqual(valueOf(basis, tags.operationKey, 'tags')?.given_by, 'operator')
  })

  test('a note that only says the count is approximate is as the operator marked it', () => {
    const { plan: stock } = newRecordsPlan({
      version: 5,
      makes: 'stock',
      details: { notes: 'Approximate count' },
    })
    const records = planRecords(stock)
    for (const record of records.records) {
      record.fields = record.fields.filter(({ name }) => name !== 'notes')
    }
    const [line] = stock.operations
    assert.strictEqual(
      valueOf(basisOf(stock, records), noteEffectKey(line!.operationKey), 'text')?.given_by,
      'operator',
    )
  })

  test('a confirmed fill or change says whether it came from a proposal', () => {
    const { plan: changed } = changesPlan(everyChange())
    const change = changed.effects.find(({ kind }) => kind === 'parameter_change')!
    const base = {
      kind: 'parameter' as const,
      label: 'R',
      state: 'ready' as const,
      detail: 'd',
      lot_id: id(1),
      part_pk: change.input.part!,
      template_pk: change.input.template!,
    }
    const value = change.input.data!
    const expected = { row_pk: '1', data: 'x' }
    type Change = NonNullable<BatchRecordDto['part_changes']>[number]
    const given = (
      source: NonNullable<Change['confirmed']>['source'],
      proposed: Pick<Change, 'proposed'> = {},
    ) =>
      valueOf(
        basisOf(
          changed,
          planRecords(
            changed,
            {},
            {
              [`part:${EXISTING_SUBJECT}`]: {
                part_changes: [{ ...base, confirmed: { value, source, expected }, ...proposed }],
              },
            },
          ),
        ),
        change.operationKey,
        'data',
      )
    const offer = { proposed: { value, proposal_id: PROPOSAL, confidence: 'low' as const } }

    assert.deepInclude(given({ kind: 'proposal', proposal_id: PROPOSAL }, offer), {
      given_by: 'agent',
      confidence: 'low',
    })
    assert.deepInclude(given({ kind: 'proposal', proposal_id: PROPOSAL }), { given_by: 'agent' })
    assert.deepNestedInclude(given({ kind: 'operator' }, offer), {
      given_by: 'operator',
      'agrees_with[0].proposal_id': PROPOSAL,
    })
    assert.deepEqual(given({ kind: 'operator' }), { field: 'data', given_by: 'operator' })
  })

  test('a company part the operator chose is the operator’s, whatever Research says', () => {
    const { plan: changed } = changesPlan(everyChange())
    const added = changed.effects.find(({ kind }) => kind === 'add_manufacturer_part')!
    const chosen = {
      kind: 'manufacturer_part' as const,
      label: 'MPN',
      state: 'ready' as const,
      detail: 'd',
      lot_id: id(1),
      part_pk: EXISTING_PART,
      chosen: {
        company: { draft_id: id(808), kind: 'manufacturer' as const },
        number: added.input.MPN!,
      },
      proposed: { value: added.input.MPN!, proposal_id: PROPOSAL, company: 'Intel' },
    }
    const records = planRecords(
      changed,
      {},
      { [`part:${EXISTING_SUBJECT}`]: { part_changes: [chosen] } },
    )
    const basis = basisOf(changed, records)

    assert.deepNestedInclude(valueOf(basis, added.operationKey, 'MPN'), {
      given_by: 'operator',
      'agrees_with[0].proposal_id': PROPOSAL,
    })
    assert.deepEqual(valueOf(basis, added.operationKey, 'manufacturer'), {
      field: 'manufacturer',
      given_by: 'operator',
    })
  })

  test('sources name versions and pages, never a query with a credential, and eight at most', () => {
    const page = (url: string, title?: string): Entry => ({
      kind: 'web_page',
      url,
      ...(title ? { title } : {}),
    })
    const entries: Entry[] = [
      { kind: 'observation', evidence_observation_id: id(970), revision: '1' },
      { kind: 'observation', evidence_observation_id: id(971), revision: '1' },
      { kind: 'photo', evidence_id: id(972), version_id: id(973) },
      { kind: 'note', note_id: id(974) },
      { kind: 'answer', inbox_item_id: id(975) },
      page('https://x.example/ds.pdf?token=abc', 'Data\nsheet\u202e'),
      page('ftp://x.example/'),
      ...Array.from({ length: 4 }, () => page('https://x.example/')),
    ]
    const observed = { id: id(970), evidence_version_id: id(976) }
    const basis = basisOf(
      plan,
      { [`part:${subject}`]: { name: step({ used: 'accepted' }, entries) } },
      {
        snapshot: {
          ...reviewVectorSnapshot,
          evidence_observations: [observed],
        } as unknown as CaptureSnapshotDto,
      },
    )
    const value = valueOf(basis, keys.createPart, 'name')
    assert(value?.given_by === 'agent')

    assert.deepEqual(value.sources, [
      { kind: 'reading', version_id: id(976) },
      { kind: 'photo', version_id: id(973) },
      { kind: 'note', id: id(974) },
      { kind: 'answer', id: id(975) },
      {
        kind: 'web_page',
        url: 'https://x.example/ds.pdf',
        query_left_out: true,
        title: 'Data sheet',
      },
      { kind: 'web_page', url: null },
      { kind: 'web_page', url: 'https://x.example/' },
    ])
    // Three past the eighth, and the reading whose observation is gone.
    assert.strictEqual(value.sources_left_out, '4')
  })

  test('the files are those sent and cited, with where the app fetched one from', () => {
    const [attached] = plan.attachments
    const version = (versionId: string, fields = {}) => ({
      id: versionId,
      digest: 'a'.repeat(64),
      byte_size: '15',
      media_type: 'image/jpeg',
      ...fields,
    })
    const media = {
      evidence: [
        {
          id: attached!.evidenceId,
          label: 'Bag\nfront',
          versions: [version(attached!.versionId), version(id(990))],
        },
        {
          id: id(991),
          label: 'Datasheet',
          fetched_from: { url: 'https://u:p@x.example/d.pdf', fetched_at: '2026-11-30T00:00:00Z' },
          versions: [version(id(992), { media_type: 'application/pdf' })],
        },
      ],
    } as unknown as Pick<MediaSnapshotDto, 'evidence'>
    const cited: Entry = { kind: 'document', evidence_id: id(991), version_id: id(992) }
    const basis = basisOf(plan, { [`part:${subject}`]: { name: step({}, [cited]) } }, { media })

    assert.deepEqual(
      basis.files.map(({ version_id, name, fetched_from }) => [version_id, name, fetched_from]),
      [
        [attached!.versionId, 'Bag front', undefined],
        [id(992), 'Datasheet', { url: 'https://x.example/d.pdf', at: '2026-11-30T00:00:00Z' }],
      ],
    )
  })

  test('an existing record is named as the batch last read it, and each lot by its label', () => {
    const read = (label: string) => ({ model: 'category', pk: '81', label })
    const lot = { id: keys.createdStock, label: 'Packet A' }
    const basis = basisOf(plan, NOTHING, {
      snapshot: {
        ...reviewVectorSnapshot,
        title: 'Shed\nshelf',
        lots: [lot],
        observations: [read('Old name'), read('Resistors')],
      } as unknown as CaptureSnapshotDto,
    })

    assert.deepEqual(basis.names, { 'category:81': 'Resistors' })
    assert.strictEqual(basis.batch.name, 'Shed shelf')
    assert.deepInclude(basis.lots, { id: lot.id, name: 'Packet A' })
  })

  test('a basis too large for its table leaves sources out rather than stopping', () => {
    const page = (length: number): Entry => ({
      kind: 'web_page',
      url: `https://x.example/${'a'.repeat(length)}`,
      title: '😀'.repeat(length / 2),
    })
    const { plan: large } = newRecordsPlan({ version: 5, makes: 'stock' })
    /** As many lines as the plan needs to be too large, each value resting on `pages`. */
    const read = (lines: number, pages: Entry[]) => {
      const origin = step({ used: 'accepted' }, pages)
      const operations = Array.from({ length: lines }, (_, index) => ({
        ...large.operations[0]!,
        operationKey: id(2000 + index),
        contributionKey: id(9000 + index),
        details: { batch: '1', packaging: 'Tube', status: '10', notes: 'n' },
      }))
      const [first] = planRecords(
        { ...large, operations: operations.slice(0, 1) },
        {
          [`stock_item:${id(2000)}`]: { batch: origin, packaging: origin, condition: origin },
        },
      ).records.filter(({ type }) => type === 'stock_item')
      return basisOf(
        { ...large, effects: [], operations },
        {
          ...NOTHING,
          records: operations.map(({ operationKey }) => ({
            ...first!,
            key: `stock_item:${operationKey}`,
          })),
        },
        {
          snapshot: {
            ...reviewVectorSnapshot,
            lots: operations.map((line) => ({ id: line.operationKey, label: '😀'.repeat(256) })),
            observations: [],
          } as unknown as CaptureSnapshotDto,
        },
      )
    }
    const value = valueOf(read(60, Array<Entry>(8).fill(page(490))), id(2000), 'batch')

    assert(value?.given_by === 'agent')
    assert.lengthOf(value.sources, 3)
    assert.strictEqual(value.sources_left_out, '5')
    // With no room even for who gave each value, it says so.
    assert.deepEqual(valueOf(read(700, [page(2)]), id(2000), 'batch'), {
      field: 'batch',
      given_by: 'left_out',
    })
  })
})
