import { assert, describe, test } from 'vitest'
import { PROVENANCE_FILE_FACTS } from '@invimport/contracts'
import { strictJson } from '@invimport/contracts/json'
import type { SupportedState } from '#/execution/effects/effects-state.service.ts'
import type { EffectsPlan } from '#/execution/effects/effects-plan.ts'
import { everyEffectPlan, EXISTING_PART, id } from '#test/support/effects-run-plan.ts'
import { changesPlan, everyChange } from '#test/support/existing-part-changes.ts'
import { newRecordsPlan } from '#test/support/new-records-plan.ts'
import { FIELD_FACTS, fieldPaths } from '#test/support/record-file-facts.ts'
import {
  basisFile,
  documentInput,
  recordBasis,
  settledStates,
  UNSENT,
} from '#test/support/record-files.ts'
import type { BasisSource, BasisValue, RecordBasis } from './basis.ts'
import { recordFileDocument, type DocumentInput } from './document.ts'
import { MAX_RECORD_FILE_BYTES } from './model.ts'

const { plan, keys } = everyEffectPlan()

interface Doc {
  record: { model: string; pk: string }
  import: Record<string, string>
  follows_sha256?: string
  lots: { name: string }[]
  changes: Record<string, unknown>[]
  values: ({ step: string } & Record<string, unknown>)[]
  values_left_out?: string
  files: Record<string, unknown>[]
  created_with: { kind: string; pk: string; name?: string; run_id?: string }[]
  related: { model: string; pk: string }[]
}

describe('document', () => {
  /** The file of the record `key`'s step writes to. */
  function fileOf(input: DocumentInput, key: string, follows: string | null = null) {
    const record = input.written.find((item) =>
      item.steps.some((step) => step.operationKey === key),
    )!
    const file = recordFileDocument(input, record, follows)
    const doc = strictJson(file.bytes.toString('utf8')) as Doc
    const untold = fieldPaths(doc).filter((path) => !(path in FIELD_FACTS))
    assert.isEmpty(untold, 'Ready to add says what a file holds, so give each field its fact')
    return { ...file, doc }
  }

  const given = (
    values: Record<string, BasisValue[]>,
    fields: Partial<RecordBasis> = {},
    changed: Record<string, Partial<SupportedState>> = {},
    of: EffectsPlan = plan,
  ) => documentInput(of, recordBasis(of, { values, ...fields }), settledStates(of, changed))

  const pages = (count: number, url = 'https://example.com/p'): BasisSource[] =>
    Array.from({ length: count }, () => ({ kind: 'web_page', url }))

  test('a Part’s file says what was done, and names its round, lots and related records', () => {
    const input = given(
      {},
      { names: { 'category:81': 'Resistors', 'parameter_template:11': 'Resistance' } },
    )
    input.sentAt = new Map([[keys.parameter, new Date('2026-12-02T01:02:03Z')]]) as never
    const { doc } = fileOf(input, keys.createPart)

    assert.deepEqual(doc.import, {
      batch_id: input.basis.batch.id,
      batch_name: 'Shed shelf 3',
      round: '3',
      run_id: id(911),
      approval_id: id(912),
      plan_sha256: 'f'.repeat(64),
      approved_at: '2026-12-02T00:00:00.000Z',
      values_read_at: '2026-12-01T00:00:00.000Z',
    })
    assert.deepEqual(
      doc.lots.map(({ name }) => name),
      ['Lot 1'],
    )
    const parameter = doc.changes.find((change) => change.step === keys.parameter)
    assert.deepInclude(parameter, {
      outcome: 'written',
      sent_at: '2026-12-02T01:02:03.000Z',
      values: { template: { pk: '11', name: 'Resistance' }, data: '10k' },
    })
    assert.include(
      doc.related.map(({ model }) => model),
      'stockitem',
    )
    assert.notDeepInclude(doc.related, doc.record)
  })

  test('each kind of ending is told as it is, with nothing sent for one never sent', () => {
    const at = new Date('2026-12-02T01:02:03Z')
    const input = given(
      {},
      {},
      {
        [keys.parameter]: { certainty: 'none', rejected: true, refusedFields: ['data'] },
        [keys.createdAttachment]: {
          certainty: 'unknown',
          conflict: 'create_not_made',
          remotePks: [],
        },
        [keys.createdImage]: UNSENT,
      },
    )
    const steps = [keys.createPart, keys.parameter, keys.createdImage]
    const { doc } = fileOf(
      {
        ...input,
        sentAt: new Map(steps.map((key) => [key, at])),
        named: new Set([keys.createPart, keys.parameter]),
      },
      keys.createPart,
    )
    const of = (key: string) => doc.changes.find((change) => change.step === key)!

    assert.deepInclude(of(keys.createPart), { outcome: 'written', named_by: 'operator' })
    assert.deepInclude(of(keys.parameter), { outcome: 'refused', fields: ['data'] })
    assert.notProperty(of(keys.parameter), 'named_by')
    assert.deepInclude(of(keys.createdAttachment), { outcome: 'not_made', said_by: 'operator' })
    assert.strictEqual(of(keys.createdImage).outcome, 'not_sent')
    assert.notProperty(of(keys.createdImage), 'sent_at')
  })

  test('a changed value is told with the one it replaced', () => {
    const { plan: changed } = changesPlan(everyChange())
    const change = changed.effects.find(({ kind }) => kind === 'parameter_change')!
    const { doc } = fileOf(documentInput(changed), change.operationKey)

    assert.deepEqual(doc.changes[0]!.replaced, { data: change.input.expected })
    const filled = fileOf(documentInput(plan), keys.parameterFill).doc
    assert.deepEqual(filled.changes.find((item) => item.step === keys.parameterFill)!.replaced, {
      data: null,
    })
  })

  test('stock says its details, tags, notes and place, and the location made for it', () => {
    const planned = newRecordsPlan({
      version: 5,
      details: { batch: '9402', notes: 'Bent lead' },
      stockTags: ['NOS'],
    })
    const [line] = planned.plan.operations
    const { doc } = fileOf(documentInput(planned.plan), line!.operationKey)
    const values = Object.assign({}, ...doc.changes.map((change) => change.values)) as Record<
      string,
      unknown
    >

    assert.deepInclude(values, {
      quantity: '2.5',
      batch: '9402',
      title: 'Import notes',
      text: 'Bent lead',
      tags: ['NOS'],
    })
    const created = doc.changes.find(({ kind }) => kind === 'create_stock')!
    assert.notInclude(JSON.stringify(created), 'Bent lead')
    assert.property(values, 'location')
    assert.deepInclude(doc.created_with[0], { kind: 'create_location', name: 'Shelf C' })
  })

  test('stock in a location an earlier round made says which run made it', () => {
    const prior = { runId: id(951), intentId: id(952), pk: '611' }
    const file = { ...prior, operationKey: id(953), artifactKey: id(954) }
    const planned = newRecordsPlan({
      version: 5,
      earlier: { part: { ...prior, pk: '612' }, location: prior, company: null, file },
    })
    const [line] = planned.plan.operations
    const { doc } = fileOf(documentInput(planned.plan), line!.operationKey)

    assert.deepEqual(doc.created_with, [
      { kind: 'create_location', pk: '611', name: 'Shelf C', run_id: id(951) },
    ])
  })

  test('an agent’s accepted value is the agent’s, and the operator’s only agrees with one', () => {
    const agent: BasisValue = {
      field: 'name',
      given_by: 'agent',
      stage: 'research',
      proposal_id: id(9),
      confidence: 'high',
      sources: [{ kind: 'photo', version_id: id(701) }, ...pages(1)],
    }
    const operator: BasisValue = {
      field: 'data',
      given_by: 'operator',
      agrees_with: [
        {
          stage: 'examine',
          proposal_id: id(8),
          sources: [{ kind: 'reading', version_id: id(702) }],
        },
      ],
    }
    const alone: BasisValue = { field: 'MPN', given_by: 'operator' }
    const app: BasisValue = { field: 'barcode', given_by: 'app' }
    const { doc } = fileOf(
      given(
        { [keys.createPart]: [agent, alone, app], [keys.parameter]: [operator] },
        { files: [basisFile(701), basisFile(702), basisFile(703)] },
      ),
      keys.createPart,
    )
    const of = (field: string) => doc.values.find((value) => value.field === field)!

    assert.deepInclude(of('name'), { given_by: 'agent', stage: 'research', confidence: 'high' })
    assert.deepEqual(of('name').sources, [
      { kind: 'photo', sha256: basisFile(701).sha256 },
      { kind: 'web_page', url: 'https://example.com/p' },
    ])
    assert.strictEqual(of('data').given_by, 'operator')
    assert.notProperty(of('data'), 'sources')
    assert.deepEqual(of('MPN'), { step: keys.createPart, ...alone })
    assert.strictEqual(of('barcode').given_by, 'app')
    // Only the files its values cite, with nothing that names a row of ours.
    assert.deepEqual(
      doc.files,
      [701, 702].map((n) => {
        const { version_id: _version, evidence_id: _evidence, ...file } = basisFile(n)
        return file
      }),
    )
  })

  test('a photo the round attached is named with its size and sha256', () => {
    const attached = plan.attachments[0]!
    const file = basisFile(501, { version_id: attached.versionId, sha256: attached.blobDigest })
    const { doc } = fileOf(given({}, { files: [file] }), keys.stockAttachment)

    assert.strictEqual(doc.files[0]!.sha256, attached.blobDigest)
    assert.deepEqual(doc.changes.find((change) => change.step === keys.stockAttachment)!.values, {
      photo: { sha256: attached.blobDigest, name: file.name },
    })
  })

  test('every fact Ready to add tells of a file is in one, and no field is listed for nothing', () => {
    const web: BasisSource = {
      kind: 'web_page',
      url: 'https://example.com/p',
      cut: true,
      query_left_out: true,
      title: 'A page',
    }
    const sources: BasisSource[] = [
      web,
      { kind: 'photo', version_id: id(701) },
      { kind: 'note', id: id(8) },
    ]
    const said = { proposal_id: id(9), confidence: 'high', sources_left_out: '1' } as const
    const values: BasisValue[] = [
      {
        field: 'name',
        given_by: 'agent',
        stage: 'research',
        estimate: true,
        sources,
        ...said,
      },
      {
        field: 'data',
        given_by: 'operator',
        agrees_with: [{ stage: 'examine', sources, ...said }],
      },
    ]
    const fetched = { url: 'https://example.com/d', cut: true, query_left_out: true } as const
    const files = [basisFile(701, { fetched_from: { ...fetched, at: '2026-12-01T00:00:00.000Z' } })]
    const names = { 'category:81': 'Resistors' }
    const part = given(
      { [keys.createPart]: values },
      { files, names },
      {
        [keys.parameter]: { certainty: 'none', rejected: true, refusedFields: ['data'] },
        [keys.createdAttachment]: { conflict: 'create_not_made', remotePks: [] },
        [keys.createdImage]: { conflict: 'image_present', createIntentId: id(7) },
      },
    )
    const prior = { runId: id(951), intentId: id(952), pk: '611' }
    const stock = newRecordsPlan({
      version: 5,
      details: { notes: 'n'.repeat(5000) },
      earlier: {
        part: { ...prior, pk: '612' },
        location: prior,
        company: null,
        file: { ...prior, operationKey: id(953), artifactKey: id(954) },
      },
    }).plan
    const many = Array.from({ length: 9000 }, () => ({ ...values[0]!, sources: [] }))
    const docs = [
      fileOf(
        {
          ...part,
          sentAt: new Map([[keys.createPart, new Date('2026-12-02T01:02:03Z')]]),
          named: new Set([keys.createPart]),
        },
        keys.createPart,
        'e'.repeat(64),
      ),
      fileOf(documentInput(plan), keys.parameterFill),
      fileOf(documentInput(stock), stock.operations[0]!.operationKey),
      fileOf(given({ [keys.createPart]: many }), keys.createPart),
    ]

    const told = new Set(docs.flatMap(({ doc }) => fieldPaths(doc)))
    assert.sameMembers([...told], Object.keys(FIELD_FACTS))
    assert.sameMembers([...new Set(Object.values(FIELD_FACTS))], Object.keys(PROVENANCE_FILE_FACTS))
  })

  test('the same round gives the same bytes, and a later one names the file it follows', () => {
    const input = documentInput(plan)
    const first = fileOf(input, keys.createPart)

    assert.isTrue(first.bytes.equals(fileOf(documentInput(plan), keys.createPart).bytes))
    const hex = first.digest.toString('hex')
    assert.strictEqual(first.name, `provenance-ab12cd34-${hex.slice(0, 12)}.json`)
    assert.notProperty(first.doc, 'follows_sha256')
    assert.strictEqual(fileOf(input, keys.createPart, hex).doc.follows_sha256, hex)
  })

  test('a batch name with HTML, or a long one, still fits InvenTree’s comment', () => {
    const named = (name: string) =>
      fileOf(given({}, { batch: { id: id(1), name } }), keys.createPart).comment

    assert.strictEqual(
      named('<b>Bench</b> & co'),
      'Import provenance: bBench/b co - where the facts came from and what the import did',
    )
    assert.lengthOf(named('n'.repeat(400)), 250)
  })

  test('long text is cut and named, and no file passes the size limit', () => {
    const notes = 'n'.repeat(5000)
    const planned = newRecordsPlan({ version: 5, makes: 'stock', details: { notes } })
    const { newNote, newStock } = planned.keys
    const { doc } = fileOf(documentInput(planned.plan), newStock)
    const noted = doc.changes.find((change) => change.step === newNote)!
    assert.deepEqual(noted.cut, ['text'])

    const many = Array.from({ length: 200 }, (_, index): BasisValue => ({
      field: `field-${index}`,
      given_by: 'agent',
      stage: 'research',
      proposal_id: id(index),
      sources: pages(8, `https://example.com/${'a'.repeat(480)}`),
      sources_left_out: '2',
    }))
    const large = fileOf(given({ [keys.createPart]: many }), keys.createPart)
    assert.isAtMost(large.bytes.length, MAX_RECORD_FILE_BYTES)
    assert.strictEqual(large.doc.values[0]!.sources_left_out, '10')
    const most = [...many, ...many, ...many, ...many, ...many, ...many, ...many, ...many, ...many]
    const larger = fileOf(given({ [keys.createPart]: most }), keys.createPart)
    assert.isAtMost(larger.bytes.length, MAX_RECORD_FILE_BYTES)
    assert.strictEqual(larger.doc.values_left_out, '1800')
  })

  test('nothing of the server, its plan’s bookkeeping or the operator is in a file', () => {
    const input = documentInput(plan)
    for (const { steps } of input.written) {
      const text = fileOf(input, steps[0]!.operationKey).bytes.toString('utf8')
      for (const hidden of [
        plan.targetId,
        plan.deploymentId,
        plan.epoch,
        plan.continuity,
        'operator_id',
      ]) {
        assert.notInclude(text, hidden)
      }
    }
    assert.isTrue(input.written.some(({ pk }) => pk === EXISTING_PART))
  })
})
