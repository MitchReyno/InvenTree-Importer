import { useSystemClock } from '#test/support/clocks.ts'
import { randomUUID } from 'node:crypto'
import { assert, expect, test, describe } from 'vitest'
import {
  partDestinationKey,
  partTransferKey,
} from '#/execution/attachments/part-attachment-plan.ts'
import { logicalEffectKey, partSpecDigest } from '#/execution/effects/effects-plan.ts'
import { gapsFillKey, partImageKey } from '#/execution/effects/stage-effects-plan.ts'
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
  /** An attachment can't outlive its Part; an image or a parameter is a write to the Part itself. */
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

  // A filled parameter row always goes with its Part: a `PATCH` creates no row.
  const ORPHANS = OWN_RECORDS.filter(({ kind }) => kind !== 'parameter_fill')
  for (const { version, kind, model } of ORPHANS) {
    test(
      `a /${version} ${kind} stored after its Part was deleted never settles as gone`,
      { timeout: 120000 },
      async () => {
        const f = await partEffectsFixture(version)
        try {
          const effect = await partEffect(f, version, kind)
          const { runId } = await f.reserve(effect.plan)
          await f.fixture.fake.fault(effect.uncertain)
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
          const [pk] = (await stateOf(f, runId, effect.key)).remotePks
          assert.ok(await f.fixture.fake.ownRecordExists(model, pk), 'the row is on no Part')
          await assertStillUnknown(f, runId, effect.key, 'the Part is gone, the row is not')

          await f.fixture.fake.changeOwnRecord(model, pk)
          await verify(f, runId, effect.key)
          await assertStillUnknown(f, runId, effect.key, 'a changed row still exists')

          await f.fixture.fake.deleteOwnRecord(model, pk)
          assert.strictEqual((await verify(f, runId, effect.key)).state, 'settled_incomplete')
          assert.strictEqual((await stateOf(f, runId, effect.key)).conflict, REASONS[kind])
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
            const observed = await f.fixture.http(`/batches/${f.capture.batch.id}/observations`, {
              model: 'category',
              pk: '81',
            })
            const subject = f.capture.partId
            const createKey = logicalEffectKey(subject, 'create_part')
            const spec = {
              name: 'New crystal 16 MHz',
              category: {
                observation_id: observed.value.id,
                target_context_id: observed.value.target_context_id,
                model: 'category' as const,
                pk: '81',
              },
              parameters: [],
              manufacturer: null,
              supplier: null,
              tags: [],
            }
            const evidence = await f.seedVersion('image/png', Buffer.from('created Part photo'))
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
            const isImage = kind === 'part_image'
            const { runId, plan } = await f.reserve({
              parts: [part],
              operations: [f.stock('a', { part: null, partOperationKey: createKey })],
              evidence: [evidence],
              partImages: isImage ? [image] : [],
              partAttachments: isImage ? [] : [transfer],
            })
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

          const sibling = await f.recover(runId, parameter.key, 'resume_effect')
          const resumed = await f.apply(runId, { recoveryIds: [sibling] })
          assert.strictEqual(resumed.state, 'settled_incomplete')
          assert.strictEqual((await f.requests('PATCH')).length, 0, 'the re-read finds no Part')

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
})
