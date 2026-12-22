import { useSystemClock } from '#test/support/clocks.ts'
import { randomUUID } from 'node:crypto'
import { assert, expect, test, describe } from 'vitest'
import {
  partDestinationKey,
  partTransferKey,
} from '#/execution/attachments/part-attachment-plan.ts'
import { transaction } from '#/db/database.ts'
import { selectAttachmentRecovery } from '#/execution/attachments/attachment-recovery.service.ts'
import { logicalEffectKey, partSpecDigest } from '#/execution/effects/effects-plan.ts'
import {
  gapsFillKey,
  partImageKey,
  type StageEffectsPlanInput,
} from '#/execution/effects/stage-effects-plan.ts'
import { supportedEffectResultState } from '#/review/supported-effect-result.ts'
import {
  PART,
  PART_EFFECT_KINDS,
  partEffect,
  partEffectsFixture,
  ownModel,
  UNPROVING_OWN_READS,
  UNPROVING_PART_READS,
  type PartEffectKind,
  type PartEffects,
  type PartEffectsVersion,
} from '#test/support/part-effects.ts'

useSystemClock()

describe('deleted-part-effects', () => {
  const VERSIONS: readonly PartEffectsVersion[] = [3, 4]
  /** The conflict once both are gone: one for files, one for the Part's image and parameters. */
  const REASONS: Record<PartEffectKind, 'attachment_parent_missing' | 'part_missing'> = {
    part_attachment: 'attachment_parent_missing',
    datasheet_fill: 'attachment_parent_missing',
    part_image: 'part_missing',
    parameter_fill: 'part_missing',
    parameter_create: 'part_missing',
  }
  const EACH_EFFECT = VERSIONS.flatMap((version) =>
    PART_EFFECT_KINDS.map((kind) => ({ version, kind })),
  )

  async function stateOf(f: PartEffects, runId: string, key: string) {
    return (await f.states(runId)).find((state) => state.operationKey === key)!
  }

  async function offer(f: PartEffects, runId: string, key: string) {
    const states = await f.states(runId)
    const recoveryRequired = (await f.snapshot(runId)).state === 'recovery_required'
    return supportedEffectResultState(
      states.find((state) => state.operationKey === key)!,
      { inactive: true, recoveryRequired },
      states,
    )
  }

  async function writes(f: PartEffects) {
    return (await f.requests()).filter(
      (record) => record.method !== 'GET' && !record.path.startsWith('/api/barcode/'),
    )
  }

  async function verify(f: PartEffects, runId: string, key: string) {
    const recovery = await f.recover(runId, key, 'verify_effect')
    return f.apply(runId, { recoveryIds: [recovery] })
  }

  /** A run whose one Part effect was sent and left unknown with its PK, on a Part still there. */
  async function unknownEffect(f: PartEffects, version: PartEffectsVersion, kind: PartEffectKind) {
    const effect = await partEffect(f, version, kind)
    const { runId } = await f.reserve(effect.plan)
    await f.fixture.fake.fault(effect.uncertain)
    const result = await f.apply(runId)
    await f.fixture.fake.fault('none')
    assert.strictEqual(result.state, 'recovery_required')
    const state = await stateOf(f, runId, effect.key)
    assert.deepEqual(
      [state.certainty, state.conflict, state.remotePks.length],
      ['unknown', null, 1],
      'a Part that still exists settles nothing',
    )
    return { runId, key: effect.key }
  }

  /** A plan that creates a Part with one parameter, then its image or attachment and its stock. */
  async function createdPartPlan(
    f: PartEffects,
    kind: 'part_image' | 'part_attachment' | 'both',
    name = 'New crystal 16 MHz',
    subject = f.capture.partId,
    lot: 'a' | 'b' = 'a',
  ) {
    async function observe<M extends 'category' | 'parameter_template' | 'category_parameter'>(
      model: M,
      pk: string,
    ) {
      const path = `/batches/${f.capture.batch.id}/observations`
      const observed = await f.fixture.http(path, { model, pk })
      assert.strictEqual(observed.status, 201, JSON.stringify(observed.value))
      const target = observed.value.target_context_id as string
      return { observation_id: observed.value.id as string, target_context_id: target, model, pk }
    }

    const spec = {
      name,
      category: await observe('category', '81'),
      parameters: [
        {
          template: await observe('parameter_template', '201'),
          category_mapping: await observe('category_parameter', '301'),
          value: '16 MHz',
        },
      ],
      manufacturer: null,
      supplier: null,
      tags: [],
    }
    const createKey = logicalEffectKey(subject, 'create_part')
    const evidence = await f.seedVersion('image/png', Buffer.from(`${name} photo`))
    const part = { subjectId: subject, spec, specDigest: partSpecDigest(spec), prior: null }
    const created = { partSubjectId: subject, part: null, partOperationKey: createKey }
    const image = { ...created, version: evidence, expected: { image: null } }
    const transfer = {
      ...created,
      artifactKey: randomUUID(),
      destinationKey: partDestinationKey(subject, null, part),
      version: evidence,
      prior: null,
    }
    const fields: Partial<StageEffectsPlanInput> = {
      parts: [part],
      operations: [f.stock(lot, { part: null, partOperationKey: createKey })],
      evidence: [evidence],
      partImages: kind === 'part_attachment' ? [] : [image],
      partAttachments: kind === 'part_image' ? [] : [transfer],
    }
    return {
      fields,
      createKey,
      parameterKey: logicalEffectKey(subject, 'parameter', '201'),
      imageKey: partImageKey(image),
      attachmentKey: partTransferKey(transfer),
    }
  }

  /** Applies until `done` says the run has got far enough, then stops it as a supervisor does. */
  async function applyUntil(f: PartEffects, runId: string, done: () => boolean | Promise<boolean>) {
    let stopping = await done()
    await f
      .apply(runId, {
        stopped: () => stopping,
        checkpoint: async (phase, kind) => {
          stopping ||= phase === 'result_committed' && kind === 'create' && (await done())
        },
      })
      .catch((error: Error) => assert.match(error.message, /stop/))
  }

  /** An effect never sent on a record proven deleted: truthful, never offered and never sent. */
  async function assertNeverSent(f: PartEffects, runId: string, key: string) {
    const state = await stateOf(f, runId, key)
    assert.deepEqual([state.certainty, state.targetDeleted], ['none', true], state.kind)
    assert.deepEqual(await offer(f, runId, key), { recovery_action: null, target_deleted: true })
    await expect(f.recover(runId, key, 'resume_effect')).rejects.toThrow(
      /effect_create_not_recoverable/,
    )
  }

  /** A later round of the same source, for a lot the first run didn't approve. */
  function laterRun(f: PartEffects) {
    return f.reserve({ operations: [f.stock('b', { part: '29' })] })
  }

  for (const { version, kind } of EACH_EFFECT) {
    test(
      `an unknown /${version} ${kind} whose Part was deleted settles, and the source is free again`,
      { timeout: 120000 },
      async () => {
        const f = await partEffectsFixture(version)
        try {
          const { runId, key } = await unknownEffect(f, version, kind)
          const sent = (await writes(f)).length
          await f.fixture.fake.deletePart(PART)
          await expect(laterRun(f)).rejects.toThrow(/source_history_unsettled|source_reserved/)

          const result = await verify(f, runId, key)

          assert.strictEqual(result.state, 'settled_incomplete', JSON.stringify(result))
          const state = await stateOf(f, runId, key)
          assert.deepEqual([state.certainty, state.conflict], ['none', REASONS[kind]])
          assert.deepEqual(await offer(f, runId, key), {
            recovery_action: null,
            conflict: REASONS[kind],
          })
          await expect(f.recover(runId, key, 'verify_effect')).rejects.toThrow(
            /effect_conflict_recorded/,
          )
          await expect(f.recover(runId, key, 'resume_effect')).rejects.toThrow(
            /effect_conflict_recorded/,
          )
          assert.strictEqual((await writes(f)).length, sent, 'nothing is sent again')

          const later = await laterRun(f)
          const applied = await f.apply(later.runId)
          assert.strictEqual(applied.state, 'settled_complete', JSON.stringify(applied))
        } finally {
          await f.dispose()
        }
      },
    )
  }

  for (const { version, kind } of EACH_EFFECT) {
    test(
      `an unknown /${version} ${kind} stays unknown and verifiable while its Part read proves nothing`,
      { timeout: 180000 },
      async () => {
        const f = await partEffectsFixture(version)
        try {
          const { runId, key } = await unknownEffect(f, version, kind)
          const sent = (await writes(f)).length
          await f.fixture.fake.deletePart(PART)
          for (const answer of UNPROVING_PART_READS) {
            await f.fixture.fake.fault(answer)
            const result = await verify(f, runId, key)
            await f.fixture.fake.fault('none')
            assert.strictEqual(result.state, 'recovery_required', answer)
            const state = await stateOf(f, runId, key)
            assert.deepEqual([state.certainty, state.conflict], ['unknown', null], answer)
            assert.deepEqual(
              await offer(f, runId, key),
              { recovery_action: 'verify_effect' },
              answer,
            )
          }
          const settled = await verify(f, runId, key)
          assert.strictEqual(settled.state, 'settled_incomplete', 'the recorded 404 settles it')
          assert.strictEqual((await stateOf(f, runId, key)).conflict, REASONS[kind])
          assert.strictEqual((await writes(f)).length, sent, 'nothing is sent again')
        } finally {
          await f.dispose()
        }
      },
    )
  }

  /** The effects that make or fill a record of their own, which can outlive the Part. */
  const OWN_RECORDS = EACH_EFFECT.flatMap(({ version, kind }) => {
    const model = ownModel(kind)
    return model ? [{ version, kind, model } as const] : []
  })

  /** The run still needs its check, and its source still refuses a later round. */
  async function assertStillUnknown(f: PartEffects, runId: string, key: string, why: string) {
    const state = await stateOf(f, runId, key)
    assert.deepEqual([state.certainty, state.conflict], ['unknown', null], why)
    assert.deepEqual(await offer(f, runId, key), { recovery_action: 'verify_effect' }, why)
    await expect(laterRun(f), why).rejects.toThrow(/source_history_unsettled|source_reserved/)
  }

  for (const { version, kind } of OWN_RECORDS) {
    test(
      `an unknown /${version} ${kind} whose own read proves nothing stays unknown, its Part deleted`,
      { timeout: 180000 },
      async () => {
        const f = await partEffectsFixture(version)
        try {
          const { runId, key } = await unknownEffect(f, version, kind)
          await f.fixture.fake.deletePart(PART)
          for (const answer of UNPROVING_OWN_READS) {
            await f.fixture.fake.fault(answer)
            await verify(f, runId, key)
            await f.fixture.fake.fault('none')
            await assertStillUnknown(f, runId, key, answer)
          }
          const settled = await verify(f, runId, key)
          assert.strictEqual(settled.state, 'settled_incomplete', 'both deleted-record 404s')
          assert.strictEqual((await stateOf(f, runId, key)).conflict, REASONS[kind])
        } finally {
          await f.dispose()
        }
      },
    )
  }

  test(
    'an attachment whose download answers a 404 too large to keep stays verifiable, then confirms',
    { timeout: 120000 },
    async () => {
      const f = await partEffectsFixture(4)
      try {
        const { runId, key } = await unknownEffect(f, 4, 'part_attachment')
        await f.fixture.fake.fault('attachment_large_404')
        await verify(f, runId, key)
        await f.fixture.fake.fault('none')
        const { rows } = await f.fixture.db.pool.query(
          `SELECT r.response_size FROM executor_supported_result r
           JOIN executor_supported_intent i ON i.id=r.intent_id
           WHERE i.run_id=$1 AND r.status=404 AND r.response_bytes IS NULL`,
          [runId],
        )
        assert.deepEqual(rows, [{ response_size: '70000' }], 'the journal kept no body')
        await assertStillUnknown(f, runId, key, 'a 404 page')

        await verify(f, runId, key)

        const state = await stateOf(f, runId, key)
        assert.deepEqual([state.certainty, state.conflict], ['confirmed', null])
      } finally {
        await f.dispose()
      }
    },
  )

  // A filled parameter row always goes with its Part: a `PATCH` creates no row.
  const ORPHANS = OWN_RECORDS.filter(({ kind }) => kind !== 'parameter_fill')

  /** An unknown effect whose write InvenTree stored after its Part was deleted, with its PK. */
  async function storedAfterDeletion(
    f: PartEffects,
    { version, kind, model }: (typeof ORPHANS)[number],
  ) {
    const { plan, key, uncertain } = await partEffect(f, version, kind)
    const { runId } = await f.reserve(plan)
    await f.fixture.fake.fault(uncertain)
    let deleted = false
    await f.apply(runId, {
      checkpoint: async (phase, request) => {
        if (phase === 'intent_committed' && request === 'create' && !deleted) {
          deleted = true
          await f.fixture.fake.deletePart(PART)
        }
      },
    })
    await f.fixture.fake.fault('none')
    assert.ok(deleted)
    const [pk] = (await stateOf(f, runId, key)).remotePks
    assert.ok(await f.fixture.fake.ownRecordExists(model, pk), 'the row is on no Part')
    await assertStillUnknown(f, runId, key, 'the Part is gone, the row is not')
    return { runId, key, pk }
  }

  for (const orphan of ORPHANS) {
    test(
      `a /${orphan.version} ${orphan.kind} stored after its Part was deleted confirms when it reads back as sent`,
      { timeout: 120000 },
      async () => {
        const f = await partEffectsFixture(orphan.version)
        try {
          const { runId, key } = await storedAfterDeletion(f, orphan)
          const sent = (await writes(f)).length

          const result = await verify(f, runId, key)

          assert.notStrictEqual(result.state, 'recovery_required')
          const state = await stateOf(f, runId, key)
          assert.deepEqual([state.certainty, state.conflict], ['confirmed', null])
          assert.strictEqual((await writes(f)).length, sent, 'nothing is sent again')
          await laterRun(f)
        } finally {
          await f.dispose()
        }
      },
    )
  }

  for (const orphan of ORPHANS) {
    const { version, kind, model } = orphan
    test(
      `a /${version} ${kind} stored after its Part was deleted, then changed, stays unknown until it is deleted too`,
      { timeout: 120000 },
      async () => {
        const f = await partEffectsFixture(version)
        try {
          const { runId, key, pk } = await storedAfterDeletion(f, orphan)

          await f.fixture.fake.changeOwnRecord(model, pk)
          await verify(f, runId, key)
          await assertStillUnknown(f, runId, key, 'a changed row still exists')

          await f.fixture.fake.deleteOwnRecord(model, pk)
          assert.strictEqual((await verify(f, runId, key)).state, 'settled_incomplete')
          assert.strictEqual((await stateOf(f, runId, key)).conflict, REASONS[kind])
        } finally {
          await f.dispose()
        }
      },
    )
  }

  for (const { version, kind, model } of OWN_RECORDS) {
    test(
      `an unknown /${version} ${kind} deleted on its own settles only once its Part goes too`,
      { timeout: 120000 },
      async () => {
        const f = await partEffectsFixture(version)
        try {
          const { runId, key } = await unknownEffect(f, version, kind)
          await f.fixture.fake.deleteOwnRecord(model, (await stateOf(f, runId, key)).remotePks[0])
          await verify(f, runId, key)
          await assertStillUnknown(f, runId, key, 'the Part still exists')
          await f.fixture.fake.deletePart(PART)
          assert.strictEqual((await verify(f, runId, key)).state, 'settled_incomplete')
          assert.strictEqual((await stateOf(f, runId, key)).conflict, REASONS[kind])
        } finally {
          await f.dispose()
        }
      },
    )
  }

  for (const { version, kind } of EACH_EFFECT) {
    test(
      `an unknown /${version} ${kind} whose Part still exists stays unknown, then confirms`,
      { timeout: 120000 },
      async () => {
        const f = await partEffectsFixture(version)
        try {
          const { runId, key } = await unknownEffect(f, version, kind)
          const effect = await verify(f, runId, key)
          // A dropped or misread reply hid a write that landed, so a clean check confirms it.
          assert.notStrictEqual(effect.state, 'recovery_required')
          const state = await stateOf(f, runId, key)
          assert.deepEqual([state.certainty, state.conflict], ['confirmed', null])

          await f.fixture.fake.deletePart(PART)
          await verify(f, runId, key)
          const inspected = await stateOf(f, runId, key)
          assert.deepEqual(
            [inspected.certainty, inspected.verification, inspected.conflict],
            ['confirmed', 'missing_or_changed', null],
            'a confirmed effect stays confirmed after its Part goes',
          )
        } finally {
          await f.dispose()
        }
      },
    )
  }

  for (const version of VERSIONS) {
    test(
      `a /${version} Part image and attachment settle after their created Part was inspected as missing`,
      { timeout: 180000 },
      async () => {
        for (const kind of ['part_image', 'part_attachment'] as const) {
          const f = await partEffectsFixture(version)
          try {
            const { fields, createKey } = await createdPartPlan(f, kind)
            const isImage = kind === 'part_image'
            const { runId, plan } = await f.reserve(fields)
            const key = isImage
              ? partImageKey(plan.partImages![0])
              : partTransferKey(plan.partAttachments[0])
            await f.fixture.fake.fault((await partEffect(f, version, kind)).uncertain)
            await f.apply(runId)
            await f.fixture.fake.fault('none')
            assert.strictEqual((await stateOf(f, runId, key)).certainty, 'unknown')
            const [createdPk] = (await stateOf(f, runId, createKey)).remotePks
            await f.fixture.fake.deletePart(createdPk)

            // The operator may check the Part's own create first.
            await verify(f, runId, createKey)
            assert.strictEqual(
              (await stateOf(f, runId, createKey)).verification,
              'missing_or_changed',
            )
            assert.strictEqual((await offer(f, runId, key)).recovery_action, 'verify_effect')
            const result = await verify(f, runId, key)
            assert.strictEqual(result.state, 'settled_incomplete', kind)
            assert.strictEqual((await stateOf(f, runId, key)).conflict, REASONS[kind])
          } finally {
            await f.dispose()
          }
        }
      },
    )
  }

  for (const version of VERSIONS) {
    test(
      `a settled /${version} effect lets the run’s other lines go on, and its unsent siblings send nothing`,
      { timeout: 120000 },
      async () => {
        const f = await partEffectsFixture(version)
        try {
          const datasheet = await partEffect(f, version, 'datasheet_fill')
          const parameter = await partEffect(f, version, 'parameter_fill')
          const { runId } = await f.reserve({
            ...datasheet.plan,
            gapsFills: [...(datasheet.plan.gapsFills ?? []), ...(parameter.plan.gapsFills ?? [])],
            operations: [f.stock('a'), f.stock('b', { part: '29' })],
          })
          await f.fixture.fake.fault(datasheet.uncertain)
          await f.apply(runId)
          await f.fixture.fake.fault('none')
          await f.fixture.fake.deletePart(PART)
          const verified = await verify(f, runId, datasheet.key)
          assert.strictEqual(verified.state, 'settled_incomplete')

          await assertNeverSent(f, runId, parameter.key)
          await assertNeverSent(f, runId, f.capture.a.id)
          assert.strictEqual((await f.requests('PATCH')).length, 0)

          const line = await f.recover(runId, f.capture.b.id, 'resume_effect')
          await f.apply(runId, { recoveryIds: [line] })
          assert.strictEqual((await stateOf(f, runId, f.capture.b.id)).certainty, 'confirmed')
          assert.strictEqual((await f.requests('POST', '/api/attachment/')).length, 1)
        } finally {
          await f.dispose()
        }
      },
    )
  }

  for (const { version, kind } of EACH_EFFECT) {
    test(
      `a /${version} ${kind} check stopped before its settle is recorded settles on the next one`,
      { timeout: 120000 },
      async () => {
        const f = await partEffectsFixture(version)
        try {
          const { runId, key } = await unknownEffect(f, version, kind)
          await f.fixture.fake.deletePart(PART)
          const recovery = await f.recover(runId, key, 'verify_effect')
          let results = 0
          await expect(
            f.apply(runId, {
              recoveryIds: [recovery],
              checkpoint: async (phase) => {
                results += phase === 'result_committed' ? 1 : 0
                // The effect's own read, then its Part's.
                if (results === 2) {
                  throw new Error('writer_interrupted')
                }
              },
            }),
          ).rejects.toThrow(/writer_interrupted/)
          const interrupted = await stateOf(f, runId, key)
          assert.deepEqual([interrupted.certainty, interrupted.conflict], ['unknown', null])
          assert.strictEqual((await offer(f, runId, key)).recovery_action, 'verify_effect')
          assert.strictEqual((await verify(f, runId, key)).state, 'settled_incomplete')
          assert.strictEqual((await stateOf(f, runId, key)).conflict, REASONS[kind])
        } finally {
          await f.dispose()
        }
      },
    )
  }

  test('a Part deleted between a write and its check settles in the same run', async () => {
    for (const version of VERSIONS) {
      const f = await partEffectsFixture(version)
      try {
        const effect = await partEffect(f, version, 'datasheet_fill')
        const { runId } = await f.reserve(effect.plan)
        await f.apply(runId, {
          checkpoint: async (phase, kind) => {
            if (phase === 'result_committed' && kind === 'create') {
              await f.fixture.fake.deletePart(PART)
            }
          },
        })
        const state = await stateOf(f, runId, gapsFillKey(effect.plan.gapsFills![0]))
        assert.deepEqual([state.certainty, state.conflict], ['none', 'attachment_parent_missing'])
      } finally {
        await f.dispose()
      }
    }
  })

  for (const version of VERSIONS) {
    test(
      `a /${version} Part this run created and InvenTree deleted takes no more of its writes`,
      { timeout: 180000 },
      async () => {
        for (const proof of ['attachment', 'image', 'create'] as const) {
          const f = await partEffectsFixture(version)
          try {
            const made = await createdPartPlan(f, 'both')
            const { runId } = await f.reserve(made.fields)
            await applyUntil(f, runId, async () => {
              return (await stateOf(f, runId, made.createKey)).certainty === 'confirmed'
            })
            const sent = proof === 'image' ? made.imageKey : made.attachmentKey
            const kind = proof === 'image' ? 'part_image' : 'part_attachment'
            const unsent = [made.parameterKey, made.imageKey, made.attachmentKey, f.capture.a.id]
            await f.fixture.fake.fault((await partEffect(f, version, kind)).uncertain)
            // Selected while the Part was still there, and dispatched only after it was deleted.
            const stale = await f.recover(runId, made.parameterKey, 'resume_effect')
            const resume = await f.recover(runId, sent, 'resume_effect')
            await f.apply(runId, { recoveryIds: [resume] })
            await f.fixture.fake.fault('none')
            const writesBefore = (await writes(f)).length
            const [pk] = (await stateOf(f, runId, made.createKey)).remotePks
            await f.fixture.fake.deletePart(pk)

            if (proof === 'create') {
              await verify(f, runId, made.createKey)
              assert.strictEqual((await stateOf(f, runId, made.createKey)).recordDeleted, true)
            }
            const result = await verify(f, runId, sent)

            assert.strictEqual(result.state, 'settled_incomplete', proof)
            const create = await stateOf(f, runId, made.createKey)
            assert.deepEqual([create.certainty, create.recordDeleted], ['confirmed', true], proof)
            for (const key of unsent.filter((item) => item !== sent)) {
              await assertNeverSent(f, runId, key)
            }
            await f.apply(runId, { recoveryIds: [stale] })
            assert.strictEqual((await writes(f)).length, writesBefore, proof)
            await laterRun(f)
          } finally {
            await f.dispose()
          }
        }
      },
    )
  }

  for (const { version, kind } of EACH_EFFECT) {
    test(
      `once a /${version} ${kind} proves its existing Part deleted, no other effect is sent to it`,
      { timeout: 180000 },
      async () => {
        const f = await partEffectsFixture(version)
        try {
          const effects = await Promise.all(
            PART_EFFECT_KINDS.map((item) => partEffect(f, version, item)),
          )
          const { runId } = await f.reserve({
            evidence: effects.flatMap((effect) => effect.plan.evidence ?? []),
            partAttachments: effects.flatMap((effect) => effect.plan.partAttachments ?? []),
            partImages: effects.flatMap((effect) => effect.plan.partImages ?? []),
            gapsFills: effects.flatMap((effect) => effect.plan.gapsFills ?? []),
          })
          await applyUntil(f, runId, () => true)
          const proof = effects[PART_EFFECT_KINDS.indexOf(kind)]
          await f.fixture.fake.fault(proof.uncertain)
          const resume = await f.recover(runId, proof.key, 'resume_effect')
          await f.apply(runId, { recoveryIds: [resume] })
          await f.fixture.fake.fault('none')
          await f.fixture.fake.deletePart(PART)
          const sent = (await writes(f)).length

          await verify(f, runId, proof.key)

          assert.strictEqual((await stateOf(f, runId, proof.key)).conflict, REASONS[kind])
          for (const effect of effects.filter((item) => item !== proof)) {
            await assertNeverSent(f, runId, effect.key)
          }
          await assertNeverSent(f, runId, f.capture.a.id)
          assert.strictEqual((await writes(f)).length, sent)
          await laterRun(f)
        } finally {
          await f.dispose()
        }
      },
    )
  }

  for (const version of VERSIONS) {
    test(
      `a Part deleted between two /${version} writes to it stops the second and settles the run`,
      { timeout: 120000 },
      async () => {
        const f = await partEffectsFixture(version)
        try {
          const datasheet = await partEffect(f, version, 'datasheet_fill')
          const attachment = await partEffect(f, version, 'part_attachment')
          const { runId } = await f.reserve({
            evidence: [...datasheet.plan.evidence!, ...attachment.plan.evidence!],
            partAttachments: attachment.plan.partAttachments,
            gapsFills: datasheet.plan.gapsFills,
          })
          let deleted = false
          const result = await f.apply(runId, {
            checkpoint: async () => {
              const first = await stateOf(f, runId, attachment.key)
              if (!deleted && first.certainty === 'confirmed') {
                deleted = true
                await f.fixture.fake.deletePart(PART)
              }
            },
          })
          assert.ok(deleted)
          assert.strictEqual(result.state, 'settled_incomplete')
          assert.strictEqual((await stateOf(f, runId, attachment.key)).certainty, 'confirmed')
          assert.strictEqual((await f.requests('POST', '/api/attachment/')).length, 1)
          await assertNeverSent(f, runId, datasheet.key)
          await laterRun(f)
        } finally {
          await f.dispose()
        }
      },
    )
  }

  for (const version of VERSIONS) {
    test(
      `one deleted Part of a /${version} run leaves the run’s other new Part usable`,
      { timeout: 180000 },
      async () => {
        const f = await partEffectsFixture(version)
        try {
          await f.capture.edit({ kind: 'add_part', label: 'Second Part' })
          const second = f.capture.batch.parts.find((part) => part.id !== f.capture.partId)!
          const gone = await createdPartPlan(f, 'part_attachment')
          const kept = await createdPartPlan(f, 'part_attachment', 'Kept Part', second.id, 'b')
          const { runId } = await f.reserve({
            parts: [...gone.fields.parts!, ...kept.fields.parts!],
            operations: [...gone.fields.operations!, ...kept.fields.operations!],
            evidence: [...gone.fields.evidence!, ...kept.fields.evidence!],
            partAttachments: [...gone.fields.partAttachments!, ...kept.fields.partAttachments!],
          })
          await applyUntil(f, runId, async () => {
            const made = [gone.createKey, kept.createKey].map((key) => stateOf(f, runId, key))
            return (await Promise.all(made)).every((state) => state.certainty === 'confirmed')
          })
          for (const effect of ['resume_effect', 'verify_effect'] as const) {
            const wrong = version === 3 ? 'part_attachment_wrong_content' : 'attachment_wrong_bytes'
            await f.fixture.fake.fault(effect === 'resume_effect' ? wrong : 'none')
            const recovery = await f.recover(runId, gone.attachmentKey, effect)
            await f.apply(runId, { recoveryIds: [recovery] })
            await f.fixture.fake.deletePart((await stateOf(f, runId, gone.createKey)).remotePks[0])
          }
          assert.strictEqual(
            (await stateOf(f, runId, gone.attachmentKey)).conflict,
            'attachment_parent_missing',
          )
          await assertNeverSent(f, runId, f.capture.a.id)

          const other = await stateOf(f, runId, kept.createKey)
          assert.strictEqual(other.recordDeleted, false)
          for (const key of [kept.parameterKey, kept.attachmentKey, f.capture.b.id]) {
            if ((await stateOf(f, runId, key)).certainty === 'none') {
              const resume = await f.recover(runId, key, 'resume_effect')
              await f.apply(runId, { recoveryIds: [resume] })
            }
            assert.strictEqual((await stateOf(f, runId, key)).certainty, 'confirmed', key)
          }
        } finally {
          await f.dispose()
        }
      },
    )
  }

  test('a /3 stock attachment, whose executor is separate, stays unknown when its Part is deleted', async () => {
    const f = await partEffectsFixture(3)
    try {
      const evidence = await f.seedVersion('image/png', Buffer.from('synthetic stock photo'))
      const line = f.stock('a')
      const { runId } = await f.reserve({
        operations: [line],
        evidence: [evidence],
        attachments: [
          {
            ...evidence,
            artifactKey: randomUUID(),
            stockOperationKey: line.operationKey,
            destination: 'stock_attachment' as const,
          },
        ],
      })
      await f.fixture.fake.fault('attachment_changed_content')
      const sent = await f.apply(runId)
      await f.fixture.fake.fault('none')
      assert.strictEqual(sent.attachments[0].certainty, 'unknown')
      assert.strictEqual((await f.fixture.fake.stocks()).length, 1)

      await f.fixture.fake.deletePart(PART)

      assert.strictEqual((await f.fixture.fake.stocks()).length, 0, 'its stock goes with it')
      const check = await transaction(f.fixture.db.pool, (client) =>
        selectAttachmentRecovery(
          client,
          runId,
          sent.attachments[0].artifactKey,
          f.fixture.identity.actor,
        ),
      )
      const after = await f.apply(runId, { recoveryIds: [check] })
      assert.strictEqual(after.state, 'recovery_required')
      assert.strictEqual(after.attachments[0].certainty, 'unknown')
    } finally {
      await f.dispose()
    }
  })
})
