import { testId } from '@invimport/contracts/testing'
import type { PoolClient } from 'pg'
import { assert, describe, expect, test } from 'vitest'
import { fakePool } from '@invimport/test-kit/fake-pool'
import type { ExecutablePlan, MediaPlan } from '#/execution/media-plan.ts'
import type { MediaInputs } from '#/media/inputs.service.ts'
import type { ManualMaterial } from '#/review/model.ts'
import { stockImageKey } from '#/review/stage-plan.service.ts'
import {
  croppedFrom,
  MEDIA_BATCH,
  mediaInputs,
  originalVersion,
  selected,
} from '#test/support/media-inputs.ts'
import {
  evidenceVersion,
  mediaManifestDigest,
  retainedEvidence,
  selectedAttachments,
} from './media-plan.ts'
import { requirePreparationMedia, retainPreparationMedia } from './media-preparation.service.ts'

const LOT = testId('a', 1)
const photo = originalVersion(1)
const other = originalVersion(2)
const inputs = new Map([[LOT, mediaInputs(LOT, [photo, other], [selected(1, LOT, photo)])]])

function planOf(fields: object = {}, of: ReadonlyMap<string, MediaInputs> = inputs) {
  const evidence = retainedEvidence(of)
  const material = { effects: [{ lot_id: LOT }], mediaInputs: of } as unknown as ManualMaterial
  return {
    version: 'bench-media-plan/1',
    evidence,
    attachments: selectedAttachments(material, evidence),
    mediaInputsDigest: mediaManifestDigest(of),
    ...fields,
  } as unknown as MediaPlan
}

type Retained = [subjectId: string, bytes: Buffer, digest: Buffer]

const retained = (of: ReadonlyMap<string, MediaInputs>): Retained[] =>
  [...of].map(([subject, item]) => [subject, item.bytes, item.digest])

function check(plan: ExecutablePlan, rows = retained(inputs), reviewed = [LOT]) {
  const { pool } = fakePool([{ match: 'from "manual_preparation_media"', reply: () => rows }])
  const client = pool as unknown as PoolClient
  return requirePreparationMedia(client, MEDIA_BATCH, 'preparation', plan, reviewed)
}

describe('media-preparation.service', () => {
  test("each subject's manifest is retained with its exact bytes", async () => {
    const written: unknown[][] = []
    const { pool } = fakePool([
      {
        match: 'insert into "manual_preparation_media"',
        reply: (values) => {
          written.push([...values])
          return []
        },
      },
    ])
    const client = pool as unknown as PoolClient
    const keep = (mediaInputs?: ReadonlyMap<string, MediaInputs>) =>
      retainPreparationMedia(client, MEDIA_BATCH, 'preparation', 'actor', {
        mediaInputs,
      } as unknown as ManualMaterial)
    await keep()
    assert.deepEqual(written, [])
    await keep(inputs)

    assert.lengthOf(written, 1)
    assert.includeMembers(written[0]!, [LOT, inputs.get(LOT)!.bytes, inputs.get(LOT)!.digest])
  })

  test('a plan its retained manifests still explain is accepted', async () => {
    await check(planOf())
    await check({ version: 'bench-stock-plan/1' } as ExecutablePlan, [])
  })

  test('a manifest of another batch, another subject or one not reviewed is refused', async () => {
    const elsewhere = mediaInputs(LOT, [photo], [], testId('b', 9))
    const cases: [Retained[], string[]][] = [
      [retained(new Map([[LOT, elsewhere]])), [LOT]],
      [retained(new Map([[testId('a', 2), inputs.get(LOT)!]])), [LOT, testId('a', 2)]],
      [retained(inputs), []],
    ]
    for (const [rows, reviewed] of cases) {
      await expect(check(planOf(), rows, reviewed)).rejects.toThrow('prepared_media_scope_mismatch')
    }
  })

  test('changed bytes, a missing manifest or altered evidence is refused', async () => {
    const [[subject, bytes]] = retained(inputs) as [Retained]
    const [first, second] = planOf().evidence
    await expect(check(planOf(), [[subject, bytes, Buffer.alloc(32)]])).rejects.toThrow(
      'retained_bytes_corrupt',
    )
    for (const [plan, rows] of [
      [planOf(), []],
      [planOf({ mediaInputsDigest: '0'.repeat(64) }), retained(inputs)],
      [planOf({ evidence: [first] }), retained(inputs)],
      [planOf({ evidence: [first, { ...second, byteSize: '1' }] }), retained(inputs)],
    ] as [MediaPlan, Retained[]][]) {
      await expect(check(plan, rows)).rejects.toThrow('prepared_media_authority_changed')
    }
  })

  test("an attachment must be the lot's own selection of that file", async () => {
    const [attachment] = planOf().attachments
    for (const change of [
      { artifactKey: testId('e', 9) },
      { versionId: other.versionId },
      { stockOperationKey: testId('a', 2) },
    ]) {
      const plan = planOf({ attachments: [{ ...attachment, ...change }] })
      await expect(check(plan), JSON.stringify(change)).rejects.toThrow(
        'prepared_attachment_selection_changed',
      )
    }
    const forPart = new Map([
      [LOT, mediaInputs(LOT, [photo], [selected(1, LOT, photo, 'part_attachment')])],
    ])
    await expect(check(planOf({}, forPart), retained(forPart))).rejects.toThrow(
      'prepared_attachment_selection_changed',
    )
  })

  test('a stage plan adds its confirmed crops and logos, and nothing unexplained', async () => {
    const source = originalVersion(5)
    const crop = croppedFrom(source, 6)
    const logo = originalVersion(7)
    const versions = [source, crop].map((item) => evidenceVersion(item, [source, crop]))
    const logoEvidence = evidenceVersion(logo, [logo])
    const image = {
      ...versions[1]!,
      artifactKey: stockImageKey(LOT, crop.versionId),
      stockOperationKey: LOT,
      destination: 'stock_attachment',
    }
    const stage = {
      partImages: [],
      gapsFills: [],
      companies: [{ spec: { logo: logoEvidence } }],
      attachments: [...planOf().attachments, image],
      evidence: [...planOf().evidence, ...versions, logoEvidence],
    }
    await check(planOf(stage))

    await expect(check(planOf({ ...stage, companies: [] }))).rejects.toThrow(
      'prepared_media_authority_changed',
    )
    await expect(check(planOf({ ...stage, attachments: planOf().attachments }))).rejects.toThrow(
      'prepared_media_authority_changed',
    )
  })
})
