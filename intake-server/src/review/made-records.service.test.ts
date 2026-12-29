import { testId } from '@invimport/contracts/testing'
import type { CaptureSnapshotDto, MadeRecord } from '@invimport/contracts'
import type { PoolClient } from 'pg'
import { assert, describe, test } from 'vitest'
import { claimsReader } from '#/execution/claims.service.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { newRecordsRun } from '#test/support/effects-run.ts'
import { RUN } from '#test/support/fake-executor.ts'
import { batchMadeRecords } from './made-records.service.ts'

useSystemClock()

const reader = { actorId: RUN.actorId, targetContextId: testId('b', 1) }

/** A run of a new location, supplier and Part, and what is said of each. */
async function newRecords(
  records: Parameters<typeof newRecordsRun>[0],
  instead?: Parameters<typeof newRecordsRun>[1],
) {
  const run = await newRecordsRun({ version: 5, ...records }, instead, {
    routes: [
      { match: /from "manual_run"/, reply: () => [[RUN.runId, '1', new Date(0)]] },
      { match: /select "executor_run"."id" from "executor_run"/, reply: () => [[RUN.runId]] },
    ],
  })
  const client = run.client as unknown as PoolClient
  const { plan } = run
  const [part] = plan.parts
  const [location] = plan.locations!
  const { name, description } = location!.spec
  /**
   * What is read of the batch that plan was made from, with the location it drafts called `named`.
   * A whole snapshot would compile its contract, which costs this file more than any case.
   */
  const batch = (named = name) =>
    ({
      source_id: plan.originalSourceKey,
      target_context_id: reader.targetContextId,
      defaults: { quantity: { mode: 'unset' }, location: { mode: 'unset' } },
      observations: [],
      catalogue_drafts: [],
      parts: [{ id: part!.subjectId, choice: { mode: 'create', spec: part!.spec } }],
      settings_intent: { value: {}, default_location_draft: location!.draftId },
      reference_drafts: [
        {
          draft_id: location!.draftId,
          kind: 'location',
          value: { name: named, description, parent: { pk: location!.spec.parent } },
        },
      ],
    }) as unknown as CaptureSnapshotDto
  const config = { ...reader, targetId: plan.targetId }
  const read = (snapshot = batch(), claims = claimsReader(client)) =>
    batchMadeRecords(client, config, snapshot, claims)
  return { ...run, batch, client, location: location!, part: part!, read }
}

async function applyAll() {
  const run = await newRecords({ makes: 'records', photographed: false })
  const before = await run.read()
  await run.apply()
  return { ...run, before }
}

let applied: ReturnType<typeof applyAll> | undefined
/** One applied run for every test that only reads it, since applying one takes a second. */
const appliedRecords = () => (applied ??= applyAll())

const kinds = (made: readonly MadeRecord[]) => made.map(({ kind }) => kind)

describe('made-records.service', () => {
  test('each is named by what the round made, with its number, and none before it is sent', async () => {
    const { before, keys, location, part, read, states } = await appliedRecords()
    assert.isEmpty(before)

    const made = await states()
    const round = (key: string) => ({
      round_number: '1',
      run_id: RUN.runId,
      outcome: 'made' as const,
      pk: made.find((state) => state.operationKey === key)!.remotePks[0]!,
    })
    const own = { subject_id: part.subjectId, approved: part.spec }
    assert.deepEqual(await read(), [
      { ...own, kind: 'part', round: round(keys.createPart) },
      { ...own, kind: 'manufacturer_part', round: round(keys.manufacturer) },
      { ...own, kind: 'supplier_part', round: round(keys.supplier) },
      { ...own, kind: 'parameter', template: '11', round: round(keys.parameter) },
      { kind: 'draft', subject_id: location.draftId, round: round(keys.createLocation) },
    ])
  })

  test('a draft changed since says so, with the name it was made by', async () => {
    const { batch, location, read } = await appliedRecords()
    const draft = async (snapshot = batch()) =>
      (await read(snapshot)).find(({ kind }) => kind === 'draft')!.round
    assert.notProperty(await draft(), 'changed_since')
    // The round held it as InvenTree stores it.
    assert.notProperty(await draft(batch(`${location.spec.name}\u00a0`)), 'changed_since')
    assert.deepInclude(await draft(batch('Shelf D')), {
      changed_since: true,
      made_as: location.spec.name,
    })
  })

  test('a new supplier the settings chose is among them, and says what changed since', async () => {
    const { batch, keys, plan, read } = await appliedRecords()
    const [supplier] = plan.companies!
    const supplied = (value: object = {}, chosen = true) => {
      const snapshot = batch()
      const { name, description, isManufacturer, logo } = supplier!.spec
      snapshot.reference_drafts.push({
        draft_id: supplier!.draftId,
        kind: 'company',
        value: {
          name,
          description,
          also_manufacturer: isManufacturer,
          logo: logo && { version_id: logo.versionId },
          ...value,
        },
      } as never)
      if (chosen) {
        const selection = { mode: 'draft', draft_id: supplier!.draftId } as const
        Object.assign(snapshot.settings_intent!.value, { supplier: { absent: false, selection } })
      }
      return snapshot
    }
    const round = async (snapshot: CaptureSnapshotDto) =>
      (await read(snapshot)).find(
        (made) => 'subject_id' in made && made.subject_id === supplier!.draftId,
      )?.round
    assert.isDefined(keys.createCompany)
    const made = await round(supplied())
    assert.deepInclude(made, { outcome: 'made' })
    assert.notProperty(made, 'changed_since')
    // As InvenTree stores it, this is the same name.
    const spaced = await round(supplied({ name: `${supplier!.spec.name}\u00a0` }))
    assert.notProperty(spaced, 'changed_since')
    assert.deepInclude(await round(supplied({ name: 'Rockby' })), {
      changed_since: true,
      made_as: supplier!.spec.name,
    })
    for (const value of [{ description: 'Reels' }, { logo: { version_id: testId('e', 1) } }]) {
      const changed = await round(supplied(value))
      assert.isTrue(changed!.changed_since)
      assert.notProperty(changed, 'made_as')
    }
    // Only a Part may name it now.
    assert.deepEqual(await round(supplied({}, false)), made)
  })

  test('what InvenTree refused is left out, though its Part was made', async () => {
    const { apply, read } = await newRecords({ makes: 'each' }, ([method, kind]) =>
      method === 'sendSupported' && kind === 'supplier'
        ? { status: 400, body: { SKU: ['Not allowed'] } }
        : undefined,
    )
    await apply()
    const made = kinds(await read())
    assert.includeMembers(made, ['part', 'manufacturer_part'])
    assert.notInclude(made, 'supplier_part')
  })

  test('what was made with a Part goes when the Part is deleted', async () => {
    const { batch, client, read } = await appliedRecords()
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
    const made = (await read(batch(), { ...claims, parts })).filter(({ kind }) => kind !== 'draft')
    assert.sameMembers(kinds(made), ['part', 'manufacturer_part', 'supplier_part', 'parameter'])
    assert.isTrue(made.every(({ round }) => round.outcome === 'gone'))
  })
})
