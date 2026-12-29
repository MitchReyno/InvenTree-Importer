import type { PoolClient } from 'pg'
import { validate } from '@invimport/contracts'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { assert, describe, expect, test } from 'vitest'
import {
  draftBindings,
  DRAFTS,
  DRAFTED_SPEC,
  draftReference,
  lotEffect,
  partBinding,
  SMALL,
  type CatalogueRecords,
  type DraftName,
} from '#test/support/catalogue-plan.ts'
import { manualClock, useClock } from '#test/support/clocks.ts'
import { id } from '#test/support/effects-run-plan.ts'
import { SUPPLIER, suppliedSpec, supplierBinding } from '#test/support/new-supplier.ts'
import type { CatalogueBinding } from '#/execution/effects/catalogue-plan.ts'
import { type CompanyBinding, type PartBinding } from '#/execution/effects/effects-plan.ts'
import { sha256 } from '#/digest.ts'
import type { MatchReader } from '#/inventory/match-reads.ts'
import type { MatchListOperation } from '#/inventory/transport.ts'
import {
  catalogueDetailReads,
  catalogueNotes,
  madeCatalogueReads,
  madeReceipt,
  madeRecordUsable,
  observeCatalogueClashes,
  requireCatalogueReads,
} from './catalogue-reads.service.ts'

const LOT = id(101)
const SCOPE = { batchId: id(1), commandId: id(2) }
const PRIOR = { runId: id(901), intentId: id(902), pk: '610' }
const DEADLINE = 10_000

type Row = Record<string, unknown>
type Answer = { rows: Row[]; count?: number } | { reason: 'permission' | 'malformed' }

/** A preparation's list read journal, its rows read back in the order they are asked for. */
function journal() {
  const intents: Row[] = []
  const results: Row[] = []
  const keep = (into: Row[]) => (values: readonly unknown[], text: string) => {
    const [, columns] = /\((.*?)\) values/.exec(text)!
    const names = columns!.split(', ').map((name) => name.replaceAll('"', ''))
    const given = [...text.slice(text.indexOf('values')).matchAll(/\$\d+|default/g)]
    let next = 0
    into.push(
      Object.fromEntries(
        names.map((name, at) => [name, given[at]![0] === 'default' ? null : values[next++]]),
      ),
    )
    return []
  }
  const rows = () =>
    intents
      .map((intent) => {
        const read = results.find((result) => result.intent_id === intent.id)!
        const { lot_id, sequence, intent_bytes, intent_digest } = intent
        const { outcome, receipt_bytes, receipt_digest } = read
        return [
          lot_id,
          sequence,
          intent_bytes,
          intent_digest,
          outcome,
          receipt_bytes,
          receipt_digest,
        ]
      })
      .sort((a, b) => `${a[0]}${a[1]}`.localeCompare(`${b[0]}${b[1]}`))
  const { pool } = fakePool([
    { match: /^(BEGIN|COMMIT|ROLLBACK)$/, reply: () => [] },
    { match: 'insert into "manual_list_read_intent"', reply: keep(intents) },
    { match: 'insert into "manual_list_read_result"', reply: keep(results) },
    { match: 'from "manual_list_read_intent"', reply: rows },
  ])
  return { pool, intents, results }
}

/** InvenTree's lists, by kind; a kind not given is empty. Each read's operation is kept. */
function inventory(lists: Partial<Record<MatchListOperation['kind'], Answer>> = {}) {
  const asked: MatchListOperation[] = []
  const reader = {
    targetContextId: id(3),
    async list(operation: MatchListOperation) {
      asked.push(operation)
      const answer = lists[operation.kind] ?? { rows: [] }
      if ('reason' in answer) {
        return { kind: 'unavailable', reason: answer.reason }
      }
      const from = 'offset' in operation ? operation.offset : 0
      const rows = answer.rows.slice(from, from + 100)
      return { kind: 'found', count: answer.count ?? answer.rows.length, rows }
    },
  } as unknown as MatchReader
  return { reader, asked }
}

const catalogueOf = (records: CatalogueRecords, names: DraftName[]) => {
  const bindings = draftBindings(records)
  return names.map((name) => bindings.get(DRAFTS[name].draftId)!)
}
/** A new Part that needs each of these drafts and no other. */
function partOf(catalogue: CatalogueBinding[]) {
  const has = (name: DraftName) => catalogue.some(({ draftId }) => draftId === DRAFTS[name].draftId)
  const { category, manufacturer } = SMALL.acme.spec!
  const existing = suppliedSpec().parameters[0]!.category_mapping
  const within = (['eprom', 'memory'] as const).find(has)
  return partBinding({
    ...DRAFTED_SPEC,
    category: within ? draftReference(DRAFTS[within]) : category!,
    parameters: has('grade')
      ? [
          {
            template: draftReference(DRAFTS.grade),
            category_mapping: has('gradeLink') ? draftReference(DRAFTS.gradeLink) : existing,
            value: 'Military',
          },
        ]
      : [],
    manufacturer: has('acme') ? manufacturer! : null,
  })
}

/** A preparation of one lot, whose new Part needs these drafts. */
function plannedOf(
  catalogue: CatalogueBinding[],
  companies: CompanyBinding[] = [],
  parts: PartBinding[] = [partOf(catalogue)],
) {
  const effects = parts.map((part) => lotEffect(LOT, part))
  return { material: { effects, partChanges: new Map() }, parts, catalogue, companies }
}

async function observed(
  lists: Parameters<typeof inventory>[0],
  catalogue: CatalogueBinding[],
  planned = plannedOf(catalogue),
) {
  const reads = inventory(lists)
  const retained = journal()
  const issues = await observeCatalogueClashes(
    retained.pool,
    reads.reader,
    SCOPE,
    planned,
    DEADLINE,
  )
  issues.forEach((issue) => validate('ManualIssue', issue))
  return {
    ...retained,
    asked: reads.asked,
    issues,
    found: issues.map(({ code, catalogue: draft }) => [code, draft?.draft_id, draft?.existing?.pk]),
    retained: (companies = planned.companies) =>
      requireCatalogueReads(retained.pool as unknown as PoolClient, SCOPE, catalogue, companies),
  }
}
const named = (pk: number, name: string) => ({ pk: String(pk), name })
const others = (count: number) =>
  Array.from({ length: count }, (_, n) => named(n + 1, `Grade ${n}`))

describe('catalogue-reads.service', () => {
  const memory = catalogueOf({}, ['memory'])
  const grade = catalogueOf({}, ['grade'])

  test('a new draft is planned once its whole list was read without its twin', async (t) => {
    useClock(t, manualClock().clock)
    const catalogue = catalogueOf({}, ['memory', 'eprom', 'grade', 'gradeLink', 'acme'])
    const { asked, intents, issues, retained } = await observed({}, catalogue)

    assert.isEmpty(issues)
    // Nothing can clash inside a new category, so neither it nor its link is read for.
    assert.deepEqual(
      asked.map(({ kind }) => kind),
      ['list_child_categories', 'search_parameter_templates', 'list_companies'],
    )
    assert.sameMembers(
      intents.map(({ subject_kind: kind, lot_id: subject }) => `${kind} ${subject}`),
      [DRAFTS.memory, DRAFTS.grade, DRAFTS.acme].map(({ draftId }) => `catalogue_draft ${draftId}`),
    )
    await retained()
  })

  test('a record InvenTree already has is named, to use instead', async (t) => {
    useClock(t, manualClock().clock)
    const maker = { ...named(9, 'Acme'), email: null }
    const taken = async (is_manufacturer: boolean) =>
      observed(
        {
          list_child_categories: { rows: [named(5, 'Memory')] },
          search_parameter_templates: { rows: [named(6, 'GRADE')] },
          list_companies: { rows: [{ ...maker, is_manufacturer }] },
        },
        catalogueOf({}, ['memory', 'grade', 'acme']),
      )
    const { found, issues, retained } = await taken(true)
    assert.deepEqual(found, [
      ['catalogue_record_exists', DRAFTS.memory.draftId, '5'],
      ['catalogue_record_exists', DRAFTS.grade.draftId, '6'],
      ['catalogue_record_exists', DRAFTS.acme.draftId, '9'],
    ])
    assert.include(issues[1]!.message, '“GRADE”. Use it instead.')
    assert.include((await taken(false)).issues[2]!.message, 'Mark it as a manufacturer there')
    await retained()
  })

  describe('a new supplier', () => {
    const supplied = partBinding(suppliedSpec())
    const company = { ...named(9, 'Rockby'), email: null, is_manufacturer: true }
    const forParts = { onlyForParts: true } as const
    const check = (rows: Row[], binding: CompanyBinding) =>
      observed({ list_companies: { rows } }, [], plannedOf([], [binding], [supplied]))

    test('InvenTree already has as a company is named, on a lot whose Part names it', async (t) => {
      useClock(t, manualClock().clock)
      for (const [is_supplier, fields, lot, said] of [
        [true, forParts, LOT, '“Rockby”: it already has a company of that name. Use it instead.'],
        [false, forParts, LOT, 'Mark it as a supplier there, then use it instead.'],
        [true, {}, null, 'Use it instead in Batch settings.'],
      ] as const) {
        const { issues } = await check([{ ...company, is_supplier }], supplierBinding(fields))
        assert.deepEqual(
          issues.map(({ code, lot_id, catalogue }) => [code, lot_id, catalogue]),
          [['catalogue_record_exists', lot, undefined]],
        )
        assert.include(issues[0]!.message, said)
      }
    })

    test('with the longest name still fits an issue’s message', async (t) => {
      useClock(t, manualClock().clock)
      const name = 'R'.repeat(100)
      const binding = supplierBinding({ spec: { ...supplierBinding().spec, name } })
      const { issues } = await check([{ ...company, name, is_supplier: false }], binding)
      // `observed` holds each issue to its contract, whose message has at most 256 characters.
      assert.include(issues[0]!.message, 'Mark it as a supplier there')
    })

    test('is planned once the whole list was read without it, and only then', async (t) => {
      useClock(t, manualClock().clock)
      const binding = supplierBinding(forParts)
      const { asked, intents, issues, retained } = await check([], binding)
      assert.isEmpty(issues)
      assert.deepEqual(asked, [{ kind: 'list_companies', name: 'Rockby', limit: 100, offset: 0 }])
      assert.strictEqual(intents[0]!.lot_id, SUPPLIER.draftId)
      await retained()
      await retained([{ ...binding, prior: PRIOR }])
      await expect(retained([])).rejects.toMatchObject({ message: 'retained_preparation_corrupt' })

      const refused = { list_companies: { reason: 'permission' } } as const
      const unread = await observed(refused, [], plannedOf([], [binding], [supplied]))
      assert.deepEqual(
        unread.issues.map(({ code, lot_id }) => [code, lot_id]),
        [['inventory_read_unavailable', LOT]],
      )
      assert.include(unread.issues[0]!.message, 'the new supplier “Rockby”')
    })

    test('an earlier run made is not looked for', async (t) => {
      useClock(t, manualClock().clock)
      const { asked, issues, retained } = await check(
        [{ ...company, is_supplier: true }],
        supplierBinding({ prior: PRIOR }),
      )
      assert.isEmpty([...asked, ...issues])
      await retained()
      await expect(retained([supplierBinding()])).rejects.toMatchObject({
        message: 'retained_preparation_corrupt',
      })
    })
  })

  test('a list that was refused, or not read in full, is never taken as empty', async (t) => {
    useClock(t, manualClock().clock)
    const twice = [...others(99), named(1, 'Grade 0'), named(400, 'Late')]
    for (const [name, answer] of [
      ['refused', { reason: 'permission' }],
      ['malformed', { reason: 'malformed' }],
      ['short', { rows: others(3), count: 4 }],
      ['repeated', { rows: twice }],
      ['too long', { rows: others(501) }],
    ] as const) {
      const lists = { search_parameter_templates: answer as Answer }
      const { found, issues } = await observed(lists, grade)
      assert.deepEqual(
        found,
        [['inventory_read_unavailable', DRAFTS.grade.draftId, undefined]],
        name,
      )
      assert.isNull(issues[0]!.catalogue!.existing)
    }
  })

  test('a list of several pages is read to its end', async (t) => {
    useClock(t, manualClock().clock)
    const last = [...others(499), named(700, 'grade')]
    const { asked, found, retained } = await observed(
      { search_parameter_templates: { rows: last } },
      grade,
    )
    assert.deepEqual(
      asked.map((operation) => 'offset' in operation && operation.offset),
      [0, 100, 200, 300, 400],
    )
    assert.deepEqual(found, [['catalogue_record_exists', DRAFTS.grade.draftId, '700']])
    await retained()
    assert.isEmpty(
      (await observed({ search_parameter_templates: { rows: others(500) } }, grade)).issues,
    )
    const { issues } = await observed({ search_parameter_templates: { rows: others(501) } }, grade)
    assert.strictEqual(issues[0]!.code, 'inventory_read_unavailable')
    assert.include(issues[0]!.message, 'Too many InvenTree records match')
  })

  test('without a reader, or with no time left, nothing is proven', async (t) => {
    const { clock } = manualClock()
    useClock(t, clock)
    const { pool } = journal()
    const unread = [['inventory_read_unavailable', DRAFTS.memory.draftId]]
    for (const [reader, deadline] of [
      [undefined, clock.now() + DEADLINE],
      [inventory().reader, clock.now()],
    ] as const) {
      const issues = await observeCatalogueClashes(pool, reader, SCOPE, plannedOf(memory), deadline)
      assert.deepEqual(
        issues.map((issue) => [issue.code, issue.catalogue?.draft_id]),
        unread,
      )
    }
  })

  test('a preparation whose reads aren’t the ones its drafts need is refused', async (t) => {
    useClock(t, manualClock().clock)
    const corrupt = 'retained_preparation_corrupt'
    const refused = async (
      change: (intents: Row[], results: Row[]) => void,
      catalogue = memory,
    ) => {
      const { intents, results, retained } = await observed({}, catalogue)
      change(intents, results)
      await expect(retained()).rejects.toMatchObject({ message: corrupt })
    }
    await refused((intents) => intents.pop())
    await refused((intents) => Object.assign(intents[0]!, { sequence: 2 }))
    await refused((intents) => Object.assign(intents[0]!, { lot_id: DRAFTS.grade.draftId }))
    await refused((_intents, results) => Object.assign(results[0]!, { outcome: 'unavailable' }))
    await refused((intents) => {
      const intent_bytes = Buffer.from('{"kind":"list_top_categories"}')
      Object.assign(intents[0]!, { intent_bytes, intent_digest: sha256(intent_bytes) })
    })
  })

  test('a name InvenTree has in another case is noted, and a failed read is not', async (t) => {
    const { clock } = manualClock()
    useClock(t, clock)
    const catalogue = catalogueOf({}, ['memory', 'grade', 'acme'])
    const lists = {
      list_child_categories: { rows: [named(5, 'MEMORY')] },
      list_companies: { reason: 'permission' as const },
    }
    const { reader, asked } = inventory(lists)
    const notes = await catalogueNotes(reader, catalogue, clock.now() + DEADLINE)
    assert.lengthOf(notes, 1)
    assert.deepEqual(notes[0]!.existing, { pk: '5', label: 'MEMORY' })
    assert.lengthOf(asked, 2)
    assert.isEmpty(await catalogueNotes(undefined, catalogue, clock.now() + DEADLINE))
    assert.isEmpty(await catalogueNotes(reader, catalogue, clock.now()))
  })

  describe('the records new drafts name', () => {
    const observation = (model: string, pk: string) =>
      ({ label: `${model} ${pk}`, mapping: { kind: 'category' } }) as const
    const all = draftBindings()

    test('are read again as Capture observed them', () => {
      const reads = catalogueDetailReads([...all.values()], observation)
      assert.deepEqual(
        reads.map(({ model, pk, label }) => [model, pk, label]),
        [
          ['category', '81', 'category 81'],
          ['parameter_template', '11', 'parameter_template 11'],
        ],
      )
      assert.throws(
        () => catalogueDetailReads([...all.values()], () => undefined),
        'catalogue_observation_missing',
      )
    })

    test('leave out those an earlier run made from its drafts', () => {
      const catalogue = [...draftBindings({ priors: { memory: PRIOR, eprom: PRIOR } }).values()]
      assert.deepEqual(
        catalogueDetailReads(catalogue, observation).map(({ pk }) => pk),
        ['11'],
      )
    })
  })

  describe('the records earlier runs made', () => {
    const priors = {
      eprom: { ...PRIOR, pk: '602' },
      grade: { ...PRIOR, pk: '604' },
      gradeLink: { ...PRIOR, pk: '606' },
      acme: { ...PRIOR, pk: '608' },
    }
    const catalogue = catalogueOf({ priors }, ['memory', 'eprom', 'grade', 'gradeLink', 'acme'])
    const [eprom, template, link, acme] = (['eprom', 'grade', 'gradeLink', 'acme'] as const).map(
      (name) => catalogue.find(({ draftId }) => draftId === DRAFTS[name].draftId)!,
    ) as [CatalogueBinding, CatalogueBinding, CatalogueBinding, CatalogueBinding]

    test('are each read again', () => {
      assert.deepEqual(
        madeCatalogueReads(catalogue).map(({ model, pk }) => [model, pk]),
        [
          ['category', '602'],
          ['parameter_template', '604'],
          ['category_parameter', '606'],
          ['company', '608'],
        ],
      )
    })

    test('are usable while a run could still name them, whatever they are called', () => {
      const values = { kind: 'parameter_template', enabled: true, model_type: null } as const
      const pair = { kind: 'category_parameter', category_id: '602', template_id: '604' } as const
      const maker = { kind: 'company', manufacturer: true, supplier: true } as const
      for (const [binding, mapping, usable] of [
        [eprom, { kind: 'category' }, true],
        [eprom, maker, false],
        [eprom, undefined, false],
        [template, values, true],
        [template, { ...values, model_type: 'part.part' }, true],
        [template, { ...values, enabled: false }, false],
        [link, pair, true],
        [link, { ...pair, template_id: '11' }, false],
        [acme, maker, true],
        [acme, { ...maker, manufacturer: false }, false],
      ] as const) {
        const said = JSON.stringify([binding.kind, mapping])
        assert.strictEqual(madeRecordUsable(catalogue, binding, mapping), usable, said)
      }
    })

    test('a retained read must be of one', () => {
      const receipt = { model: 'category', pk: '602', outcome: 'found', label: 'Renamed' } as const
      const read = (mapping: object) => Buffer.from(JSON.stringify({ ...receipt, mapping }))
      const category = { kind: 'category' } as const
      assert.deepEqual(madeReceipt(catalogue, eprom, read(category)), {
        ...receipt,
        mapping: category,
      })
      assert.throws(
        () => madeReceipt(catalogue, eprom, read({ kind: 'location' })),
        'retained_preparation_corrupt',
      )
    })
  })
})
