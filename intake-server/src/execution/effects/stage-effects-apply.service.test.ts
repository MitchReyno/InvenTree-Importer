import { assert, describe, expect, test } from 'vitest'
import { canonical } from '@invimport/contracts/json'
import type { ApplyDependencies } from '#/execution/apply.service.ts'
import type { inventoryTransport } from '#/inventory/transport.ts'
import { LIST_MAX_PAGE_SIZE } from '#/inventory/transport.ts'
import { parseAttachmentMultipart } from '#test/fixtures/mock-inventree/multipart.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { EMPTY_PARAMETER, EXISTING_PART, existingPartPlan } from '#test/support/effects-run-plan.ts'
import { ACTOR, RUN, fakeJournalledRun } from '#test/support/fake-supported-journal.ts'
import { recordingsOf } from '#test/support/inventree-recordings.ts'
import type { SupportedRecovery } from './effects-journal.service.ts'
import type { EffectOperation } from './effects-plan.ts'
import { supportedStates } from './effects-state.service.ts'
import { applyStageEffect, isStageStep } from './stage-effects-apply.service.ts'

useSystemClock()

const { caseNamed } = recordingsOf('1.7.8')

describe('stage-effects-apply', () => {
  const { plan, steps, fills, datasheetBytes } = existingPartPlan()
  const ATTACHMENT = '13001'

  /** What InvenTree answered, or null when the connection dropped. */
  type Reply = { status: number; body: unknown } | null
  /** One transport call, by method and arguments after the plan, and its answer. */
  type Exchange = { call: readonly unknown[]; reply: Reply }

  // These replies are the fake's (tests/fixtures/README.md), except where a recording is named.

  const PART_CALL = ['read', { kind: 'get_part', pk: EXISTING_PART }]
  /** `fullPart` (mock-inventree/match-lists.ts), of a Part with no image. */
  const partFound: Exchange = {
    call: PART_CALL,
    reply: {
      status: 200,
      body: {
        pk: Number(EXISTING_PART),
        name: 'Existing Part',
        IPN: '',
        description: '',
        category: 81,
        image: null,
        active: true,
        locked: false,
        variant_of: null,
      },
    },
  }
  /** `CATALOGUE` (fake-inventory.ts): a template that takes any text. */
  const templateFound = ({ template }: { template: string }): Exchange => ({
    call: ['read', { kind: 'get_parameter_template', pk: template }],
    reply: {
      status: 200,
      body: {
        pk: Number(template),
        name: 'Resistance',
        model_type: 'part.part',
        enabled: true,
        units: '',
        choices: '',
        checkbox: false,
        selectionlist: null,
      },
    },
  })
  const partGone: Exchange = { call: PART_CALL, reply: caseNamed('part_read_deleted').response }

  /** `matchList` (mock-inventree/match-lists.ts): one complete page of the Part's rows. */
  function listed(
    kind: 'list_part_parameters' | 'list_part_attachments',
    rows: readonly unknown[],
  ): Exchange {
    return {
      call: ['matchList', { kind, part: EXISTING_PART, limit: LIST_MAX_PAGE_SIZE, offset: 0 }],
      reply: {
        status: 200,
        body: { count: rows.length, next: null, previous: null, results: rows },
      },
    }
  }

  /** A parameter with no value, as a list, a read and a PATCH all answer (`matchRows`). */
  const emptyRow = (data: string) => ({
    pk: Number(EMPTY_PARAMETER),
    template: Number(fills.emptyParameter.template),
    model_type: 'part.part',
    model_id: Number(EXISTING_PART),
    data,
  })
  const emptyTemplateFound = templateFound(fills.emptyParameter)
  const emptyParameterListed = listed('list_part_parameters', [emptyRow('')])

  /** `patchParameter` (mock-inventree/parameters.ts); a null reply is its `parameter_fill_drop` fault. */
  function parameterUpdated(reply: Reply): Exchange {
    const call = [
      'sendParameterFill',
      { mode: 'update', pk: EMPTY_PARAMETER },
      canonical({ data: fills.emptyParameter.value }),
    ]
    return { call, reply }
  }

  const PARAMETER_CALL = ['readSupported', 'parameter_fill', EMPTY_PARAMETER]
  const parameterGone: Exchange = {
    call: PARAMETER_CALL,
    // Read from InvenTree 1.5.0's source (`ParameterDetail`, common/api.py) rather than recorded.
    reply: { status: 404, body: { detail: 'No Parameter matches the given query.' } },
  }

  const METADATA_CALL = ['readPartAttachmentMetadata', ATTACHMENT]
  const attachmentGone: Exchange = {
    call: METADATA_CALL,
    reply: caseNamed('attachment_read_deleted').response,
  }

  /** `attachmentUpload` (mock-inventree/stock-and-files.ts): the upload, stored and described. */
  function datasheetUploaded(): Exchange {
    const { artifactKey } = fills.datasheet
    const filename = `bench-${artifactKey}.pdf`
    const file = {
      modelType: 'part',
      modelId: EXISTING_PART,
      comment: 'Datasheet',
      filename,
      mediaType: 'application/pdf',
      bytes: datasheetBytes,
    }
    const row = {
      ...(caseNamed('part_attachment_upload_datasheet').response.body as object),
      pk: Number(ATTACHMENT),
      model_type: 'part',
      model_id: Number(EXISTING_PART),
      filename,
      comment: 'Datasheet',
      file_size: datasheetBytes.length,
      attachment: `/media/attachments/part/${EXISTING_PART}/${filename}`,
    }
    return { call: ['sendDatasheet', file], reply: { status: 201, body: row } }
  }

  /** Answers `exchanges` in turn, keeping what was asked; `sent` must then equal their calls. */
  function fakeTransport(exchanges: readonly Exchange[]) {
    const sent: unknown[][] = []
    const transport = new Proxy({} as ReturnType<typeof inventoryTransport>, {
      get:
        (_target, method: string) =>
        async (binding: unknown, ...given: unknown[]) => {
          assert.strictEqual(binding, plan)
          const args =
            method === 'sendDatasheet'
              ? [parseAttachmentMultipart(given[0] as Buffer, given[1] as string)]
              : given
          const reply = exchanges[sent.length]?.reply
          sent.push([method, ...args])
          if (!reply) {
            throw new Error('connection dropped')
          }
          return new Response(JSON.stringify(reply.body), { status: reply.status })
        },
    })
    return { sent, transport }
  }

  /** One run, whose journal carries over from each attempt to the next. */
  function startRun(step: EffectOperation) {
    assert.ok(isStageStep(step))
    const { operationKey } = step
    const run = fakeJournalledRun(plan)
    const deps = {
      pool: run.pool,
      gate: { witness: async () => {} },
      mediaStore: {
        read: async (digest: string) => {
          assert.strictEqual(digest, fills.datasheet.version.blobDigest)
          return datasheetBytes
        },
      },
    } as unknown as ApplyDependencies

    async function attempt(
      exchanges: readonly Exchange[],
      recovery?: SupportedRecovery,
      checkpoint?: ApplyDependencies['checkpoint'],
    ) {
      const states = await supportedStates(run.pool, RUN, plan)
      const { sent, transport } = fakeTransport(exchanges)
      const next = await applyStageEffect(
        { ...deps, checkpoint },
        { pool: run.pool, runId: RUN, plan, health: async () => {} },
        transport,
        step as Parameters<typeof applyStageEffect>[3],
        recovery,
        states.find((state) => state.operationKey === operationKey)!,
        states,
      )
      assert.deepEqual(
        sent,
        exchanges.map(({ call }) => [...call]),
      )
      assert.deepEqual(run.unknown, [])
      assert.ok(run.releases.every(({ discarded }) => !discarded))
      return next
    }

    return {
      apply: (exchanges: readonly Exchange[]) => attempt(exchanges),
      /** Ends the attempt as a killed child does, once its write has reached `phase`. */
      crash: (exchanges: readonly Exchange[], phase: string) =>
        attempt(exchanges, undefined, async (reached, kind) => {
          if (reached === phase && kind === 'create') {
            throw new Error('apply_child_killed')
          }
        }),
      verify: (exchanges: readonly Exchange[]) =>
        attempt(exchanges, {
          id: '00000000-0000-4000-8000-000000000902',
          runId: RUN,
          operationKey,
          actorId: ACTOR,
          cancelVersion: 0n,
          kind: 'verify_effect',
          remotePk: null,
          ruledOutPks: null,
        }),
      state: async () =>
        (await supportedStates(run.pool, RUN, plan)).find(
          (state) => state.operationKey === operationKey,
        )!,
      /** The checks sent, with the attempt each was journalled as. */
      checks: () =>
        run
          .rowsOf('intent')
          .filter(({ kind }) => kind === 'verify')
          .map(({ attempt: n, request_bytes: bytes }) => [n, JSON.parse(String(bytes))]),
      /** What each write's own reply established. */
      written: () => run.rowsOf('effect').map(({ certainty }) => certainty),
      outcomes: () => run.rowsOf('assessment').map(({ outcome }) => outcome),
      /** Each conflict's reason, with the request whose reply proves it. */
      conflicts: () =>
        run.rowsOf('conflict').map(({ reason, intent_id: proof }) => {
          const intent = run.rowsOf('intent').find(({ id }) => id === proof)!
          return [reason, JSON.parse(String(intent.request_bytes))]
        }),
    }
  }

  const parentCheck = { kind: 'get_part', step: 'effect_parent', pk: EXISTING_PART }

  /** A run whose update of the empty parameter was sent and its reply lost. */
  async function parameterReplyLost() {
    const run = startRun(steps.emptyParameter)
    await run.apply([partFound, emptyTemplateFound, emptyParameterListed, parameterUpdated(null)])
    const { certainty, remotePks } = await run.state()
    assert.deepEqual([certainty, remotePks], ['unknown', [EMPTY_PARAMETER]])
    return run
  }

  describe('an update interrupted before its result was kept', () => {
    /** The apply child killed with the write's intent committed, the write sent or not. */
    async function interrupted(phase: 'intent_committed' | 'response_received') {
      const run = startRun(steps.emptyParameter)
      const sent = phase === 'response_received' ? [parameterUpdated(null)] : []
      const crashed = run.crash(
        [partFound, emptyTemplateFound, emptyParameterListed, ...sent],
        phase,
      )
      await expect(crashed).rejects.toThrow('apply_child_killed')
      const { certainty, remotePks } = await run.state()
      assert.deepEqual([certainty, remotePks], ['unknown', [EMPTY_PARAMETER]])
      assert.deepEqual(run.written(), [])
      return run
    }

    test('is checked by the row it was sent to, and never sent again', async () => {
      for (const phase of ['intent_committed', 'response_received'] as const) {
        const run = await interrupted(phase)
        const row = emptyRow(fills.emptyParameter.value)

        await run.verify([{ call: PARAMETER_CALL, reply: { status: 200, body: row } }])

        assert.strictEqual((await run.state()).certainty, 'confirmed')
        assert.deepEqual(run.written(), ['unknown'], 'its write is kept as lost, once')
      }
    })

    test('stays unknown, and checkable again, while the row shows no value', async () => {
      const run = await interrupted('intent_committed')

      await run.verify([{ call: PARAMETER_CALL, reply: { status: 200, body: emptyRow('') } }])

      const { certainty, remotePks, verification } = await run.state()
      assert.deepEqual([certainty, remotePks], ['unknown', [EMPTY_PARAMETER]])
      assert.strictEqual(verification, 'missing_or_changed')
    })
  })

  test('checking a parameter gone with its Part settles it on the Part’s own reply', async () => {
    const run = await parameterReplyLost()
    assert.strictEqual(await run.verify([parameterGone, partGone]), 'continue')
    assert.deepEqual(run.checks(), [
      [1, { kind: 'parameter_fill', pk: EMPTY_PARAMETER }],
      [2, parentCheck],
    ])
    assert.deepEqual(run.outcomes(), ['missing_or_changed'])
    assert.deepEqual(run.conflicts(), [['part_missing', parentCheck]])
    assert.strictEqual((await run.state()).certainty, 'none')
  })

  test('checking a datasheet gone with its Part settles it on the Part’s own reply', async () => {
    const run = startRun(steps.datasheet)
    // The upload's reply names the attachment; the check that follows it is lost
    // (`own_read_lost`, mock-inventree/stock-and-files.ts), so the upload stays unknown.
    await run.apply([
      partFound,
      listed('list_part_attachments', []),
      datasheetUploaded(),
      { call: METADATA_CALL, reply: null },
    ])
    const uploaded = await run.state()
    assert.deepEqual([uploaded.certainty, uploaded.remotePks], ['unknown', [ATTACHMENT]])
    assert.deepEqual(run.written(), ['unknown'])

    assert.strictEqual(await run.verify([attachmentGone, partGone]), 'continue')
    const ownCheck = { kind: 'get_part_attachment', pk: ATTACHMENT, partPk: EXISTING_PART }
    assert.deepEqual(run.checks(), [
      [1, ownCheck],
      [2, ownCheck],
      [3, parentCheck],
    ])
    assert.deepEqual(run.conflicts(), [['attachment_parent_missing', parentCheck]])
    assert.strictEqual((await run.state()).certainty, 'none')
  })

  test('an upload whose reply is lost names no record to check', async () => {
    const run = startRun(steps.datasheet)
    // `attachment_drop` (mock-inventree/stock-and-files.ts): stored, and the connection dropped.
    await run.apply([
      partFound,
      listed('list_part_attachments', []),
      { ...datasheetUploaded(), reply: null },
    ])
    const { certainty, remotePks } = await run.state()
    assert.deepEqual([certainty, remotePks], ['unknown', []])
    await expect(run.verify([])).rejects.toThrow('unattributed_effect_not_verifiable')
  })

  test('a deleted parameter on a Part that still exists settles on its own reply', async () => {
    const run = await parameterReplyLost()
    await run.verify([parameterGone, partFound])
    const ownCheck = { kind: 'parameter_fill', pk: EMPTY_PARAMETER }
    assert.deepEqual(run.conflicts(), [['own_record_missing', ownCheck]])
    assert.strictEqual((await run.state()).certainty, 'none')
  })

  test('a parameter that reads back as sent is confirmed without reading its Part', async () => {
    const run = await parameterReplyLost()
    const row = emptyRow(fills.emptyParameter.value)
    await run.verify([{ call: PARAMETER_CALL, reply: { status: 200, body: row } }])
    assert.deepEqual(run.outcomes(), ['matches'])
    assert.deepEqual(run.conflicts(), [])
    assert.strictEqual((await run.state()).certainty, 'confirmed')
  })

  test('a checkbox is confirmed by the value InvenTree keeps for the word sent', async () => {
    for (const [data, outcome] of [
      ['True', 'matches'],
      ['False', 'missing_or_changed'],
    ]) {
      const run = await parameterReplyLost()
      const body = { ...emptyRow(data!), template_detail: { checkbox: true } }
      await run.verify([{ call: PARAMETER_CALL, reply: { status: 200, body } }])
      assert.deepEqual(run.outcomes(), [outcome])
    }
  })

  test('a new parameter is written once its Part shows none, and needs no check', async () => {
    // As InvenTree 1.5.0 was recorded to (`parameter_create.json`).
    const { template, value } = fills.newParameter
    const body = { template, model_type: 'part', model_id: EXISTING_PART, data: value }
    const run = startRun(steps.newParameter)
    const next = await run.apply([
      partFound,
      templateFound(fills.newParameter),
      listed('list_part_parameters', []),
      {
        call: ['sendParameterFill', { mode: 'create' }, canonical(body)],
        reply: { status: 201, body: { pk: '9101', ...body, model_type: 'part.part' } },
      },
    ])
    const { certainty, remotePks } = await run.state()
    assert.deepEqual([next, certainty, remotePks], ['continue', 'confirmed', ['9101']])
    assert.deepEqual(run.checks(), [])
  })

  test('an empty parameter is filled once its Part shows it empty, and needs no check', async () => {
    const run = startRun(steps.emptyParameter)
    const next = await run.apply([
      partFound,
      emptyTemplateFound,
      emptyParameterListed,
      parameterUpdated({ status: 200, body: emptyRow(fills.emptyParameter.value) }),
    ])
    const { certainty, remotePks } = await run.state()
    assert.deepEqual([next, certainty, remotePks], ['continue', 'confirmed', [EMPTY_PARAMETER]])
    assert.deepEqual(run.checks(), [])
  })

  test('a refused fill leaves the parameter as it was, and is neither checked nor sent again', async () => {
    const run = startRun(steps.emptyParameter)
    const refusal = { data: ['Could not convert 1% to ohm'] }
    const next = await run.apply([
      partFound,
      emptyTemplateFound,
      emptyParameterListed,
      parameterUpdated({ status: 400, body: refusal }),
    ])
    const { certainty, rejected, refusedFields } = await run.state()
    assert.deepEqual(
      [next, certainty, rejected, refusedFields],
      ['continue', 'none', true, ['data']],
    )
    assert.deepEqual(run.checks(), [])
  })

  test('nothing is written to a Part that InvenTree says is deleted', async () => {
    const run = startRun(steps.newParameter)
    assert.strictEqual(await run.apply([partGone]), 'stop')
    const { certainty, targetDeleted } = await run.state()
    assert.deepEqual([certainty, targetDeleted], ['none', true])
  })
})
