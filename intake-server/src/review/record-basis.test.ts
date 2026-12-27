import { assert, describe, test } from 'vitest'
import type {
  BatchRecordDto,
  CaptureSnapshotDto,
  MediaSnapshotDto,
  RecordOriginDto,
} from '@invimport/contracts'
import type { EffectsPlan } from '#/execution/effects/effects-plan.ts'
import {
  decodeRecordBasis,
  MAX_RECORD_BASIS_BYTES,
  type RecordBasis,
} from '#/execution/record-files/basis.ts'
import { everyEffectPlan, EXISTING_PART, id } from '#test/support/effects-run-plan.ts'
import { changesPlan, everyChange } from '#test/support/existing-part-changes.ts'
import { newRecordsPlan } from '#test/support/new-records-plan.ts'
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

  /** What Records says, cut to what the basis reads: each record's fields and who gave them. */
  const record = (
    key: string,
    fields: Record<string, RecordOriginDto>,
    more: Partial<BatchRecordDto> = {},
  ) =>
    ({
      key,
      fields: Object.entries(fields).map(([name, origin]) => ({ name, value: 'v', origin })),
      ...more,
    }) as BatchRecordDto

  function basisOf(
    of: EffectsPlan,
    records: BatchRecordDto[],
    fields: Partial<RecordBasisInput> = {},
  ): RecordBasis {
    const { bytes, digest } = recordBasis({
      plan: of,
      snapshot: { ...reviewVectorSnapshot, observations: [] },
      records: { batch_id: id(1), revision: '1', counts: [], records },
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
    const basis = basisOf(plan, [
      record(`part:${subject}`, {
        name: { kind: 'operator' },
        description: step({ used: 'accepted' }),
        category: step(),
        tags: { kind: 'operator' },
      }),
      record(`manufacturer_part:${subject}`, {
        company: step({ used: 'provisional' }),
        mpn: step({ used: 'accepted' }),
      }),
      record(`supplier_part:${subject}`, { company: step(), sku: step() }),
      record(`parameter:${subject}:11`, { value: step({ used: 'accepted' }) }),
    ])

    assert.deepEqual(valueOf(basis, keys.createPart, 'name'), {
      field: 'name',
      given_by: 'operator',
      agrees_with: [],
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
    const basis = basisOf(plan, [record(`part:${subject}`, { category: step() })], {
      currentProposals: new Set(),
    })

    assert.deepInclude(valueOf(basis, keys.createPart, 'category'), {
      given_by: 'operator',
      agrees_with: [],
    })
  })

  test('what nothing records says so, and what the app works out is the app’s', () => {
    const basis = basisOf(plan, [])

    assert.strictEqual(valueOf(basis, keys.createPart, 'name')?.given_by, 'not_recorded')
    assert.strictEqual(valueOf(basis, keys.link, 'barcode')?.given_by, 'app')
    assert.strictEqual(valueOf(basis, keys.createCompany, 'roles')?.given_by, 'app')
    const estimate: RecordOriginDto = { kind: 'estimate', step: 'examine', used: 'accepted' }
    const why = {
      kind: 'undetermined',
      step: 'examine',
      proposal_id: PROPOSAL,
      why: 'Worn',
    } as const
    for (const origin of [estimate, why]) {
      const read = basisOf(plan, [record(`stock_item:${keys.createdStock}`, { quantity: origin })])
      assert.strictEqual(valueOf(read, keys.createdStock, 'quantity')?.given_by, 'not_recorded')
    }
  })

  test('stock details and tags are credited by the names Records gives them', () => {
    const { plan: stock } = newRecordsPlan({
      version: 5,
      makes: 'stock',
      details: { batch: '9402', status: '10', notes: 'Bent' },
      stockTags: ['NOS'],
    })
    const [line] = stock.operations
    const agent = step({ used: 'accepted' })
    const basis = basisOf(stock, [
      record(`stock_item:${line!.operationKey}`, {
        quantity: { kind: 'estimate', step: 'examine', proposal_id: PROPOSAL, used: 'accepted' },
        batch: agent,
        condition: agent,
        stock_notes: agent,
        stock_tags: { kind: 'operator' },
      }),
    ])
    const tags = stock.effects.find(({ kind }) => kind === 'stock_tags')!

    for (const field of ['quantity', 'batch', 'status', 'notes']) {
      assert.strictEqual(valueOf(basis, line!.operationKey, field)?.given_by, 'agent', field)
    }
    assert.strictEqual(valueOf(basis, tags.operationKey, 'tags')?.given_by, 'operator')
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
    const given = (source: object, proposed?: object) =>
      valueOf(
        basisOf(changed, [
          record('part:x', {}, {
            part_changes: [{ ...base, confirmed: { value, source, expected }, ...proposed }],
          } as never),
        ]),
        change.operationKey,
        'data',
      )
    const offer = { proposed: { value, proposal_id: PROPOSAL, confidence: 'low' } }

    assert.deepInclude(given({ kind: 'proposal', proposal_id: PROPOSAL }, offer), {
      given_by: 'agent',
      confidence: 'low',
    })
    assert.deepInclude(given({ kind: 'proposal', proposal_id: PROPOSAL }), { given_by: 'agent' })
    assert.deepNestedInclude(given({ kind: 'operator' }, offer), {
      given_by: 'operator',
      'agrees_with[0].proposal_id': PROPOSAL,
    })
    assert.deepInclude(given({ kind: 'operator' }), { given_by: 'operator', agrees_with: [] })
  })

  test('a company part the operator chose is the operator’s, whatever Research says', () => {
    const { plan: changed } = changesPlan(everyChange())
    const added = changed.effects.find(({ kind }) => kind === 'add_manufacturer_part')!
    const chosen = {
      kind: 'manufacturer_part',
      part_pk: EXISTING_PART,
      chosen: { number: added.input.MPN },
      proposed: { value: added.input.MPN, proposal_id: PROPOSAL, company: 'Intel' },
    }
    const basis = basisOf(changed, [record('part:x', {}, { part_changes: [chosen] } as never)])

    assert.deepNestedInclude(valueOf(basis, added.operationKey, 'MPN'), {
      given_by: 'operator',
      'agrees_with[0].proposal_id': PROPOSAL,
    })
    assert.deepInclude(valueOf(basis, added.operationKey, 'manufacturer'), {
      given_by: 'operator',
      agrees_with: [],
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
      [record(`part:${subject}`, { name: step({ used: 'accepted' }, entries) })],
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
    const basis = basisOf(plan, [record(`part:${subject}`, { name: step({}, [cited]) })], { media })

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
    const basis = basisOf(plan, [], {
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
    const pages = Array.from({ length: 8 }, (): Entry => ({
      kind: 'web_page',
      url: `https://x.example/${'a'.repeat(490)}`,
      title: '😀'.repeat(256),
    }))
    const { plan: large } = newRecordsPlan({ version: 5, makes: 'stock' })
    const origin = step({ used: 'accepted' }, pages)
    const stock = Array.from({ length: 200 }, (_, index) => ({
      ...large.operations[0]!,
      operationKey: id(2000 + index),
      details: { batch: '1', packaging: 'Tube', status: '10', notes: 'n' },
    }))
    const basis = basisOf(
      { ...large, effects: [], operations: stock },
      stock.map(({ operationKey }) =>
        record(`stock_item:${operationKey}`, {
          batch: origin,
          packaging: origin,
          condition: origin,
          stock_notes: origin,
        }),
      ),
    )
    const value = valueOf(basis, id(2000), 'batch')

    assert(value?.given_by === 'agent')
    assert.isBelow(value.sources.length, 8)
    assert.strictEqual(Number(value.sources_left_out) + value.sources.length, 8)
  })
})
