import { testId } from '@invimport/contracts/testing'
import type { CaptureSnapshotDto } from '@invimport/contracts'
import { assert, describe, test } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import { LATER_RUN } from '#test/support/effects-run.ts'
import { journalRead, RUN } from '#test/support/fake-executor.ts'
import { deletedReply } from '#test/support/fake-inventory.ts'
import { newRecordsBatch } from '#test/support/made-records.ts'

useSystemClock()

async function applyAll() {
  const run = await newRecordsBatch({ makes: 'records', photographed: false })
  const before = await run.read()
  await run.apply()
  return { ...run, before }
}

let applied: ReturnType<typeof applyAll> | undefined
/** One applied run for every test that only reads it, since applying one takes a second. */
const appliedRecords = () => (applied ??= applyAll())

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

  test('what a round made goes once a later round finds it deleted, and is back if it is found again', async () => {
    const run = await applyAll()
    const { keys, read, states, tables } = run
    const made = await states()
    const pkOf = (key: string) => made.find((state) => state.operationKey === key)!.remotePks[0]!
    const ask = (kind: string, pk: string) => ({ kind, pk })
    const part = ask('get_tagged_part', pkOf(keys.createPart))
    const shelf = ask('get_location', pkOf(keys.createLocation))
    const outcomes = async () =>
      Object.fromEntries((await read()).map(({ kind, round }) => [kind, round.outcome]))
    const all = (outcome: 'made' | 'gone') => ({
      part: outcome,
      manufacturer_part: outcome,
      supplier_part: outcome,
      parameter: outcome,
    })
    assert.deepEqual(await outcomes(), { ...all('made'), draft: 'made' })

    // InvenTree deletes what a Part has with it, and says so only of the Part.
    journalRead(tables, LATER_RUN.runId, part, deletedReply('create_part'))
    assert.deepEqual(await outcomes(), { ...all('gone'), draft: 'made' })
    journalRead(tables, LATER_RUN.runId, shelf, deletedReply('create_location'))
    assert.deepEqual(await outcomes(), { ...all('gone'), draft: 'gone' })

    // As when a backup is restored. Another record's answer says nothing of this one.
    journalRead(tables, LATER_RUN.runId, part, { status: 200, body: { pk: 1 } })
    assert.deepEqual(await outcomes(), { ...all('gone'), draft: 'gone' })
    journalRead(tables, LATER_RUN.runId, part, { status: 200, body: { pk: Number(part.pk) } })
    assert.deepEqual(await outcomes(), { ...all('made'), draft: 'gone' })
    journalRead(tables, LATER_RUN.runId, part, deletedReply('create_part'))
    assert.deepEqual(await outcomes(), { ...all('gone'), draft: 'gone' })
  })

  test('a supplier part or a value deleted alone goes, and its Part stays', async () => {
    const { keys, read, states, tables } = await applyAll()
    const made = await states()
    for (const [kind, key] of [
      ['supplier_part', keys.supplier],
      ['parameter', keys.parameter],
    ] as const) {
      const { kind: step, remotePks } = made.find((state) => state.operationKey === key)!
      const round = async (of: string) => (await read()).find((item) => item.kind === of)!.round
      assert.strictEqual((await round(kind)).outcome, 'made')
      const asked = { kind: step, pk: remotePks[0]! }
      journalRead(tables, LATER_RUN.runId, asked, deletedReply(step))
      assert.strictEqual((await round(kind)).outcome, 'gone')
      assert.strictEqual((await round('part')).outcome, 'made')
      journalRead(tables, LATER_RUN.runId, asked, { status: 200, body: { pk: Number(asked.pk) } })
      assert.strictEqual((await round(kind)).outcome, 'made')
      // A later round that uses the Part may check the same record under its own step's kind.
      const change = kind === 'parameter' ? 'parameter_change' : 'add_supplier_part'
      const again = { kind: change, pk: asked.pk }
      journalRead(tables, LATER_RUN.runId, again, deletedReply(step))
      assert.strictEqual((await round(kind)).outcome, 'gone')
    }
  })

  test('another source’s runs say nothing of these', async () => {
    const run = await applyAll()
    const runs = run.tables.executor_run!
    const { runId, approvalId, commandId } = LATER_RUN
    const own = { id: runId, approval_id: approvalId, command_id: commandId }
    runs.push({ ...runs[0], ...own, original_key: testId('9', 9) })
    const [pk] = (await run.state(run.keys.createPart)).remotePks
    const part = { kind: 'get_part', pk: pk! }
    journalRead(run.tables, LATER_RUN.runId, part, deletedReply('create_part'))
    assert.isTrue((await run.read()).every(({ round }) => round.outcome === 'made'))
  })
})
