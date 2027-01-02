import type { CaptureEditDto, CaptureObservationDto } from '@invimport/contracts'
import { testId } from '@invimport/contracts/testing'
import { assert, describe, expect, test, vi } from 'vitest'
import { CaptureError } from '#/capture/model.ts'
import { valueNotices } from '#/processing/value-notices.service.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { STOCK_PLAN } from '#test/support/fake-executor.ts'
import { BATCH, PART, STREAM } from '#test/support/fake-manual-run.ts'
import {
  captureInTransaction,
  captureService,
  lockCaptureForAgentWrite,
  lockCaptureForEdit,
  lockCaptureForInputs,
  lockCaptureForInputSettlement,
  lockCaptureForOperatorCommand,
  observationsInTransaction,
  scopedBatchInTransaction,
} from './capture.service.ts'
import { FIRST, SECOND, SPEC, capture, set } from '#test/support/fake-capture.ts'

vi.mock('#/processing/value-notices.service.ts', { spy: true })

useSystemClock()

const ANY_ORDER = { before: async () => null, allow: async () => {} }

describe('capture.service', () => {
  test('an operator command needs a live batch, at the revision it saw, with room', async () => {
    const { client, config, tables } = capture()
    const open = (revision: string) =>
      lockCaptureForOperatorCommand(client, config, BATCH, revision)

    await expect(open('2')).rejects.toMatchObject({ code: 'revision_conflict' })
    const scope = await open('1')
    while (scope.subjectCount < 100) {
      await scope.addPart('Diode')
    }
    await expect(scope.addPart('One more')).rejects.toMatchObject({ code: 'capture_capacity' })
    tables.capture_batch![0]!.archived = true
    await expect(open('1')).rejects.toMatchObject({ code: 'batch_archived' })
  })

  describe('a locked edit', () => {
    const quantity = (lot: string, value: string, revision: string): CaptureEditDto => ({
      expected_revision: revision,
      change: { kind: 'lot', id: lot, quantity: set(value) },
    })
    const note = (revision: string): CaptureEditDto => ({
      expected_revision: revision,
      change: { kind: 'note', subject_id: null, text: 'Counted.' },
    })
    const lock = () => {
      const world = capture()
      return { ...world, open: () => lockCaptureForEdit(world.client, world.config, BATCH, '1') }
    }

    test('applies quantities and notes in order, each on the last one’s revision', async () => {
      const { events, open } = lock()
      const locked = await open()

      const after = await locked.applyInOrder([
        quantity(FIRST, '1', '1'),
        quantity(SECOND, '2', '2'),
        note('3'),
      ])

      assert.strictEqual(after.revision, '4')
      assert.lengthOf(events(), 0)
      await locked.publish()
      assert.deepEqual(events(), [['capture_changed', { batch_id: BATCH, revision: '4' }]])
      assert.deepEqual((await locked.readPublished()).lots, after.lots)
    })

    test('refuses a sequence it could not check, or one out of order', async () => {
      const relabel: CaptureEditDto = {
        expected_revision: '2',
        change: { kind: 'lot', id: FIRST, quantity: set('1'), label: 'Reel' },
      }
      const archive: CaptureEditDto = {
        expected_revision: '2',
        change: { kind: 'batch', archived: true },
      }
      for (const [inputs, code] of [
        [[], 'capture_edit_required'],
        [[note('1'), relabel], 'capture_edit_sequence_unsupported'],
        [[note('1'), archive], 'capture_edit_sequence_unsupported'],
        [[note('1'), note('1')], 'revision_conflict'],
      ] as const) {
        const { open } = lock()
        const locked = await open()
        await expect(locked.applyInOrder(inputs)).rejects.toMatchObject({ code })
      }
    })

    test('is applied once, then published, then read', async () => {
      const { open } = lock()
      const locked = await open()

      await expect(locked.publish()).rejects.toMatchObject({
        code: 'capture_edit_publication_order',
      })
      await locked.apply(note('1'))
      await expect(locked.apply(note('2'))).rejects.toMatchObject({
        code: 'capture_edit_already_applied',
      })
      await expect(locked.readPublished()).rejects.toMatchObject({
        code: 'capture_edit_publication_required',
      })
      await locked.publish()
      await expect(locked.publish()).rejects.toMatchObject({
        code: 'capture_edit_publication_order',
      })
    })
  })

  describe('work that reads the batch under its lock', () => {
    test('needs a live batch at the revision it saw, unless it only settles', async () => {
      const { client, config, tables } = capture()

      assert.deepInclude(await lockCaptureForInputs(client, config, BATCH, '1'), {
        sourceId: STOCK_PLAN.sourceId,
        streamId: STREAM,
      })
      await expect(lockCaptureForInputs(client, config, BATCH, '2')).rejects.toMatchObject({
        code: 'revision_conflict',
      })

      tables.capture_batch![0]!.archived = true
      await expect(lockCaptureForInputs(client, config, BATCH)).rejects.toMatchObject({
        code: 'batch_archived',
      })
      assert.isTrue((await lockCaptureForInputSettlement(client, config, BATCH)).snapshot.archived)
    })

    test('is refused when the batch’s source is not its own', async () => {
      for (const change of [{ namespace_key: 'other' }, { created_by: testId('a', 9) }]) {
        const { client, config, tables } = capture()
        Object.assign(tables.capture_source![0]!, change)

        for (const read of [captureInTransaction, scopedBatchInTransaction]) {
          await expect(read(client, config, BATCH)).rejects.toMatchObject({
            code: 'native_source_binding_invalid',
          })
        }
      }
    })

    test('checks a batch’s scope without reading its contents', async () => {
      const { client, config, tables } = capture()
      const query = vi.spyOn(client, 'query')

      const { snapshot, ...whole } = await captureInTransaction(client, config, BATCH)
      query.mockClear()
      const scoped = await scopedBatchInTransaction(client, config, BATCH)

      assert.deepEqual(scoped, { ...whole, archived: snapshot.archived })
      assert.strictEqual(query.mock.calls.length, 2)

      tables.capture_batch![0]!.archived = true
      assert.isTrue((await scopedBatchInTransaction(client, config, BATCH)).archived)
      await expect(
        scopedBatchInTransaction(client, { ...config, actorId: testId('a', 9) }, BATCH),
      ).rejects.toMatchObject({ code: 'not_found', statusCode: 404 })
    })

    test('may read the observations alone', async () => {
      const { client, config, service } = capture()

      assert.deepEqual(
        await observationsInTransaction(client, config, BATCH),
        (await service.read(BATCH)).observations,
      )
      await expect(
        observationsInTransaction(client, { ...config, actorId: testId('a', 9) }, BATCH),
      ).rejects.toMatchObject({ code: 'not_found' })
    })
  })

  describe('an agent’s write', () => {
    test('is one revision, kept under its session', async () => {
      const { client, config, events, revision, tables } = capture()
      const session = testId('9', 1)

      const write = await lockCaptureForAgentWrite(client, config, BATCH)
      assert.deepInclude(write, { revision: '1', nextRevision: '2' })
      assert.strictEqual(await write.finish({ formed: 1 }, session), '2')

      assert.strictEqual(revision(), '2')
      assert.deepInclude(tables.capture_revision![0], { agent_session_id: session })
      assert.lengthOf(events(), 1)
    })

    test('that would make the batch unreadable is refused as over capacity', async () => {
      const { client, config, events, tables } = capture()
      const write = await lockCaptureForAgentWrite(client, config, BATCH)
      const [note] = tables.capture_note!
      for (let n = 0; n < 130; n += 1) {
        tables.capture_note!.push({ ...note!, id: testId('e', n + 1), text: 'x'.repeat(2000) })
      }

      await expect(write.finish({}, testId('9', 1))).rejects.toMatchObject({
        code: 'capture_capacity',
      })
      assert.lengthOf(events(), 0)
    })

    test('is refused for an archived batch', async () => {
      const { client, config, tables } = capture()
      tables.capture_batch![0]!.archived = true

      await expect(lockCaptureForAgentWrite(client, config, BATCH)).rejects.toMatchObject({
        code: 'batch_archived',
      })
    })
  })

  describe('a record read', () => {
    const read = (n: number) => ({
      id: testId('e', n),
      model: 'part' as const,
      pk: String(100 + n),
      label: 'Diode',
      target_context_id: STOCK_PLAN.contextId,
      observed_at: '2026-01-02T00:00:00.000Z',
    })

    test('is kept for choosing from, without a new revision', async () => {
      const { events, revision, service } = capture()

      assert.deepEqual(await service.observe(BATCH, 'key', read(1)), read(1))

      assert.deepInclude((await service.read(BATCH)).observations.at(-1), { pk: '101' })
      assert.strictEqual(revision(), '1')
      assert.strictEqual(events()[0]![0], 'capture_observation')
    })

    test('is refused past a hundred, or for an archived batch', async () => {
      const { client, config, service, tables } = capture()
      const [first] = tables.capture_observation!
      while (tables.capture_observation!.length < 100) {
        const n = tables.capture_observation!.length + 100
        tables.capture_observation!.push({ ...first!, id: testId('e', n) })
      }

      await expect(service.observe(BATCH, 'key', read(1))).rejects.toMatchObject({
        code: 'capture_capacity',
      })
      const scope = await lockCaptureForOperatorCommand(client, config, BATCH, '1')
      await expect(scope.retainObservation(read(1))).rejects.toMatchObject({
        code: 'capture_capacity',
      })
      tables.capture_batch![0]!.archived = true
      await expect(service.observe(BATCH, 'key', read(1))).rejects.toMatchObject({
        code: 'batch_archived',
      })
    })
  })

  test('a company part filled in from a name is refused unless it is the one company of that name', async () => {
    const { edit, tables } = capture()
    const maker = tables.capture_observation!.find((row) => row.model === 'company')!
    const confirm = (company_name: string) =>
      edit({
        kind: 'confirm_company_part',
        lot_id: FIRST,
        part_pk: '144',
        role: 'manufacturer',
        choice: { company: SPEC.manufacturer!.company, number: 'MPN-1' },
        company_name,
        base: null,
      })
    await expect(confirm('Someone else')).rejects.toMatchObject({ code: 'revision_conflict' })

    // Read since the page loaded the batch, with no new revision.
    tables.capture_observation!.push({ ...maker, id: testId('8', 40), pk: '7', label: 'MAKER' })
    await expect(confirm('Maker')).rejects.toMatchObject({
      code: 'company_ambiguous',
      companies: [
        { pk: '6', name: 'Maker' },
        { pk: '7', name: 'MAKER' },
      ],
    })
  })

  describe('a session’s reads of records', () => {
    const template = (n: number, more: Partial<CaptureObservationDto> = {}) => ({
      id: testId('e', n),
      model: 'parameter_template' as const,
      pk: '71',
      label: 'Access Time',
      mapping: { kind: 'parameter_template' as const, model_type: null, enabled: true },
      target_context_id: STOCK_PLAN.contextId,
      observed_at: '2026-01-02T00:00:00.000Z',
      ...more,
    })
    const link = {
      ...template(9),
      model: 'category_parameter' as const,
      pk: '81',
      label: 'Category 12 / template 71',
      mapping: { kind: 'category_parameter' as const, category_id: '12', template_id: '71' },
    }

    test('leave out what the batch holds as it is, and give each as held', async () => {
      const { events, service, tables } = capture()
      const before = tables.capture_observation!.length
      const missing = async (...args: Parameters<typeof service.observeMissing>) =>
        ((await service.observeMissing(...args)) as { id: string }[]).map(({ id }) => id)
      const [saved] = await missing(BATCH, testId('8', 1), [template(1)], 100)
      assert.strictEqual(saved, testId('e', 1))
      const pair = await missing(BATCH, testId('8', 2), [link, template(2)], 100)
      assert.deepEqual(pair, [link.id, testId('e', 1)])
      assert.lengthOf(tables.capture_observation!, before + 2)
      assert.lengthOf(events(), 2)

      const [again] = await missing(BATCH, testId('8', 3), [template(3)], 0)
      assert.strictEqual(again, testId('e', 1))
      const mapping = { ...template(4).mapping, enabled: false }
      const [changed] = await missing(BATCH, testId('8', 4), [template(4, { mapping })], 100)
      assert.strictEqual(changed, testId('e', 4))

      // Renamed in InvenTree since: preparation compares the name, so the old read won't do.
      const renamed = template(5, { mapping, label: 'Access Time (tAA)' })
      const [last] = await missing(BATCH, testId('8', 5), [renamed], 100)
      assert.strictEqual(last, testId('e', 5))
    })

    test('are saved whole or not at all', async () => {
      const { events, service, tables } = capture()
      const before = tables.capture_observation!.length
      const pair = [link, template(1)] as const
      await expect(
        service.observeMissing(BATCH, testId('8', 1), pair, before + 1),
      ).rejects.toMatchObject({ code: 'capture_capacity' })
      assert.lengthOf(tables.capture_observation!, before)
      assert.lengthOf(events(), 0)
      const saved = await service.observeMissing(BATCH, testId('8', 1), pair, before + 2)
      assert.lengthOf(tables.capture_observation!, before + 2)

      // A repeat answers the same, but not once either record has changed.
      const again = [{ ...link, id: testId('e', 8) }, template(2)] as const
      assert.deepEqual(
        await service.observeMissing(BATCH, testId('8', 1), again, before + 2),
        saved,
      )
      const renamed = [link, template(3, { label: 'Speed' })] as const
      await expect(
        service.observeMissing(BATCH, testId('8', 1), renamed, before + 3),
      ).rejects.toThrow('payload_conflict')
      assert.lengthOf(tables.capture_observation!, before + 2)
    })
  })

  describe('an edit that confirms a proposed value', () => {
    const label = { kind: 'lot', id: FIRST, label: 'Reel' } as const
    const confirming = { confirms_proposed: true }

    test('needs Records to check it', async () => {
      const { edit } = capture()

      await expect(edit(label, 'key', confirming)).rejects.toMatchObject({
        code: 'proposed_values_unavailable',
      })
    })

    test('is checked on the locked batch before it is applied; an edit by hand is not', async () => {
      const checked: unknown[] = []
      let offered = true
      const { edit, events } = capture({
        async checkProposed(_client, before, change) {
          checked.push([before.revision, change])
          if (!offered) {
            throw new CaptureError(409, 'proposal_changed')
          }
        },
        async afterEdit() {},
        orderSettings: ANY_ORDER,
      })

      await edit(label, 'confirmed', confirming)
      await edit({ ...label, label: 'Bag' }, 'by hand')
      offered = false
      await expect(edit(label, 'late', confirming)).rejects.toMatchObject({
        code: 'proposal_changed',
      })
      // A retry of the one that applied is answered as before.
      await edit(label, 'confirmed', { ...confirming, expected_revision: '1' })

      assert.deepEqual(checked, [
        ['1', label],
        ['3', label],
      ])
      assert.lengthOf(events(), 2)
    })
  })

  describe('an answer to a field question', () => {
    const answer = {
      expected_capture_revision: '1',
      lot_id: FIRST,
      field: 'quantity',
      basis: '0'.repeat(64),
    }

    test('needs Processing to check it', async () => {
      const { edit } = capture()

      await expect(
        edit({ kind: 'lot', id: FIRST, label: 'Reel' }, 'key', {
          field_basis: { lot_id: FIRST, basis: answer.basis, manufacturer_name: null },
        }),
      ).rejects.toMatchObject({ code: 'field_answers_unavailable' })
    })

    test('is checked before the edit, and the edit seen before it is published', async () => {
      const seen: unknown[] = []
      const { edit, events } = capture({
        async checkFieldBasis(_client, before, basis) {
          seen.push(['checked', before.revision, basis.lot_id])
        },
        async afterEdit(_client, after, change) {
          seen.push(['applied', after.revision, change.kind, events().length])
        },
        orderSettings: ANY_ORDER,
      })

      await edit({ kind: 'lot', id: FIRST, label: 'Reel' }, 'key', {
        field_basis: { lot_id: FIRST, basis: answer.basis, manufacturer_name: null },
      })

      assert.deepEqual(seen, [
        ['checked', '1', FIRST],
        ['applied', '2', 'lot', 0],
      ])
      assert.lengthOf(events(), 1)
    })

    test('uses the one manufacturer its name means now, whatever the page had read', async () => {
      const { edit, events, tables } = capture({
        async checkFieldBasis() {},
        async afterEdit() {},
        orderSettings: ANY_ORDER,
      })
      const start = (manufacturer_name: string | null, company?: object) =>
        edit(
          {
            kind: 'part',
            id: PART,
            choice: {
              mode: 'create',
              spec: {
                ...SPEC,
                manufacturer: { ...SPEC.manufacturer!, ...(company && { company }) },
              } as typeof SPEC,
            },
          },
          `start ${String(manufacturer_name)} ${JSON.stringify(company)}`,
          { field_basis: { lot_id: FIRST, basis: answer.basis, manufacturer_name } },
        )
      const maker = tables.capture_observation!.find((row) => row.model === 'company')!
      const conflict = { statusCode: 412, code: 'revision_conflict' }

      // The page drafted or chose something else than the company of that name.
      const draft = { draft_id: testId('d', 1), kind: 'manufacturer' }
      await expect(start('maker', draft)).rejects.toMatchObject(conflict)
      await expect(start('Someone else')).rejects.toMatchObject(conflict)
      const osram = { ...maker, id: testId('8', 41), pk: '8', label: 'Osram' }
      tables.capture_observation!.push(osram)
      await expect(start('Osram')).rejects.toMatchObject(conflict)
      tables.capture_observation!.pop()

      // Read since the page loaded the batch, with no new revision.
      const other = { ...maker, id: testId('8', 40), pk: '7', label: 'MAKER' }
      tables.capture_observation!.push(other)
      await expect(start('Maker')).rejects.toMatchObject({
        statusCode: 409,
        code: 'company_ambiguous',
        companies: [
          { pk: '6', name: 'Maker' },
          { pk: '7', name: 'MAKER' },
        ],
      })
      // Nor is anything drafted for the name first, before the edit that uses it.
      const drafted = (name: string) =>
        edit(
          {
            kind: 'catalogue_draft',
            op: 'create',
            drafts: [{ draft_id: testId('d', 1), kind: 'manufacturer', value: { name } }],
          },
          `draft ${name}`,
          { field_basis: { lot_id: FIRST, basis: answer.basis, manufacturer_name: name } },
        )
      await expect(drafted('Maker')).rejects.toMatchObject({ code: 'company_ambiguous' })
      tables.capture_observation!.pop()
      await expect(drafted('MAKER')).rejects.toMatchObject(conflict)
      assert.lengthOf(events(), 0)
      vi.mocked(valueNotices).mockClear()
      const told = () => vi.mocked(valueNotices).mock.lastCall![2].answered
      assert.lengthOf((await drafted('Kingbright')).catalogue_drafts, 1)
      assert.deepEqual(told(), [], 'a draft answers nothing yet')

      // The one company of that name, in any case, and then one the operator chose itself.
      for (const name of ['MAKER', null]) {
        const after = await start(name)
        assert.deepEqual(told(), ['mpn', 'manufacturer'])
        const made = after.parts.find((part) => part.id === PART)!
        assert(made.choice.mode === 'create')
        assert.deepEqual(made.choice.spec.manufacturer, SPEC.manufacturer)
      }
    })
  })

  test('the list is the operator’s batches, newest first, a page at a time', async () => {
    const { service, tables } = capture()
    const [first] = tables.capture_batch!
    const more = (n: number, change: object) => ({
      ...first!,
      id: testId('7', 60 + n),
      updated_at: new Date(`2026-01-0${n}T00:00:00.000Z`),
      ...change,
    })
    tables.capture_batch!.push(
      more(3, { title: 'Newest' }),
      more(2, { title: 'Put away', archived: true }),
      more(4, { title: 'Someone else’s', actor_id: testId('a', 9) }),
    )
    const titles = async (options: Parameters<typeof service.list>[0]) =>
      (await service.list(options)).batches.map((found) => found.title)

    assert.deepEqual(await titles({}), ['Newest', 'Put away', 'Bench'])
    assert.deepEqual(await titles({ archived: 'exclude' }), ['Newest', 'Bench'])
    assert.deepEqual(await titles({ offset: '2' }), ['Bench'])
    assert.isFalse((await service.list()).truncated)
  })

  test('another operator’s batch does not exist', async () => {
    const { config, pool } = capture()
    const service = captureService(pool, { ...config, actorId: testId('a', 9) })

    await expect(service.read(BATCH)).rejects.toMatchObject({ code: 'not_found' })
  })
})
