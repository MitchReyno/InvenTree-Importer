import { testId } from '@invimport/contracts/testing'
import type { Route } from '@invimport/test-kit/fake-pool'
import type { PoolClient } from 'pg'
import { assert, describe, test } from 'vitest'
import { claimsReader } from '#/execution/claims.service.ts'
import { existingPartChangeKey } from '#/execution/effects/existing-part-changes.ts'
import { sha256 } from '#/digest.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { startDatasheets } from '#test/support/datasheet-run.ts'
import { effectsRun, LATER_RUN, newRecordsRun } from '#test/support/effects-run.ts'
import {
  changesPlan,
  parameterChange,
  supplierPartAddition,
} from '#test/support/existing-part-changes.ts'
import { RUN } from '#test/support/fake-executor.ts'
import { caseNamed } from '#test/support/inventree-recordings.ts'
import { PAGES } from '#test/support/manufacturer-datasheets.ts'
import { newRecordsPlan } from '#test/support/new-records-plan.ts'
import {
  batchLotRounds,
  batchMadeRecords,
  lotRounds,
  preparedAgain,
  type LotRounds,
} from './round-outcomes.service.ts'

useSystemClock()

const BATCH = testId('c', 1)
const APPROVED = new Date('2026-01-02T10:00:00.000Z')
const after = new Date(APPROVED.getTime() + 60_000)
const reader = { actorId: RUN.actorId, targetContextId: testId('b', 1) }
const REFUSED = caseNamed('stock_create_currency_unsupported').response

/** The batch's rounds 1 and 2, with the runs the reader may open and the lots retired since. */
function batchRoutes({
  readable = [RUN.runId, LATER_RUN.runId],
  retired = [] as string[],
  confirmed = {} as Record<string, Date>,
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
    { match: /from "capture_lot_retirement"/, reply: () => retired.map((id) => [id]) },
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
    { version: 5, makes: 'stock' },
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
      return (await preparedAgain(client, reader, scope)).get(line.operationKey)
    },
    lot: async () => {
      const chains = await claimsReader(client).lots(run.plan.targetId, [line.contributionKey])
      return (await lotRounds(client, reader, chains)).get(line.contributionKey)
    },
    claimAgain: async () => {
      await run.approveLater(newRecordsPlan({ version: 5, makes: 'stock' }).plan)
      for (const row of run.tables.executor_operation!) {
        row.replaces_run_id = row.run_id === LATER_RUN.runId ? RUN.runId : null
      }
    },
  }
}

describe('round-outcomes.service', () => {
  test('a refused lot gives its round and reason, and can go again until a round takes it', async () => {
    const { again, claimAgain, lot } = await refusedRound()
    const one = { round_number: '1', run_id: RUN.runId }
    assert.deepEqual(await lot(), {
      ...one,
      outcome: 'not_made',
      rejected: true,
      refused_fields: ['purchase_price_currency'],
      live: false,
    })
    assert.deepEqual(await again(), { may_prepare_again: true })

    await claimAgain()
    const two = { round_number: '2', run_id: LATER_RUN.runId }
    assert.deepEqual(await again(), { prepared_again: two })
    assert.deepInclude(await lot(), { ...two, live: true, outcome: 'waiting' })
  })

  test('a run the reader may not open keeps its number, and is not named', async () => {
    const { again, claimAgain, lot } = await refusedRound({ readable: [RUN.runId] })
    await claimAgain()
    assert.deepEqual(await again(), { prepared_again: { round_number: '2', run_id: null } })
    assert.deepInclude(await lot(), { round_number: '2', run_id: null })
  })

  test('a lot split or merged since can’t go again under its old key', async () => {
    const retired: string[] = []
    const { again, line } = await refusedRound({ retired })
    retired.push(line.operationKey)
    assert.deepEqual(await again(), {})
  })

  test('a book whose pages were attached can’t go again, since no round adds one alone', async () => {
    const run = await startDatasheets('held', PAGES, { routes: batchRoutes() })
    const line = run.plan.operations[0]!.operationKey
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
    const again = await preparedAgain(run.client as unknown as PoolClient, reader, scope)
    assert.deepEqual(again.get(line), { may_prepare_again: true })
    assert.deepEqual(again.get(book), {})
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
  })

  describe('new records', () => {
    const LOCATION = testId('6', 601)

    /** A run of a new location, supplier and Part, and what is said of each it made. */
    async function newRecords(instead?: Parameters<typeof newRecordsRun>[1]) {
      const run = await newRecordsRun({ version: 5 }, instead, { routes: batchRoutes() })
      const { plan } = run
      const [draft] = plan.locations!
      const config = { ...reader, targetId: plan.targetId }
      const subject = plan.parts[0]!.subjectId
      const read = (partIds = [subject], draftIds = [draft!.draftId]) =>
        batchMadeRecords(run.client as unknown as PoolClient, config, plan.originalSourceKey, {
          partIds,
          draftIds,
        })
      return { ...run, config, draft: draft!.draftId, read, subject }
    }

    test('each is named by what the round made, with its number, and none before it is sent', async () => {
      const { apply, draft, keys, read, states, subject } = await newRecords()
      assert.isEmpty(await read())

      await apply()

      const made = await states()
      const round = (key: string) => ({
        round_number: '1',
        run_id: RUN.runId,
        outcome: 'made' as const,
        pk: made.find((state) => state.operationKey === key)!.remotePks[0],
      })
      const own = { subject_id: subject }
      assert.deepEqual(await read(), [
        { ...own, kind: 'part', round: round(keys.createPart) },
        { ...own, kind: 'manufacturer_part', round: round(keys.manufacturer) },
        { ...own, kind: 'supplier_part', round: round(keys.supplier) },
        { ...own, kind: 'parameter', template: '11', round: round(keys.parameter) },
        { kind: 'draft', subject_id: draft, round: round(keys.createLocation) },
      ])
      assert.isEmpty(await read([], []))
      assert.isEmpty(await read([LOCATION], [LOCATION]))
    })

    test('what InvenTree refused is left out, though its Part was made', async () => {
      const { apply, read } = await newRecords(([method, kind]) =>
        method === 'sendSupported' && kind === 'supplier'
          ? { status: 400, body: { SKU: ['Not allowed'] } }
          : undefined,
      )
      await apply()
      const kinds = (await read()).map(({ kind }) => kind)
      assert.include(kinds, 'part')
      assert.include(kinds, 'manufacturer_part')
      assert.notInclude(kinds, 'supplier_part')
    })

    test('what was made with a Part goes when the Part is deleted', async () => {
      const { apply, client, config, plan, subject } = await newRecords()
      await apply()
      const claims = claimsReader(client)
      /** The claims once InvenTree has said the Part is deleted (`withDeletedTargets`). */
      const parts: typeof claims.parts = async (...args) => {
        const chains = await claims.parts(...args)
        for (const { live } of chains.values()) {
          live!.states = live!.states.map((state) => ({
            ...state,
            recordDeleted: state.kind === 'create_part',
            parentDeleted: state.kind !== 'create_part' && state.certainty === 'confirmed',
          }))
        }
        return chains
      }
      const made = await batchMadeRecords(
        client as unknown as PoolClient,
        config,
        plan.originalSourceKey,
        { partIds: [subject], draftIds: [] },
        { ...claims, parts },
      )
      assert.sameMembers(
        made.map(({ kind }) => kind),
        ['part', 'manufacturer_part', 'supplier_part', 'parameter'],
      )
      assert.isTrue(made.every(({ round }) => round.outcome === 'gone'))
    })
  })
})
