import { useSystemClock } from '#test/support/clocks.ts'
import { assert, expect, test, describe } from 'vitest'
import { randomUUID } from 'node:crypto'
import { transaction } from '#/db/database.ts'
import { reserveApprovedStock } from '#/execution/authority.service.ts'
import { logicalEffectKey, partSpecDigest } from '#/execution/effects/effects-plan.ts'
import {
  buildStageEffectsPlan,
  gapsFillKey,
  partImageKey,
} from '#/execution/effects/stage-effects-plan.ts'
import { supportedEffectResultState } from '#/review/supported-effect-result.ts'
import { manualFixture } from '#test/support/manual.ts'
import { stageEffectsFixture } from '#test/support/stage-effects.ts'
import type { MediaPlanEvidence } from '#/execution/media-plan.ts'

useSystemClock()

describe('stage-effects', () => {
  const pdf = (label: string) => Buffer.from(`%PDF-1.7\n% ${label}\n%%EOF\n`)
  const image = (label: string) => Buffer.from(`synthetic image ${label}`)

  type Stage = Awaited<ReturnType<typeof stageEffectsFixture>>

  async function existingPart(stage: Stage, fields: { image?: string | null; link?: string } = {}) {
    await stage.fixture.fake.seedMatch({
      parts: [{ pk: 144, name: 'RES-0144', image: fields.image ?? null, link: fields.link }],
    })
  }

  function partImage(stage: Stage, version: Awaited<ReturnType<Stage['seedVersion']>>) {
    return {
      partSubjectId: stage.capture.partId,
      part: '144',
      partOperationKey: null,
      version,
      expected: { image: null },
    }
  }

  test(
    'a /3 plan is refused before transport by an earlier deployment or an earlier runner',
    { timeout: 120000 },
    async () => {
      const stage = await stageEffectsFixture()
      try {
        await existingPart(stage)
        const version = await stage.seedVersion('image/png', image('part'))
        const { runId } = await stage.reserve({
          evidence: [version],
          partImages: [partImage(stage, version)],
        })
        const before = (await stage.requests()).length
        for (const runnerCapability of ['owned-fake-effects/1', 'owned-fake-effects/2'] as const) {
          await expect(stage.apply(runId, { runnerCapability })).rejects.toThrow(
            /effects_apply_capability_unavailable/,
          )
        }
        assert.strictEqual((await stage.requests()).length, before, 'no request reaches the fake')
      } finally {
        await stage.dispose()
      }
      for (const option of [{ effects: true }, { records: true }] as const) {
        const earlier = await manualFixture({ media: true, ...option })
        try {
          const capture = await earlier.seedCapture()
          const deployment = (
            await earlier.db.pool.query('SELECT * FROM executor_deployment WHERE id=$1', [
              earlier.runnerConfig.deploymentId,
            ])
          ).rows[0]
          const source = (
            await earlier.db.pool.query(
              `SELECT s.source_id,s.original_key FROM executor_source s
             JOIN capture_batch b ON b.source_id=s.source_id WHERE b.id=$1`,
              [capture.batch.id],
            )
          ).rows[0]
          const built = buildStageEffectsPlan({
            deploymentId: deployment.id,
            targetId: deployment.target_id,
            contextId: deployment.context_id,
            epoch: deployment.epoch,
            continuity: deployment.continuity,
            sourceId: source.source_id,
            originalSourceKey: source.original_key,
            mediaConfigured: true,
            mediaInputsDigest: 'e'.repeat(64),
            parts: [],
            partAttachments: [],
            locations: [],
            companies: [],
            operations: [
              {
                operationKey: capture.a.id,
                contributionKey: capture.a.contribution_key,
                part: '29',
                partOperationKey: null,
                location: '43',
                locationOperationKey: null,
                quantity: '17',
                barcode: `bi1:${source.original_key}:${capture.a.contribution_key}`,
              },
            ],
            evidence: [],
            attachments: [],
            partImages: [],
            gapsFills: [],
          })
          await expect(
            transaction(earlier.db.pool, (client) =>
              reserveApprovedStock(client, {
                approvalId: randomUUID(),
                preparationId: randomUUID(),
                runId: randomUUID(),
                commandId: randomUUID(),
                actorId: earlier.identity.actor,
                bytes: built.bytes,
                digest: built.digest,
              }),
            ),
          ).rejects.toThrow(/deployment_binding_mismatch/)
          assert.strictEqual(
            (await earlier.fake.records()).filter((r) => r.method !== 'GET').length,
            0,
          )
        } finally {
          await earlier.dispose()
        }
      }
    },
  )

  test(
    'an existing Part without an image gets one, then its stock and stock image, under the /3 runner',
    { timeout: 120000 },
    async () => {
      const stage = await stageEffectsFixture()
      try {
        await existingPart(stage)
        const partVersion = await stage.seedVersion('image/png', image('part'))
        const stockVersion = await stage.seedVersion('image/png', image('stock'))
        const operation = stage.stock('a')
        const { runId, plan } = await stage.reserve({
          operations: [operation],
          evidence: [partVersion, stockVersion],
          attachments: [
            {
              ...stockVersion,
              artifactKey: randomUUID(),
              stockOperationKey: operation.operationKey,
              destination: 'stock_attachment',
            },
          ],
          partImages: [partImage(stage, partVersion)],
        })
        const result = await stage.apply(runId)
        assert.strictEqual(result.state, 'settled_complete', JSON.stringify(result))
        const writes = (await stage.requests()).filter((record) => record.method !== 'GET')
        assert.deepEqual(
          writes.map((record) => `${record.method} ${record.path}`),
          ['PATCH /api/part/144/', 'POST /api/stock/', 'POST /api/stock/attachment/'],
        )
        assert.ok(writes[0].body.includes(image('part')), 'the approved bytes are uploaded')
        assert.ok(
          (await stage.requests('GET')).some((record) =>
            record.path.startsWith('/media/part_images/'),
          ),
          'the image is confirmed by downloading it',
        )
        const reads = (await stage.requests('GET')).map((record) => record.path)
        assert.ok(
          reads.indexOf('/api/part/144/') < reads.length,
          'the image is re-read just before the upload',
        )
        const states = await stage.states(runId)
        const effect = states.find(
          (state) => state.operationKey === partImageKey(plan.partImages![0]),
        )!
        assert.strictEqual(effect.certainty, 'confirmed')
        assert.deepEqual(effect.remotePks, ['144'])
        assert.strictEqual(effect.conflict, null)
        const stored = await stage.fixture.db.pool.query(
          'SELECT image FROM fake_match_part WHERE pk=144',
        )
        assert.match(stored.rows[0].image, /^\/media\/part_images\//)
      } finally {
        await stage.dispose()
      }
    },
  )

  test(
    'a Part created in the run gets its image after the create',
    { timeout: 120000 },
    async () => {
      const stage = await stageEffectsFixture()
      try {
        const version = await stage.seedVersion('image/jpeg', image('created'))
        const observed = await stage.fixture.http(
          `/batches/${stage.capture.batch.id}/observations`,
          {
            model: 'category',
            pk: '81',
          },
        )
        assert.strictEqual(observed.status, 201, JSON.stringify(observed.value))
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
        const subject = stage.capture.partId
        const createKey = logicalEffectKey(subject, 'create_part')
        const { runId, plan } = await stage.reserve({
          parts: [{ subjectId: subject, spec, specDigest: partSpecDigest(spec), prior: null }],
          operations: [stage.stock('a', { part: null, partOperationKey: createKey })],
          evidence: [version],
          partImages: [
            {
              partSubjectId: subject,
              part: null,
              partOperationKey: createKey,
              version,
              expected: { image: null },
            },
          ],
        })
        const result = await stage.apply(runId)
        assert.strictEqual(result.state, 'settled_complete', JSON.stringify(result))
        const writes = (await stage.requests()).filter((record) => record.method !== 'GET')
        assert.deepEqual(
          writes.map((record) => `${record.method} ${record.path}`),
          ['POST /api/part/?tags=true', 'PATCH /api/part/8101/', 'POST /api/stock/'],
        )
        const effect = (await stage.states(runId)).find(
          (state) => state.operationKey === partImageKey(plan.partImages![0]),
        )!
        assert.deepEqual([effect.certainty, effect.remotePks], ['confirmed', ['8101']])
      } finally {
        await stage.dispose()
      }
    },
  )

  test(
    'an image added to the existing Part after approval refuses the image effect as a conflict; stock still runs',
    { timeout: 120000 },
    async () => {
      const stage = await stageEffectsFixture()
      try {
        await existingPart(stage)
        const version = await stage.seedVersion('image/png', image('part'))
        const { runId, plan } = await stage.reserve({
          evidence: [version],
          partImages: [partImage(stage, version)],
        })
        // Someone sets RES-0144's image between approval and apply.
        await stage.fixture.db.pool.query(
          "UPDATE fake_match_part SET image='/media/part_images/someone-else.png' WHERE pk=144",
        )
        const result = await stage.apply(runId)
        assert.strictEqual(result.state, 'settled_incomplete', JSON.stringify(result))
        assert.strictEqual((await stage.requests('PATCH')).length, 0, 'nothing is uploaded')
        assert.strictEqual((await stage.requests('POST', '/api/stock/')).length, 1)
        const effect = (await stage.states(runId)).find(
          (state) => state.operationKey === partImageKey(plan.partImages![0]),
        )!
        assert.strictEqual(effect.certainty, 'none')
        assert.strictEqual(effect.conflict, 'image_present')
        const stored = await stage.fixture.db.pool.query(
          'SELECT image FROM fake_match_part WHERE pk=144',
        )
        assert.strictEqual(stored.rows[0].image, '/media/part_images/someone-else.png')
        await expect(
          stage.recover(runId, effect.operationKey, 'resume_effect'),
          'a recorded conflict is not resumable',
        ).rejects.toThrow(/effect_conflict_recorded/)
        assert.deepEqual(
          supportedEffectResultState(effect, { inactive: true, recoveryRequired: false }, [effect]),
          { recovery_action: null, conflict: 'image_present' },
        )
        const conflicts = await stage.fixture.db.pool.query(
          'SELECT reason FROM executor_supported_conflict WHERE run_id=$1',
          [runId],
        )
        assert.deepEqual(conflicts.rows, [{ reason: 'image_present' }])
        await expect(
          stage.fixture.db.pool.query('DELETE FROM executor_supported_conflict WHERE run_id=$1', [
            runId,
          ]),
        ).rejects.toThrow(/immutable|authority/)
      } finally {
        await stage.dispose()
      }
    },
  )

  test(
    'gaps fills on an existing Part add the datasheet, create a missing row and fill an empty one, leaving the link',
    { timeout: 120000 },
    async () => {
      const stage = await stageEffectsFixture()
      try {
        await existingPart(stage, {
          image: '/media/part_images/res-0144.png',
          link: 'https://maker.invalid/res-0144',
        })
        await stage.fixture.fake.seedMatch({
          parameters: [{ pk: 5501, model_type: 'part', model_id: 144, template: 202, data: '' }],
        })
        const datasheet = await stage.seedVersion('application/pdf', pdf('RES-0144'))
        const fills = [
          {
            kind: 'datasheet' as const,
            partSubjectId: stage.capture.partId,
            part: '144',
            artifactKey: randomUUID(),
            version: datasheet,
            expected: { datasheet: null },
          },
          {
            kind: 'parameter' as const,
            partSubjectId: stage.capture.partId,
            part: '144',
            template: '201',
            value: '4.7 kΩ',
            expected: { row: null },
          },
          {
            kind: 'parameter' as const,
            partSubjectId: stage.capture.partId,
            part: '144',
            template: '202',
            value: '1%',
            expected: { row: '5501', data: '' as const },
          },
        ]
        const { runId } = await stage.reserve({ evidence: [datasheet], gapsFills: fills })
        const result = await stage.apply(runId)
        assert.strictEqual(result.state, 'settled_complete', JSON.stringify(result))
        const writes = (await stage.requests()).filter((record) => record.method !== 'GET')
        assert.deepEqual(
          writes.map((record) => `${record.method} ${record.path}`),
          [
            'POST /api/attachment/',
            'POST /api/parameter/',
            'PATCH /api/parameter/5501/',
            'POST /api/stock/',
          ],
        )
        assert.match(writes[0].body.toString('latin1'), /name="comment"\r\n\r\nDatasheet\r\n/)
        assert.deepEqual(JSON.parse(writes[1].body.toString('utf8')), {
          template: '201',
          data: '4.7 kΩ',
          model_type: 'part.part',
          model_id: '144',
        })
        assert.deepEqual(JSON.parse(writes[2].body.toString('utf8')), { data: '1%' })
        const part = await stage.fixture.db.pool.query(
          'SELECT link,image FROM fake_match_part WHERE pk=144',
        )
        assert.deepEqual(part.rows[0], {
          link: 'https://maker.invalid/res-0144',
          image: '/media/part_images/res-0144.png',
        })
        const reads = (await stage.requests('GET')).map((record) => record.path)
        assert.ok(reads.some((path) => path.startsWith('/api/attachment/?model_type=part')))
        assert.ok(reads.some((path) => path.startsWith('/api/parameter/?model_type=part')))
        for (const state of await stage.states(runId)) {
          assert.strictEqual(state.certainty, 'confirmed', state.kind)
        }
      } finally {
        await stage.dispose()
      }
    },
  )

  test(
    'gaps fills are refused as conflicts when the field was filled meanwhile; the read-to-write race is documented, not prevented',
    { timeout: 120000 },
    async () => {
      const stage = await stageEffectsFixture()
      try {
        await existingPart(stage)
        await stage.fixture.fake.seedMatch({
          parameters: [{ pk: 5501, model_type: 'part', model_id: 144, template: 202, data: '' }],
        })
        const datasheet = await stage.seedVersion('application/pdf', pdf('RES-0144'))
        const fills = [
          {
            kind: 'datasheet' as const,
            partSubjectId: stage.capture.partId,
            part: '144',
            artifactKey: randomUUID(),
            version: datasheet,
            expected: { datasheet: null },
          },
          {
            kind: 'parameter' as const,
            partSubjectId: stage.capture.partId,
            part: '144',
            template: '201',
            value: '4.7 kΩ',
            expected: { row: null },
          },
          {
            kind: 'parameter' as const,
            partSubjectId: stage.capture.partId,
            part: '144',
            template: '202',
            value: '1%',
            expected: { row: '5501', data: '' as const },
          },
        ]
        const { runId, plan } = await stage.reserve({ evidence: [datasheet], gapsFills: fills })
        // After approval: someone adds a datasheet, the missing tolerance row and fills the empty one.
        await stage.fixture.fake.seedMatch({
          attachments: [
            {
              pk: 6601,
              model_type: 'part',
              model_id: 144,
              attachment: '/media/attachments/part/144/ds.pdf',
              comment: 'Datasheet',
            },
          ],
          parameters: [
            { pk: 5502, model_type: 'part', model_id: 144, template: 201, data: '10 kΩ' },
          ],
        })
        await stage.fixture.db.pool.query("UPDATE fake_match_parameter SET data='5%' WHERE pk=5501")
        // The first scoped response proves each conflict even when the reported total is larger.
        await stage.fixture.fake.fault('list_count_ahead')
        const result = await stage.apply(runId)
        assert.strictEqual(result.state, 'settled_incomplete', JSON.stringify(result))
        const writes = (await stage.requests()).filter((record) => record.method !== 'GET')
        assert.deepEqual(
          writes.map((record) => `${record.method} ${record.path}`),
          ['POST /api/stock/'],
          'no fill is written',
        )
        const states = await stage.states(runId)
        const byKey = (key: string) => states.find((state) => state.operationKey === key)!
        assert.strictEqual(byKey(gapsFillKey(plan.gapsFills![0])).conflict, 'datasheet_present')
        assert.strictEqual(byKey(gapsFillKey(plan.gapsFills![1])).conflict, 'parameter_present')
        assert.strictEqual(byKey(gapsFillKey(plan.gapsFills![2])).conflict, 'parameter_filled')
        const values = await stage.fixture.db.pool.query(
          'SELECT pk,data FROM fake_match_parameter WHERE model_id=144 ORDER BY pk',
        )
        assert.deepEqual(values.rows, [
          { pk: '5501', data: '5%' },
          { pk: '5502', data: '10 kΩ' },
        ])
      } finally {
        await stage.dispose()
      }
    },
  )

  test(
    'a re-read repeating one row in place of the field’s own proves nothing absent: nothing is sent',
    { timeout: 180000 },
    async () => {
      for (const kind of ['datasheet', 'parameter'] as const) {
        const stage = await stageEffectsFixture()
        try {
          await existingPart(stage)
          // The Part already has the field; a malformed page repeats an unrelated row over it.
          await stage.fixture.fake.seedMatch({
            attachments: [
              { pk: 6602, model_type: 'part', model_id: 144, comment: 'Bench photo' },
              { pk: 6603, model_type: 'part', model_id: 144, comment: 'Datasheet' },
            ],
            parameters: [
              // The fake orders parameters by template, then PK. Duplicate the unrelated row.
              { pk: 5503, model_type: 'part', model_id: 144, template: 200, data: '1%' },
              { pk: 5504, model_type: 'part', model_id: 144, template: 201, data: '4.7 kΩ' },
            ],
          })
          const datasheet = await stage.seedVersion('application/pdf', pdf('RES-0144'))
          const fill =
            kind === 'datasheet'
              ? {
                  kind: 'datasheet' as const,
                  partSubjectId: stage.capture.partId,
                  part: '144',
                  artifactKey: randomUUID(),
                  version: datasheet,
                  expected: { datasheet: null },
                }
              : {
                  kind: 'parameter' as const,
                  partSubjectId: stage.capture.partId,
                  part: '144',
                  template: '201',
                  value: '4.7 kΩ',
                  expected: { row: null },
                }
          const { runId, plan } = await stage.reserve({
            evidence: kind === 'datasheet' ? [datasheet] : [],
            gapsFills: [fill],
          })
          await stage.fixture.fake.fault('list_duplicate_first')
          await stage.apply(runId)
          await stage.fixture.fake.fault('none')
          const requests = await stage.requests()
          assert.deepEqual(
            requests.filter((record) => record.method !== 'GET'),
            [],
            kind,
          )
          const endpoint = kind === 'datasheet' ? '/api/attachment/' : '/api/parameter/'
          const reads = requests
            .map((record) => new URL(record.path, 'http://fixture.invalid'))
            .filter((url) => url.pathname === endpoint)
          assert.strictEqual(reads.length, 1)
          assert.strictEqual(reads[0].searchParams.get('model_id'), '144')
          assert.strictEqual(reads[0].searchParams.get('model_type'), 'part')
          const key = gapsFillKey(plan.gapsFills![0])
          const journal = await stage.fixture.db.pool.query(
            `SELECT r.status, r.response_bytes FROM executor_supported_result r
           JOIN executor_supported_intent i ON i.id=r.intent_id
           WHERE i.run_id=$1 AND i.operation_key=$2 AND i.kind='read'
             AND (convert_from(i.request_bytes,'UTF8')::jsonb->>'kind')=$3`,
            [runId, key, kind === 'datasheet' ? 'list_part_attachments' : 'list_part_parameters'],
          )
          assert.strictEqual(journal.rowCount, 1)
          assert.strictEqual(journal.rows[0].status, 200)
          const page = JSON.parse(journal.rows[0].response_bytes.toString('utf8'))
          assert.strictEqual(page.count, 2)
          const repeated = kind === 'datasheet' ? 6602 : 5503
          assert.deepEqual(
            page.results.map((row: { pk: number }) => row.pk),
            [repeated, repeated],
          )
          const state = (await stage.states(runId)).find((item) => item.operationKey === key)
          assert.ok(state)
          assert.deepEqual([state.certainty, state.conflict ?? null], ['none', null])
        } finally {
          await stage.dispose()
        }
      }
    },
  )

  test(
    'an incomplete re-read of attachments or parameters proves nothing absent: no fill or stock is sent',
    { timeout: 180000 },
    async () => {
      for (const kind of ['datasheet', 'parameter'] as const) {
        const stage = await stageEffectsFixture()
        try {
          await existingPart(stage)
          // One unrelated row each: the page holds it but counts one more.
          await stage.fixture.fake.seedMatch({
            attachments: [
              {
                pk: 6602,
                model_type: 'part',
                model_id: 144,
                attachment: '/media/attachments/part/144/photo.png',
                comment: 'Bench photo',
              },
            ],
            parameters: [
              { pk: 5503, model_type: 'part', model_id: 144, template: 202, data: '1%' },
            ],
          })
          const datasheet = await stage.seedVersion('application/pdf', pdf('RES-0144'))
          const fill =
            kind === 'datasheet'
              ? {
                  kind: 'datasheet' as const,
                  partSubjectId: stage.capture.partId,
                  part: '144',
                  artifactKey: randomUUID(),
                  version: datasheet,
                  expected: { datasheet: null },
                }
              : {
                  kind: 'parameter' as const,
                  partSubjectId: stage.capture.partId,
                  part: '144',
                  template: '201',
                  value: '4.7 kΩ',
                  expected: { row: null },
                }
          const { runId, plan } = await stage.reserve({
            evidence: kind === 'datasheet' ? [datasheet] : [],
            gapsFills: [fill],
          })
          // Every page says one more row exists than any page returns, as after a concurrent insert.
          await stage.fixture.fake.fault('list_count_ahead')
          const result = await stage.apply(runId).catch((error: unknown) => error)
          await stage.fixture.fake.fault('none')
          const writes = (await stage.requests()).filter((record) => record.method !== 'GET')
          assert.deepEqual(writes, [], `${kind}: nothing is written`)
          const listed = (await stage.requests('GET')).filter((record) =>
            record.path.startsWith(kind === 'datasheet' ? '/api/attachment/?' : '/api/parameter/?'),
          )
          assert.strictEqual(listed.length, 1, `${kind}: one page, whose count it does not cover`)
          const state = (await stage.states(runId)).find(
            (item) => item.operationKey === gapsFillKey(plan.gapsFills![0]),
          )!
          assert.deepEqual(
            [state.certainty, state.conflict ?? null],
            ['none', null],
            `${kind}: unavailable, not filled and not a conflict (${JSON.stringify(result)})`,
          )
        } finally {
          await stage.dispose()
        }
      }
    },
  )

  test(
    'a re-read longer than one page proves nothing absent: no fill or stock is sent',
    { timeout: 180000 },
    async () => {
      for (const kind of ['datasheet', 'parameter'] as const) {
        const stage = await stageEffectsFixture()
        try {
          await existingPart(stage)
          // 101 unrelated rows: no datasheet and no row for template 201, over more than one page.
          const pks = Array.from({ length: 101 }, (_, index) => 7000 + index)
          await stage.fixture.fake.seedMatch({
            attachments: pks.map((pk) => ({
              pk,
              model_type: 'part',
              model_id: 144,
              attachment: `/media/attachments/part/144/photo-${pk}.png`,
              comment: 'Bench photo',
            })),
            parameters: pks.map((pk) => ({
              pk,
              model_type: 'part',
              model_id: 144,
              template: pk,
              data: 'x',
            })),
          })
          const datasheet = await stage.seedVersion('application/pdf', pdf('RES-0144'))
          const fill =
            kind === 'datasheet'
              ? {
                  kind: 'datasheet' as const,
                  partSubjectId: stage.capture.partId,
                  part: '144',
                  artifactKey: randomUUID(),
                  version: datasheet,
                  expected: { datasheet: null },
                }
              : {
                  kind: 'parameter' as const,
                  partSubjectId: stage.capture.partId,
                  part: '144',
                  template: '201',
                  value: '4.7 kΩ',
                  expected: { row: null },
                }
          const { runId, plan } = await stage.reserve({
            evidence: kind === 'datasheet' ? [datasheet] : [],
            gapsFills: [fill],
          })
          const result = await stage.apply(runId).catch((error: unknown) => error)
          const writes = (await stage.requests()).filter((record) => record.method !== 'GET')
          assert.deepEqual(writes, [], `${kind}: nothing is written`)
          const state = (await stage.states(runId)).find(
            (item) => item.operationKey === gapsFillKey(plan.gapsFills![0]),
          )!
          assert.deepEqual(
            [state.certainty, state.conflict ?? null],
            ['none', null],
            `${kind}: unavailable, not filled and not a conflict (${JSON.stringify(result)})`,
          )
        } finally {
          await stage.dispose()
        }
      }
    },
  )

  test(
    'a parameter update is refused when its template has a populated or second row; no PATCH is sent',
    { timeout: 180000 },
    async () => {
      for (const other of ['10 kΩ', ''] as const) {
        const stage = await stageEffectsFixture()
        try {
          await existingPart(stage)
          await stage.fixture.fake.seedMatch({
            parameters: [{ pk: 5501, model_type: 'part', model_id: 144, template: 202, data: '' }],
          })
          const fill = {
            kind: 'parameter' as const,
            partSubjectId: stage.capture.partId,
            part: '144',
            template: '202',
            value: '1%',
            expected: { row: '5501', data: '' as const },
          }
          const { runId } = await stage.reserve({ gapsFills: [fill] })
          // After approval another row for the same template appears, populated or empty.
          await stage.fixture.fake.seedMatch({
            parameters: [
              { pk: 5502, model_type: 'part', model_id: 144, template: 202, data: other },
            ],
          })
          await stage.apply(runId)
          assert.strictEqual(
            (await stage.requests('PATCH')).length,
            0,
            `no PATCH beside "${other}"`,
          )
          const state = (await stage.states(runId)).find(
            (item) => item.operationKey === gapsFillKey(fill),
          )!
          assert.deepEqual(
            [state.certainty, state.conflict],
            ['none', other ? 'parameter_filled' : 'parameter_present'],
          )
        } finally {
          await stage.dispose()
        }
      }
    },
  )

  test(
    'a parameter update is confirmed and verified only on its own Part, template and row',
    { timeout: 120000 },
    async () => {
      const stage = await stageEffectsFixture()
      try {
        await existingPart(stage)
        await stage.fixture.fake.seedMatch({
          parameters: [{ pk: 5501, model_type: 'part', model_id: 144, template: 202, data: '' }],
        })
        const fill = {
          kind: 'parameter' as const,
          partSubjectId: stage.capture.partId,
          part: '144',
          template: '202',
          value: '1%',
          expected: { row: '5501', data: '' as const },
        }
        const { runId } = await stage.reserve({ gapsFills: [fill] })
        const key = gapsFillKey(fill)
        const effect = async () =>
          (await stage.states(runId)).find((state) => state.operationKey === key)!
        // The 200 names the right row and value but another Part.
        await stage.fixture.fake.fault('parameter_wrong_part')
        await stage.apply(runId)
        assert.deepEqual(
          [(await effect()).certainty, (await effect()).remotePks],
          ['unknown', ['5501']],
          'a response on another Part does not confirm the update',
        )
        const misplaced = await stage.recover(runId, key, 'verify_effect')
        await stage.apply(runId, { recoveryIds: [misplaced] })
        assert.strictEqual((await effect()).verification, 'missing_or_changed')
        await stage.fixture.fake.fault('none')
        const own = await stage.recover(runId, key, 'verify_effect')
        await stage.apply(runId, { recoveryIds: [own] })
        assert.strictEqual((await effect()).verification, 'matches')
        assert.strictEqual((await stage.requests('PATCH')).length, 1, 'never resent')
      } finally {
        await stage.dispose()
      }
    },
  )

  test(
    "a re-read row of another model never counts as the Part's empty field; no PATCH is sent",
    { timeout: 120000 },
    async () => {
      const stage = await stageEffectsFixture()
      try {
        await existingPart(stage)
        await stage.fixture.fake.seedMatch({
          parameters: [{ pk: 5501, model_type: 'part', model_id: 144, template: 202, data: '' }],
        })
        const fill = {
          kind: 'parameter' as const,
          partSubjectId: stage.capture.partId,
          part: '144',
          template: '202',
          value: '1%',
          expected: { row: '5501', data: '' as const },
        }
        const { runId } = await stage.reserve({ gapsFills: [fill] })
        // The list names the row's model as a company's, with the Part's id.
        await stage.fixture.fake.fault('list_wrong_model')
        await stage.apply(runId).catch(() => undefined)
        await stage.fixture.fake.fault('none')
        assert.strictEqual((await stage.requests('PATCH')).length, 0)
        assert.deepEqual(
          (await stage.requests()).filter((r) => r.method !== 'GET'),
          [],
        )
        const state = (await stage.states(runId)).find(
          (item) => item.operationKey === gapsFillKey(fill),
        )!
        assert.deepEqual([state.certainty, state.conflict ?? null], ['none', null])
      } finally {
        await stage.dispose()
      }
    },
  )

  test(
    'a datasheet upload interrupted after its PK is retained settles through attachment verification',
    { timeout: 120000 },
    async () => {
      const stage = await stageEffectsFixture()
      try {
        await existingPart(stage)
        const datasheet = await stage.seedVersion('application/pdf', pdf('MCU-0012'))
        const fill = {
          kind: 'datasheet' as const,
          partSubjectId: stage.capture.partId,
          part: '144',
          artifactKey: randomUUID(),
          version: datasheet,
          expected: { datasheet: null },
        }
        const { runId } = await stage.reserve({ evidence: [datasheet], gapsFills: [fill] })
        await expect(
          stage.apply(runId, {
            checkpoint: async (phase, kind) => {
              if (phase === 'result_committed' && kind === 'create') {
                throw new Error('writer_interrupted')
              }
            },
          }),
        ).rejects.toThrow(/writer_interrupted/)
        const key = gapsFillKey(fill)
        let effect = (await stage.states(runId)).find((state) => state.operationKey === key)!
        assert.strictEqual(effect.certainty, 'unknown')
        assert.strictEqual(effect.remotePks.length, 1, 'the remote PK is retained')
        assert.strictEqual((await stage.snapshot(runId)).state, 'recovery_required')
        await expect(stage.recover(runId, key, 'resume_effect')).rejects.toThrow(
          /effect_create_not_recoverable/,
        )
        const recovery = await stage.recover(runId, key, 'verify_effect')
        await stage.apply(runId, { recoveryIds: [recovery] })
        effect = (await stage.states(runId)).find((state) => state.operationKey === key)!
        assert.strictEqual(effect.certainty, 'confirmed')
        assert.strictEqual(effect.verification, 'matches')
        assert.strictEqual(
          (await stage.requests('POST', '/api/attachment/')).length,
          1,
          'never uploaded again',
        )
      } finally {
        await stage.dispose()
      }
    },
  )

  test(
    'a datasheet whose response is lost before its PK is retained stays unknown with manual inspection, never uploaded again',
    { timeout: 120000 },
    async () => {
      const stage = await stageEffectsFixture()
      try {
        await existingPart(stage)
        const datasheet = await stage.seedVersion('application/pdf', pdf('MCU-0012'))
        const fill = {
          kind: 'datasheet' as const,
          partSubjectId: stage.capture.partId,
          part: '144',
          artifactKey: randomUUID(),
          version: datasheet,
          expected: { datasheet: null },
        }
        const { runId } = await stage.reserve({ evidence: [datasheet], gapsFills: [fill] })
        await stage.fixture.fake.fault('part_attachment_drop')
        await stage.apply(runId)
        await stage.fixture.fake.fault('none')
        const key = gapsFillKey(fill)
        const effect = (await stage.states(runId)).find((state) => state.operationKey === key)!
        assert.strictEqual(effect.certainty, 'unknown')
        assert.deepEqual(effect.remotePks, [])
        assert.strictEqual((await stage.snapshot(runId)).state, 'recovery_required')
        assert.strictEqual(
          (await stage.requests('POST', '/api/stock/')).length,
          0,
          'unknown blocks the stock',
        )
        const offered = supportedEffectResultState(
          effect,
          { inactive: true, recoveryRequired: true },
          [effect],
        )
        assert.isNull(offered.recovery_action)
        assert.strictEqual(offered.effect_answers?.lost?.not_made_ready, false)
        await expect(stage.recover(runId, key, 'verify_effect')).rejects.toThrow(
          /unattributed_effect_not_verifiable/,
        )
        await expect(stage.recover(runId, key, 'resume_effect')).rejects.toThrow(
          /effect_create_not_recoverable/,
        )
        await stage.apply(runId)
        assert.strictEqual(
          (await stage.requests('POST', '/api/attachment/')).length,
          1,
          'never uploaded again',
        )
      } finally {
        await stage.dispose()
      }
    },
  )

  test(
    'uncertain Part image and parameter fills are never replayed; an attributed one is verified',
    { timeout: 120000 },
    async () => {
      const stage = await stageEffectsFixture()
      try {
        await existingPart(stage)
        const version = await stage.seedVersion('image/png', image('part'))
        const { runId, plan } = await stage.reserve({
          evidence: [version],
          partImages: [partImage(stage, version)],
        })
        await stage.fixture.fake.fault('part_image_drop')
        await stage.apply(runId)
        await stage.fixture.fake.fault('none')
        const key = partImageKey(plan.partImages![0])
        const effect = (await stage.states(runId)).find((state) => state.operationKey === key)!
        assert.deepEqual(
          effect.remotePks,
          ['144'],
          'an update is attributed to the Part it changes',
        )
        assert.deepEqual(
          [effect.certainty, effect.verification],
          ['confirmed', 'matches'],
          'the lost response is settled by downloading the image, not by resending it',
        )
        await stage.apply(runId)
        assert.strictEqual((await stage.requests('PATCH')).length, 1, 'no blind replay')
      } finally {
        await stage.dispose()
      }
      const second = await stageEffectsFixture()
      try {
        await existingPart(second)
        const fill = {
          kind: 'parameter' as const,
          partSubjectId: second.capture.partId,
          part: '144',
          template: '201',
          value: '4.7 kΩ',
          expected: { row: null },
        }
        const { runId } = await second.reserve({ gapsFills: [fill] })
        await second.fixture.fake.fault('parameter_fill_drop')
        await second.apply(runId)
        await second.fixture.fake.fault('none')
        const effect = (await second.states(runId)).find(
          (state) => state.operationKey === gapsFillKey(fill),
        )!
        assert.deepEqual([effect.certainty, effect.remotePks], ['unknown', []])
        await second.apply(runId)
        assert.strictEqual(
          (await second.requests('POST', '/api/parameter/')).length,
          1,
          'no blind replay',
        )
        assert.strictEqual((await second.requests('POST', '/api/stock/')).length, 0)
      } finally {
        await second.dispose()
      }
    },
  )

  test(
    'stock images become stock attachments: two on one stock, and twelve across two stocks',
    { timeout: 180000 },
    async () => {
      const stage = await stageEffectsFixture()
      try {
        const images: MediaPlanEvidence[] = []
        for (let index = 0; index < 2; index += 1) {
          images.push(await stage.seedVersion('image/png', image(`stock ${index}`)))
        }
        const a = stage.stock('a', { part: '29' })
        const attach = (operationKey: string, versions: typeof images) =>
          versions.map((version) => ({
            ...version,
            artifactKey: randomUUID(),
            stockOperationKey: operationKey,
            destination: 'stock_attachment' as const,
          }))
        const two = await stage.reserve({
          operations: [a],
          evidence: images.slice(0, 2),
          attachments: attach(a.operationKey, images.slice(0, 2)),
        })
        const first = await stage.apply(two.runId)
        assert.strictEqual(first.state, 'settled_complete', JSON.stringify(first))
        assert.strictEqual(first.attachments.length, 2)
        assert.strictEqual((await stage.requests('POST', '/api/stock/attachment/')).length, 2)
      } finally {
        await stage.dispose()
      }
      const wide = await stageEffectsFixture()
      try {
        const images: MediaPlanEvidence[] = []
        for (let index = 0; index < 6; index += 1) {
          images.push(await wide.seedVersion('image/png', image(`wide ${index}`)))
        }
        const operations = [wide.stock('a', { part: '29' }), wide.stock('b', { part: '29' })]
        const { runId } = await wide.reserve({
          operations,
          evidence: images,
          attachments: operations.flatMap((operation) =>
            images.map((version) => ({
              ...version,
              artifactKey: randomUUID(),
              stockOperationKey: operation.operationKey,
              destination: 'stock_attachment' as const,
            })),
          ),
        })
        const result = await wide.apply(runId)
        assert.strictEqual(result.state, 'settled_complete', JSON.stringify(result))
        assert.strictEqual(result.attachments.length, 12)
        assert.ok(result.attachments.every((attachment) => attachment.certainty === 'confirmed'))
        assert.strictEqual((await wide.requests('POST', '/api/stock/attachment/')).length, 12)
      } finally {
        await wide.dispose()
      }
    },
  )

  test(
    'a Part image is confirmed only by its downloaded bytes; wrong bytes stay unknown and are never resent',
    { timeout: 120000 },
    async () => {
      const stage = await stageEffectsFixture()
      try {
        await existingPart(stage)
        const version = await stage.seedVersion('image/png', image('approved'))
        const { runId, plan } = await stage.reserve({
          evidence: [version],
          partImages: [partImage(stage, version)],
        })
        await stage.fixture.fake.fault('part_image_wrong_content')
        const result = await stage.apply(runId)
        assert.strictEqual(result.state, 'recovery_required', JSON.stringify(result))
        const key = partImageKey(plan.partImages![0])
        let effect = (await stage.states(runId)).find((state) => state.operationKey === key)!
        assert.strictEqual(effect.certainty, 'unknown')
        assert.strictEqual(effect.verification, 'missing_or_changed')
        const downloads = (await stage.requests('GET')).filter((record) =>
          record.path.startsWith('/media/part_images/'),
        )
        assert.strictEqual(downloads.length, 1, 'the uploaded image is downloaded to confirm it')
        assert.strictEqual((await stage.requests('POST', '/api/stock/')).length, 0)
        await stage.apply(runId)
        assert.strictEqual((await stage.requests('PATCH')).length, 1, 'never resent')
        await stage.fixture.fake.fault('none')
        const recovery = await stage.recover(runId, key, 'verify_effect')
        await stage.apply(runId, { recoveryIds: [recovery] })
        effect = (await stage.states(runId)).find((state) => state.operationKey === key)!
        assert.deepEqual([effect.certainty, effect.verification], ['confirmed', 'matches'])
        assert.strictEqual((await stage.requests('PATCH')).length, 1)
      } finally {
        await stage.dispose()
      }
    },
  )
})
