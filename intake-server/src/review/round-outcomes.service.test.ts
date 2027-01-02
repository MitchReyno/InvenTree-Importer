import { testId } from '@invimport/contracts/testing'
import type { Route } from '@invimport/test-kit/fake-pool'
import type { PoolClient } from 'pg'
import { assert, describe, test } from 'vitest'
import { claimsReader } from '#/execution/claims.service.ts'
import { existingPartChangeKey } from '#/execution/effects/existing-part-changes.ts'
import { stockAttachmentKey } from '#/execution/effects/stock-steps.ts'
import { sha256 } from '#/digest.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { startDatasheets } from '#test/support/datasheet-run.ts'
import { effectsRun, LATER_RUN, newRecordsRun } from '#test/support/effects-run.ts'
import {
  changesPlan,
  parameterChange,
  supplierPartAddition,
} from '#test/support/existing-part-changes.ts'
import { journalRead, RUN } from '#test/support/fake-executor.ts'
import { deletedReply } from '#test/support/fake-inventory.ts'
import { caseNamed } from '#test/support/inventree-recordings.ts'
import { BOOK, datasheetPlan, ON, PAGES, placed } from '#test/support/manufacturer-datasheets.ts'
import { newRecordsPlan } from '#test/support/new-records-plan.ts'
import { orderLot, orderOf, orderPlan } from '#test/support/order-plan.ts'
import { orderRun } from '#test/support/order-run.ts'
import {
  batchLotRounds,
  lotRounds,
  lotsSentFile,
  plansSameStep,
  preparedAgain,
  type LotRounds,
} from './round-outcomes.service.ts'

useSystemClock()

const BATCH = testId('c', 1)
const APPROVED = new Date('2026-01-02T10:00:00.000Z')
const after = new Date(APPROVED.getTime() + 60_000)
const reader = { actorId: RUN.actorId, targetContextId: testId('b', 1) }
const REFUSED = caseNamed('stock_create_currency_unsupported').response

/** What a batch's lots chose for their Parts: nothing, here. */
const CHOICES = [/media_image_selection/]

/** The batch's rounds 1 and 2, with the runs the reader may open and the lots split since. */
function batchRoutes({
  readable = [RUN.runId, LATER_RUN.runId],
  split = [] as [from: string, to: string][],
  excluded = [] as string[],
  confirmed = {} as Record<string, Date>,
  /** The lots that use Part 144, which InvenTree has, and the batch's Part each is of. */
  held = [] as [lot: string, subject: string][],
  makers = [] as string[],
  files = [] as [subject: string, digest: string, source: string][],
} = {}): Route[] {
  return [
    {
      match: /from "manual_run"/,
      reply: () => [
        [RUN.runId, '1', APPROVED],
        [LATER_RUN.runId, '2', APPROVED],
      ],
    },
    {
      match: /select "executor_run"."id" from "executor_run"/,
      reply: () => readable.map((id) => [id]),
    },
    {
      match: /from "capture_lot_lineage"/,
      reply: () => split.map(([from, to]) => [from, to, 'split']),
    },
    {
      match: /from "capture_lot" where "capture_lot"\."batch_id" = \$1 order by/,
      reply: () => split.flat().map((id) => [id, id, ...Array(10).fill(null), '1']),
    },
    {
      match: /attachment_selection/,
      reply: () =>
        files.map(([id, digest, source]) => [
          id,
          'selected',
          'part_attachment',
          Buffer.from(digest, 'hex'),
          Buffer.from(source, 'hex'),
        ]),
    },
    {
      match: /SELECT DISTINCT ON \(c\.lot_id, c\.part_pk, c\.role\)/,
      reply: () =>
        makers.map((lot_id) => ({
          lot_id,
          part_pk: '144',
          role: 'manufacturer',
          observation_id: testId('b', 1),
          target_context_id: testId('b', 2),
          company_pk: '71',
          draft_id: null,
          supplier_draft_id: null,
          number: 'MPN-1',
        })),
    },
    { match: /JOIN LATERAL/, reply: () => held.map(([lot_id]) => ({ lot_id, part_pk: '144' })) },
    {
      match: /SELECT id, part_subject_id FROM public.capture_lot/,
      reply: () => held.map(([id, part_subject_id]) => ({ id, part_subject_id })),
    },
    ...CHOICES.map((match) => ({ match, reply: () => [] })),
    {
      match: /from "capture_lot" where .*"excluded_at" is not null/,
      reply: () => excluded.map((id) => [id]),
    },
    {
      match: 'FROM public.capture_fill_confirmation',
      reply: ([, lots]) =>
        Object.entries(confirmed).map(([field, confirmed_at]) => ({
          lot_id: (lots as string[])[0],
          part_pk: '144',
          field,
          confirmed_at,
        })),
    },
  ]
}

/** A settled round whose stock InvenTree refused. */
async function refusedRound(options?: Parameters<typeof batchRoutes>[0]) {
  const run = await newRecordsRun(
    { makes: 'stock' },
    ([method, kind]) =>
      method === 'sendSupported' && kind === 'create_stock' ? REFUSED : undefined,
    { routes: batchRoutes(options) },
  )
  await run.apply()
  run.tables.executor_guard![0]!.active_run = null
  const client = run.client as unknown as PoolClient
  const line = run.plan.operations[0]!
  return {
    ...run,
    line,
    again: async () => {
      const states = await run.states()
      const scope = { runId: RUN.runId, batchId: BATCH, plan: run.plan, states }
      return (await preparedAgain(client, reader, scope)).steps.get(line.operationKey)
    },
    lot: async () => {
      const chains = await claimsReader(client).lots(run.plan.targetId, [line.contributionKey])
      return (await lotRounds(client, reader, chains)).get(line.contributionKey)
    },
    claimAgain: async () => {
      await run.approveLater(newRecordsPlan({ makes: 'stock' }).plan)
      for (const row of run.tables.executor_operation!) {
        row.replaces_run_id = row.run_id === LATER_RUN.runId ? RUN.runId : null
      }
    },
  }
}

describe('round-outcomes.service', () => {
  test('a later round plans the same step whatever its value, and a file wherever it goes', () => {
    const { plan: change } = changesPlan([parameterChange()])
    const [{ kind, operationKey }] = change.effects
    const { plan: others } = changesPlan([supplierPartAddition()])
    const { plan: another } = changesPlan([parameterChange({ value: '5.1 kΩ' })])
    assert.isTrue(plansSameStep(change, { kind, operationKey }, another))
    assert.isFalse(plansSameStep(change, { kind, operationKey }, others))

    const { plan: sheets } = datasheetPlan('held')
    const sheet = sheets.effects.find((effect) => effect.kind === 'manufacturer_datasheet')!
    const onAnother = (version = PAGES) => ({
      ...sheets,
      effects: [],
      manufacturerDatasheets: placed('held', version).map((item) => ({
        ...item,
        manufacturerPart: { pk: '99' },
      })),
    })
    assert.isTrue(plansSameStep(sheets, sheet, onAnother()))
    assert.isFalse(plansSameStep(sheets, sheet, onAnother(BOOK)))

    const { plan: files } = newRecordsPlan()
    const upload = files.effects.find((effect) => effect.kind === 'part_attachment')!
    const moved = { ...files, effects: [{ ...upload, operationKey: 'another place' }] }
    assert.isTrue(plansSameStep(files, upload, moved))
    const input = { ...upload.input, blob_sha256: 'e'.repeat(64) }
    const replaced = { ...files, effects: [{ ...upload, operationKey: 'another place', input }] }
    assert.isFalse(plansSameStep(files, upload, replaced))
  })

  test('a stock file is taken up for each lot a later round sends it for, and what that became', () => {
    const { plan } = newRecordsPlan({ makes: 'stock' })
    const [file] = plan.attachments
    const [half, other, merged] = [testId('a', 7), testId('a', 8), testId('a', 9)]
    const successors = new Map([
      [file!.stockOperationKey, [half, other]],
      [half, [merged]],
    ])
    const sentFor = (lot: string, blobDigest = file!.blobDigest) => {
      const attachments = [{ ...file!, stockOperationKey: lot, blobDigest }]
      const later = [{ runId: LATER_RUN.runId, plan: { attachments } }]
      const key = stockAttachmentKey(file!.artifactKey)
      return [...lotsSentFile(plan, key, later, successors).keys()]
    }
    assert.sameMembers(sentFor(half), [half, merged])
    assert.deepEqual(sentFor(other), [other])
    assert.isEmpty(sentFor(half, 'e'.repeat(64)))
    assert.isEmpty(sentFor(testId('a', 10)))
  })

  test('stock goes once any round finds its Part deleted, and its lot stays claimed', async () => {
    const run = await newRecordsRun({ makes: 'stock' }, undefined, {
      routes: batchRoutes(),
    })
    await run.apply()
    const client = run.client as unknown as PoolClient
    const key = run.plan.operations[0]!.contributionKey
    const { part } = run.plan.operations[0]!
    const lots = [{ id: run.plan.operations[0]!.operationKey, contribution_key: key }]
    const config = { ...reader, targetId: run.plan.targetId }
    /** What the lot's own page says, then what Records says of its stock. */
    const said = async () => {
      const chains = await claimsReader(client).lots(run.plan.targetId, [key])
      const [ofBatch] = await batchLotRounds(client, config, BATCH, lots)
      return [(await lotRounds(client, reader, chains)).get(key), ofBatch!.claimed_by]
    }
    const both = async (expected: object) => {
      const [own, records] = await said()
      assert.deepInclude(own, expected)
      assert.deepEqual(own, records)
    }
    await both({ outcome: 'made', live: true })

    // A later round of the source asks for the Part.
    const read = { kind: 'get_part', pk: part! }
    journalRead(run.tables, LATER_RUN.runId, read, deletedReply('create_part'))
    await both({ outcome: 'gone', live: true })
    journalRead(run.tables, LATER_RUN.runId, read, { status: 200, body: { pk: Number(part) } })
    await both({ outcome: 'made', live: true })

    // It then asks for the item itself.
    const [item] = (await run.state(run.plan.operations[0]!.operationKey)).remotePks
    const stock = { kind: 'get_stock', pk: item! }
    journalRead(run.tables, LATER_RUN.runId, stock, deletedReply('create_stock'))
    await both({ outcome: 'gone', live: true, stock_item: item })
  })

  test('a refused lot gives its round and reason, and can go again until a round takes it', async () => {
    const { again, claimAgain, line, lot } = await refusedRound()
    const one = { round_number: '1', run_id: RUN.runId }
    assert.deepEqual(await lot(), {
      ...one,
      outcome: 'not_made',
      rejected: true,
      refused_fields: ['purchase_price_currency'],
      live: false,
    })
    const wanted = { wanted_by: [line.operationKey] }
    assert.deepEqual(await again(), { ...wanted, may_prepare_again: true })

    await claimAgain()
    const two = { round_number: '2', run_id: LATER_RUN.runId }
    assert.deepEqual(await again(), { ...wanted, prepared_again: two })
    assert.deepInclude(await lot(), { ...two, live: true, outcome: 'waiting' })
  })

  test('a run the reader may not open keeps its number, and is not named', async () => {
    const { again, claimAgain, lot } = await refusedRound({ readable: [RUN.runId] })
    await claimAgain()
    assert.deepInclude(await again(), { prepared_again: { round_number: '2', run_id: null } })
    assert.deepInclude(await lot(), { round_number: '2', run_id: null })
  })

  test('a lot split since can’t go again under its old key, and what it went into still wants it', async () => {
    const split: [string, string][] = []
    const { again, line } = await refusedRound({ split })
    const child = testId('a', 7)
    split.push([line.operationKey, child])
    assert.deepEqual(await again(), { wanted_by: [child] })
  })

  test('a refused lot needs nobody while it is excluded, and can still go again', async () => {
    const excluded: string[] = []
    const { again, line } = await refusedRound({ excluded })
    const open = { wanted_by: [line.operationKey], may_prepare_again: true as const }
    assert.deepEqual(await again(), open)
    excluded.push(line.operationKey)
    assert.deepEqual(await again(), { ...open, needs_nobody: true })
  })

  test('a book whose pages were attached can’t go again, since no round adds one alone', async () => {
    const { partSubjectId } = ON.held
    const files: [string, string, string][] = [[partSubjectId, PAGES.blobDigest, BOOK.blobDigest]]
    const held: [string, string][] = []
    const makers: string[] = []
    const run = await startDatasheets('held', PAGES, {
      routes: batchRoutes({ files, held, makers }),
    })
    const line = run.plan.operations[0]!.operationKey
    held.push([line, partSubjectId])
    makers.push(line)
    run.answer(([method, kind]) => {
      if (method === 'sendSupported' && kind === 'create_stock') {
        return REFUSED
      }
      return method === 'sendManufacturerDatasheet' && run.uploads().length === 2
        ? { status: 400, body: { attachment: ['Not allowed'] } }
        : undefined
    })
    await run.apply()
    const book = (await run.book()).operationKey
    await run.say({ kind: 'settle_not_made', shownPks: [] }, book)
    await run.apply([await run.recover(line, 'resume_effect')])
    run.tables.executor_guard![0]!.active_run = null

    const states = await run.states()
    const scope = { runId: RUN.runId, batchId: BATCH, plan: run.plan, states }
    const { steps: again } = await preparedAgain(run.client as unknown as PoolClient, reader, scope)
    const wanted = { wanted_by: [line] }
    assert.deepEqual(again.get(line), { ...wanted, may_prepare_again: true })
    assert.deepEqual(again.get(book), wanted)
  })

  test('a step of an order asks for its lot while its round made the order', async () => {
    const excluded: string[] = []
    const order = { autoComplete: true, finishes: true }
    const run = await orderRun(order, undefined, { routes: batchRoutes({ excluded }) })
    const { issue, stock, complete } = run.keys
    run.inventory.refuse('sendOrderAction', 'drop')
    await run.apply()
    run.inventory.refuse('sendOrderAction', 'drop')
    await run.recovered(issue, 'resend_order_action')
    await run.recovered(issue, 'leave_order_as_is')
    assert.deepEqual(await run.ends(issue, stock), ['order_left_as_is', 'none'])
    run.tables.executor_guard![0]!.active_run = null

    const client = run.client as unknown as PoolClient
    const said = async () => {
      const states = await run.states()
      const scope = { runId: RUN.runId, batchId: BATCH, plan: run.plan, states }
      const { steps: again } = await preparedAgain(client, reader, scope)
      return [issue, complete].map((key) => again.get(key))
    }
    const wanted = { wanted_by: [stock] }
    const open = [wanted, { ...wanted, may_prepare_again: true as const }]
    assert.deepEqual(await said(), open)
    excluded.push(stock)
    assert.deepEqual(await said(), open)
    excluded.length = 0

    const made = (await run.states()).find(({ kind }) => kind === 'create_order')!
    const prior = { runId: RUN.runId, intentId: made.createIntentId!, pk: made.remotePks[0]! }
    const later = orderOf({ ...order, lots: [orderLot(2)], prior, status: 'pending' })
    await run.approveLater(orderPlan(later).plan)
    for (const row of run.tables.executor_operation!) {
      row.replaces_run_id = row.run_id === LATER_RUN.runId ? RUN.runId : null
    }
    const two = { round_number: '2', run_id: LATER_RUN.runId }
    assert.deepEqual(await said(), [wanted, { ...wanted, prepared_again: two }])
  })

  test('each change says what its last round did, and whether it was confirmed since', async () => {
    const changes = [parameterChange(), supplierPartAddition()]
    const { plan } = changesPlan(changes)
    const line = plan.operations[0]!
    const { client, tables } = await effectsRun(plan, undefined, {
      routes: batchRoutes({ confirmed: { '201': after, supplier: APPROVED } }),
    })
    const lots = [
      { id: line.operationKey, contribution_key: line.contributionKey },
      { id: testId('a', 9), contribution_key: testId('f', 9) },
    ]
    const config = { ...reader, targetId: plan.targetId }
    const read = () => batchLotRounds(client as unknown as PoolClient, config, BATCH, lots)
    const one = { round_number: '1', run_id: RUN.runId }
    const said = async () => (await read())[0]!.steps.map(({ key, round }) => [key.kind, round])

    assert.deepEqual(await said(), [
      ['parameter', { ...one, outcome: 'waiting', planned: '4.7 kΩ', confirmed_since: true }],
      ['company', { ...one, outcome: 'waiting', planned: 'SKU-1' }],
    ])
    const step = { run_id: RUN.runId, operation_key: existingPartChangeKey(changes[0]!) }
    const request = Buffer.from('{}')
    const [id, sent] = [testId('d', 1), { kind: 'create', attempt: 1, recovery_id: null }]
    tables.executor_supported_intent!.push({
      ...step,
      ...sent,
      id,
      request_bytes: request,
      request_digest: sha256(request),
      created_at: new Date(after.getTime() + 60_000),
      sequence: 0,
    })
    const made = { certainty: 'confirmed', remote_pks: ['5501'] }
    tables.executor_supported_effect!.push({ ...step, ...made, intent_id: id })
    const [round, ...others] = await read()
    assert.isEmpty(others)
    // Confirmed after the approval, but before the send that made it.
    const [{ round: value }] = round!.steps as [LotRounds['steps'][number]]
    assert.strictEqual(value.outcome, 'made')
    assert.notProperty(value, 'confirmed_since')
    assert.deepInclude(round!.claimed_by, { ...one, live: true })
    assert.isTrue(round!.approved)
  })
})
