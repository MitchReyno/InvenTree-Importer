import { useSystemClock } from '#test/support/clocks.ts'
import { createHash, randomUUID } from 'node:crypto'
import { assert, expect, test, describe } from 'vitest'
import { testCleanup, type TestHooks } from '@invimport/test-kit'
import type {
  BatchMatchDto,
  CaptureObservationDto,
  CaptureSnapshotDto,
  ManualIssueDto,
  ManualPreviewDto,
  ManualRunDto,
  MediaLitViewRecipeDto,
  PreparationTreeDto,
  OperatorReviewDto,
} from '@invimport/contracts'
import type { ProcessingConfig } from '#/processing/attempts/attempts.service.ts'
import { requestDriftedSearches } from '#/processing/match/match.service.ts'
import { driftMemory } from '#/processing/match/drift-memory.ts'
import { systemClock } from '#/time/clock.ts'
import { matchGate } from '#/processing/match/gate.service.ts'
import { matchSearch } from '#/processing/match/search.service.ts'
import { settlePendingSearches } from '#/processing/match/settle.service.ts'
import { transaction } from '#/db/database.ts'
import { idempotent } from '#/db/authority.ts'
import {
  blockedPreparation,
  readPreparationIssues,
} from '#/review/preparation/preparation-issues.service.ts'
import { commandScope } from '#/review/selection.service.ts'
import type { PreparationIssuePageDto } from '@invimport/contracts'
import { executeManualDispatch } from '#/review/runner/runner.service.ts'
import type { MatchReader } from '#/inventory/match-reads.ts'
import type { MatchFakeRecords } from '#test/fixtures/inventory-fake.ts'
import { manualFixture } from '#test/support/manual.ts'
import { seedStoredPhoto } from '#test/support/media-removal.ts'
import {
  confirmImages,
  crops,
  seedCrop,
  seedDecodedCrop,
  seedOriginal,
  type Original,
} from '#test/support/stage-images.ts'

useSystemClock()

describe('stage-preparation', () => {
  type Fixture = Awaited<ReturnType<typeof manualFixture>>

  const MPN = 'RC0603FR-0710KL'
  const MAKER = '61'

  /** RES-0144 under the lot's MPN and maker, with no image and no datasheet. */
  function res0144(image: string | null = null): MatchFakeRecords {
    return {
      categories: [{ pk: 90, name: 'Passives' }],
      parts: [{ pk: 144, name: '10k resistor 0603', ipn: 'RES-0144', category: 90, image }],
      manufacturerParts: [
        { pk: 501, part: 144, mpn: MPN, manufacturer: 61, manufacturer_name: 'Company 61' },
      ],
    }
  }

  function processing(fixture: Fixture) {
    return fixture.config as unknown as ProcessingConfig
  }

  async function stageFixture(
    t: TestHooks,
    records: MatchFakeRecords = {},
    deployment: 'stage' | 'records' | 'fourth' = 'stage',
    wrapMatchReader?: (reader: MatchReader) => MatchReader,
  ) {
    const fixture = await manualFixture({
      media: true,
      match: true,
      wrapMatchReader,
      ...(deployment === 'stage'
        ? { stage: true }
        : deployment === 'fourth'
          ? { fourth: true }
          : { records: true }),
    })
    testCleanup(t).after(() => fixture.dispose())
    await fixture.fake.seedMatch(records)
    return fixture
  }

  async function settle(fixture: Fixture) {
    const looked = driftMemory(systemClock)
    for (;;) {
      const scan = await requestDriftedSearches(fixture.api.pool, processing(fixture), looked)
      const settled = await settlePendingSearches(
        fixture.api.pool,
        processing(fixture),
        matchSearch(fixture.api.pool, processing(fixture), fixture.matchReader),
      )
      if (!settled.length && !scan.pageFilled) {
        return
      }
    }
  }

  async function observe<M extends 'category' | 'company'>(
    fixture: Fixture,
    batchId: string,
    model: M,
    pk: string,
  ) {
    const response = await fixture.http(`/batches/${batchId}/observations`, { model, pk })
    assert.strictEqual(response.status, 201, JSON.stringify(response.value))
    const observed = response.value as CaptureObservationDto
    return {
      observation_id: observed.id,
      target_context_id: observed.target_context_id,
      model,
      pk: observed.pk,
    }
  }

  /** The fixture's lots, and `extra` more, on one draft Part the operator confirms with MPN and maker. */
  async function draftLots(fixture: Fixture, extra = 0) {
    const capture = await fixture.seedCapture()
    const batchId = capture.batch.id
    const category = await observe(fixture, batchId, 'category', '81')
    const company = await observe(fixture, batchId, 'company', MAKER)
    await capture.edit({
      kind: 'part',
      id: capture.partId,
      choice: {
        mode: 'create',
        spec: {
          name: MPN,
          category,
          parameters: [],
          manufacturer: { company, mpn: MPN },
          supplier: null,
          tags: [],
        },
      },
    })
    const lots = [capture.a.id, capture.b.id]
    for (let index = 0; index < extra; index += 1) {
      const label = `Packet ${String.fromCharCode(67 + index)}`
      await capture.edit({
        kind: 'add_lot',
        label,
        note: '3 counted.',
        part_subject_id: capture.partId,
      })
      const lot = capture.batch.lots.find((item) => item.label === label)!
      await capture.edit({ kind: 'lot', id: lot.id, quantity: { mode: 'set', value: '3' } })
      lots.push(lot.id)
    }
    return { capture, batchId, lots }
  }

  async function snapshot(fixture: Fixture, batchId: string) {
    return (await fixture.http(`/batches/${batchId}`)).value as CaptureSnapshotDto
  }

  async function matchOf(fixture: Fixture, batchId: string) {
    return (await fixture.http(`/batches/${batchId}/match`)).value as BatchMatchDto
  }

  async function answer(fixture: Fixture, batchId: string, lotId: string, option: string) {
    const question = (await matchOf(fixture, batchId)).questions.find(
      (item) => item.lot_id === lotId && item.state === 'open',
    )!
    const answered = await fixture.http(
      `/batches/${batchId}/match/questions/${question.id}/answers`,
      {
        expected_question_revision: question.revision,
        steps: [{ step_id: 'decision', value: { kind: 'choice', option_id: option } }],
      },
    )
    assert.strictEqual(answered.status, 200, JSON.stringify(answered.value))
  }

  async function prepare(fixture: Fixture, batchId: string, lotIds: string[]) {
    const scope = {
      expected_batch_revision: (await snapshot(fixture, batchId)).revision,
      selected_lot_ids: lotIds,
    }
    const reviewed = await fixture.http(`/batches/${batchId}/reviews`, scope)
    assert.strictEqual(reviewed.status, 200, JSON.stringify(reviewed.value))
    const prepared = await fixture.http(`/batches/${batchId}/preparations`, scope)
    assert.strictEqual(prepared.status, 200, JSON.stringify(prepared.value))
    return prepared.value as
      | { status: 'prepared'; preparation: ManualPreviewDto }
      | { status: 'blocked'; issues: ManualIssueDto[] }
  }

  async function prepared(fixture: Fixture, batchId: string, lotIds: string[]) {
    const result = await prepare(fixture, batchId, lotIds)
    assert.strictEqual(result.status, 'prepared', JSON.stringify(result))
    return (result as { preparation: ManualPreviewDto }).preparation
  }

  async function blockedCodes(fixture: Fixture, batchId: string, lotIds: string[]) {
    const result = await prepare(fixture, batchId, lotIds)
    assert.strictEqual(result.status, 'blocked', JSON.stringify(result))
    return [
      ...new Set((result as { issues: ManualIssueDto[] }).issues.map((value) => value.code)),
    ].sort()
  }

  async function approveAndRun(
    fixture: Fixture,
    preview: ManualPreviewDto,
    afterApproval?: () => Promise<void>,
  ) {
    const approved = await fixture.http(`/preparations/${preview.id}/approvals`, {
      preparation_id: preview.id,
      expected_plan_sha256: preview.plan_sha256,
      expected_review_fingerprint: preview.review_fingerprint,
      selected_lot_ids: preview.selected_lot_ids,
      expected_target_revision: preview.target_revision,
    })
    assert.strictEqual(approved.status, 200, JSON.stringify(approved.value))
    const runId = approved.value.run_id as string
    await afterApproval?.()
    const before = (await fixture.http(`/runs/${runId}`)).value as ManualRunDto
    const started = await fixture.http(`/runs/${runId}/start`, {
      expected_run_revision: before.revision,
    })
    assert.strictEqual(started.status, 200, JSON.stringify(started.value))
    const command = (
      await fixture.db.pool.query(
        'SELECT c.workflow_id,c.payload_bytes FROM manual_dispatch d JOIN command c ON c.id=d.command_id WHERE d.run_id=$1 ORDER BY d.sequence DESC LIMIT 1',
        [runId],
      )
    ).rows[0]
    await executeManualDispatch(
      fixture.runner.pool,
      fixture.runnerConfig,
      command.workflow_id,
      JSON.parse(command.payload_bytes.toString('utf8')),
    )
    const read = await fixture.http(`/runs/${runId}`)
    assert.strictEqual(read.status, 200, JSON.stringify(read.value))
    return read.value as ManualRunDto
  }

  async function plan(fixture: Fixture, preview: ManualPreviewDto) {
    const row = (
      await fixture.db.pool.query('SELECT plan_bytes FROM manual_preparation WHERE id=$1', [
        preview.id,
      ])
    ).rows[0]
    return JSON.parse(row.plan_bytes.toString('utf8')) as {
      version: string
      effects: { kind: string; input: Record<string, string> }[]
      attachments: { stockOperationKey: string; versionId: string }[]
      partAttachments: {
        version: { versionId: string }
        prior: { artifactKey: string; runId: string; operationKey: string; pk: string } | null
      }[]
      partImages: { part: string | null; version: { versionId: string } }[]
      gapsFills: { kind: string; part: string; version?: { versionId: string } }[]
      evidence: unknown[]
    }
  }

  /** What Changes › Ready to add shows of the preparation, read over HTTP. */
  async function treeOf(fixture: Fixture, preview: ManualPreviewDto) {
    const read = await fixture.http(`/preparations/${preview.id}/tree`)
    assert.strictEqual(read.status, 200, JSON.stringify(read.value))
    return read.value as PreparationTreeDto
  }

  /** Lots decided as add stock to RES-0144 (or fill what's missing), Match settled. */
  async function decided(fixture: Fixture, option: 'add_stock_1' | 'fill_gaps_1') {
    const batch = await draftLots(fixture)
    await settle(fixture)
    for (const lotId of batch.lots) {
      await answer(fixture, batch.batchId, lotId, option)
    }
    return batch
  }

  test('an add-stock lot needs a stock photo, and a Part photo only when its Part has none', async (t) => {
    const fixture = await stageFixture(t, res0144())
    const { batchId, lots } = await decided(fixture, 'add_stock_1')
    const [a] = lots
    assert.deepEqual(await blockedCodes(fixture, batchId, [a]), [
      'part_image_required',
      'stock_image_required',
    ])
    const [stock] = await crops(fixture, batchId, a, 1)
    await confirmImages(fixture, batchId, a, null, [stock])
    assert.deepEqual(await blockedCodes(fixture, batchId, [a]), ['part_image_required'])
  })

  test('an add-stock lot whose Part has an image isn’t asked for a Part photo, and a confirmed one isn’t planned', async (t) => {
    const fixture = await stageFixture(t, res0144('/media/part_images/r.png'))
    const { batchId, lots } = await decided(fixture, 'add_stock_1')
    const [a] = lots
    assert.deepEqual(await blockedCodes(fixture, batchId, [a]), ['stock_image_required'])
    const [part, stock] = await crops(fixture, batchId, a, 2)
    await confirmImages(fixture, batchId, a, part, [stock])
    const preview = await prepared(fixture, batchId, [a])
    const stored = await plan(fixture, preview)
    assert.deepEqual(stored.partImages, [])
    assert.strictEqual(stored.attachments.length, 1)
  })

  test('an entire /3 add-stock run sets the Part image, then adds the stock with both stock photos attached', async (t) => {
    const fixture = await stageFixture(t, res0144())
    const { batchId, lots } = await decided(fixture, 'add_stock_1')
    const [a] = lots
    const [part, first, second] = await crops(fixture, batchId, a, 3)
    await confirmImages(fixture, batchId, a, part, [first, second])
    const preview = await prepared(fixture, batchId, [a])
    const stored = await plan(fixture, preview)
    assert.strictEqual(stored.version, 'bench-effects-plan/3')
    assert.deepEqual(
      stored.partImages.map((image) => [image.part, image.version.versionId]),
      [['144', part]],
    )
    assert.deepEqual(
      stored.attachments.map((item) => item.versionId).sort(),
      [first, second].sort(),
    )
    assert.strictEqual(preview.effects[0].part_id, '144')
    // Ready to add shows the Part image as an update to RES-0144, and both stock photos.
    const tree = await treeOf(fixture, preview)
    assert.strictEqual(tree.complete, true)
    const shown = (tree.nodes ?? []).filter(
      (node) => node.kind === 'attachment' || node.key === 'part:pk:144',
    )
    assert.deepEqual(
      shown.map((node) => [node.kind, node.state, node.parent_key]),
      [
        ['part', 'update', null],
        ['attachment', 'new', `stock:${a}`],
        ['attachment', 'new', `stock:${a}`],
        ['attachment', 'new', 'part:pk:144'],
      ],
    )
    assert.strictEqual(shown[0].changes?.[0].field, 'Image')
    const run = await approveAndRun(fixture, preview)
    assert.strictEqual(run.state, 'settled_complete', JSON.stringify(run))
    const writes = (await fixture.fake.records())
      .filter((record) => record.method !== 'GET')
      .map((record) => `${record.method} ${record.path}`)
    assert.deepEqual(writes, [
      'PATCH /api/part/144/',
      'POST /api/stock/',
      'POST /api/stock/attachment/',
      'POST /api/stock/attachment/',
    ])
    assert.strictEqual(run.attachments?.length, 2)
  })

  test('eight stock photos on a lot are accepted, and its attachment as a ninth is blocked', async (t) => {
    const fixture = await stageFixture(t)
    const { batchId, lots } = await draftLots(fixture)
    await settle(fixture)
    const [a] = lots
    const eight = await crops(fixture, batchId, a, 8)
    await confirmImages(fixture, batchId, a, null, eight)
    const preview = await prepared(fixture, batchId, [a])
    assert.strictEqual((await plan(fixture, preview)).attachments.length, 8)
    // The lot's own attachment selection makes a ninth stock photo.
    const extra = await seedOriginal(fixture, batchId, 'image/png', [a])
    await fixture.db.pool.query(
      `INSERT INTO media_attachment_selection(id,batch_id,subject_id,mode,version_id,destination,revision,actor_id)
     VALUES($1,$2,$3,'selected',$4,'lot_attachment',1,$5)`,
      [randomUUID(), batchId, a, extra.version, fixture.identity.actor],
    )
    assert.deepEqual(await blockedCodes(fixture, batchId, [a]), ['stock_image_limit'])
  })

  test(
    'a preparation at exactly 64 evidence versions is approved and run, its full run read over HTTP, and one more is blocked',
    { timeout: 600000 },
    async (t) => {
      const fixture = await stageFixture(t)
      const { batchId, lots } = await draftLots(fixture, 2)
      await settle(fixture)
      // Four lots, each with eight stock photos cropped from photos of their own: 64 versions.
      const originals = new Map<string, Original>()
      for (const lotId of lots) {
        const made: string[] = []
        for (let index = 0; index < 8; index += 1) {
          const original = await seedOriginal(fixture, batchId, 'image/png', [lotId])
          originals.set(lotId, original)
          made.push(await seedCrop(fixture, batchId, original))
        }
        await confirmImages(fixture, batchId, lotId, null, made)
      }
      const preview = await prepared(fixture, batchId, lots)
      const stored = await plan(fixture, preview)
      assert.strictEqual(stored.evidence.length, 64)
      assert.strictEqual(stored.attachments.length, 32)
      const run = await approveAndRun(fixture, preview)
      assert.strictEqual(run.state, 'settled_complete', JSON.stringify(run.state))
      assert.strictEqual(run.attachments?.length, 32)
      assert.ok((run.attachments ?? []).every((item) => item.certainty === 'confirmed'))
      // A Part photo cropped from a photo already counted adds one version: 65.
      const fresh = await draftLots(fixture, 2)
      await settle(fixture)
      for (const lotId of fresh.lots) {
        const made: string[] = []
        let last: Original | undefined
        for (let index = 0; index < 8; index += 1) {
          last = await seedOriginal(fixture, fresh.batchId, 'image/png', [lotId])
          made.push(await seedCrop(fixture, fresh.batchId, last))
        }
        const part = lotId === fresh.lots[0] ? await seedCrop(fixture, fresh.batchId, last!) : null
        await confirmImages(fixture, fresh.batchId, lotId, part, made)
      }
      assert.deepEqual(await blockedCodes(fixture, fresh.batchId, fresh.lots), [
        'media_scope_limit',
      ])
      // 64 crop versions again, and the batch's new supplier with a logo of a photo of its own: 65.
      const logoBatch = await draftLots(fixture, 2)
      await settle(fixture)
      // The last batch's lots are still unapproved with the same MPN: each is decided a new Part.
      for (const lotId of logoBatch.lots) {
        const open = (await matchOf(fixture, logoBatch.batchId)).questions.some(
          (question) => question.lot_id === lotId && question.state === 'open',
        )
        if (open) {
          await answer(fixture, logoBatch.batchId, lotId, 'new_part')
        }
      }
      for (const lotId of logoBatch.lots) {
        const made: string[] = []
        for (let index = 0; index < 8; index += 1) {
          const original = await seedOriginal(fixture, logoBatch.batchId, 'image/png', [lotId])
          made.push(await seedCrop(fixture, logoBatch.batchId, original))
        }
        await confirmImages(fixture, logoBatch.batchId, lotId, null, made)
      }
      const logo = await seedOriginal(fixture, logoBatch.batchId, 'image/png')
      const current = await snapshot(fixture, logoBatch.batchId)
      const defaults = current.defaults.location as Extract<
        CaptureSnapshotDto['defaults']['location'],
        { mode: 'set' }
      >
      const supplier = randomUUID()
      await logoBatch.capture.edit({
        kind: 'batch_settings',
        title: current.title,
        default_location: { mode: 'set', value: defaults.value },
        intent: {
          supplier: { absent: false, selection: { mode: 'draft', draft_id: supplier } },
          order: { reference: { mode: 'auto' }, purchase_date: { mode: 'auto' } },
          shared_tags: { manual: [], auto: false },
        },
        notes: { batch: null, order: null },
        drafts: [
          {
            draft_id: supplier,
            kind: 'company',
            value: {
              name: 'Acme Reels',
              description: '',
              also_manufacturer: false,
              logo: { evidence_id: logo.evidence, version_id: logo.version },
            },
          },
        ],
      } as never)
      assert.deepEqual(await blockedCodes(fixture, logoBatch.batchId, logoBatch.lots), [
        'media_scope_limit',
      ])
    },
  )

  /** A media command through the public route, at the batch's current media revision. */
  async function mediaCommand(fixture: Fixture, batchId: string, change: Record<string, unknown>) {
    const media = await fixture.http(`/batches/${batchId}/media`)
    assert.strictEqual(media.status, 200, JSON.stringify(media.value))
    return fixture.http(`/batches/${batchId}/media/commands`, {
      expected_revision: (media.value as { revision: string }).revision,
      change,
    })
  }

  /** A decoded photo of the batch, linked to the lot through the public media command. */
  async function lotPhoto(fixture: Fixture, batchId: string, lotId: string, seed: number) {
    const photo = await seedStoredPhoto(fixture.db.pool, fixture.store!, {
      batchId,
      actorId: fixture.identity.actor,
      label: `Photo of lot ${seed}`,
      seed,
    })
    const linked = await mediaCommand(fixture, batchId, {
      kind: 'link',
      evidence_id: photo.evidence,
      subject_id: lotId,
      linked: true,
    })
    assert.strictEqual(linked.status, 200, JSON.stringify(linked.value))
    return {
      evidence: photo.evidence,
      version: photo.version,
      digest: createHash('sha256').update(photo.original).digest('hex'),
    }
  }

  async function selectImages(
    fixture: Fixture,
    batchId: string,
    lotId: string,
    partImage: MediaLitViewRecipeDto | null,
    stockImages: MediaLitViewRecipeDto[],
  ) {
    return mediaCommand(fixture, batchId, {
      kind: 'select_images',
      subject_id: lotId,
      part_image: partImage,
      stock_images: stockImages,
    })
  }

  test('two lots for one image-less Part with different Part photos are blocked until one clears its own, then the other’s sets it once', async (t) => {
    const fixture = await stageFixture(t, res0144())
    const { batchId, lots } = await decided(fixture, 'add_stock_1')
    const [a, b] = lots
    // Each lot has its own photo, decoded into a Part crop and a stock crop.
    const photoA = await lotPhoto(fixture, batchId, a, 41)
    const photoB = await lotPhoto(fixture, batchId, b, 42)
    const partA = await seedDecodedCrop(fixture, batchId, photoA)
    const stockA = await seedDecodedCrop(fixture, batchId, photoA)
    const partB = await seedDecodedCrop(fixture, batchId, photoB)
    const stockB = await seedDecodedCrop(fixture, batchId, photoB)
    for (const [lotId, part, stock] of [
      [a, partA, stockA],
      [b, partB, stockB],
    ] as const) {
      const selected = await selectImages(fixture, batchId, lotId, part.recipe, [stock.recipe])
      assert.strictEqual(selected.status, 200, JSON.stringify(selected.value))
    }
    assert.deepEqual(await blockedCodes(fixture, batchId, [a, b]), ['part_image_choice_required'])
    // A's Part photo isn't B's to confirm.
    const outside = await selectImages(fixture, batchId, b, partA.recipe, [stockB.recipe])
    assert.strictEqual(outside.status, 409, JSON.stringify(outside.value))
    assert.strictEqual((outside.value as { code: string }).code, 'image_source_outside_lot')
    // B clears its competing Part photo and keeps its stock photo: A's sets RES-0144 for both.
    const cleared = await selectImages(fixture, batchId, b, null, [stockB.recipe])
    assert.strictEqual(cleared.status, 200, JSON.stringify(cleared.value))
    const preview = await prepared(fixture, batchId, [a, b])
    const stored = await plan(fixture, preview)
    assert.deepEqual(
      stored.partImages.map((image) => [image.part, image.version.versionId]),
      [['144', partA.derivation]],
    )
    assert.deepEqual(
      stored.attachments
        .map((item) => [item.stockOperationKey, item.versionId])
        .sort((x, y) => x[0].localeCompare(y[0])),
      [
        [a, stockA.derivation],
        [b, stockB.derivation],
      ].sort((x, y) => x[0].localeCompare(y[0])),
    )
    const run = await approveAndRun(fixture, preview)
    assert.strictEqual(run.state, 'settled_complete', JSON.stringify(run.state))
    const patches = (await fixture.fake.records()).filter((record) => record.method === 'PATCH')
    assert.strictEqual(patches.length, 1)
  })

  test('a confirmed photo moved to another lot no longer counts for its old lot, which must confirm again', async (t) => {
    const fixture = await stageFixture(t, res0144('/media/part_images/r.png'))
    const { batchId, lots } = await decided(fixture, 'add_stock_1')
    const [a, b] = lots
    const photo = await lotPhoto(fixture, batchId, a, 51)
    const stock = await seedDecodedCrop(fixture, batchId, photo)
    const selected = await selectImages(fixture, batchId, a, null, [stock.recipe])
    assert.strictEqual(selected.status, 200, JSON.stringify(selected.value))
    // The photo moves from A to B through the public link edits; A's selection stays as it was.
    for (const [lotId, linked] of [
      [a, false],
      [b, true],
    ] as const) {
      const moved = await mediaCommand(fixture, batchId, {
        kind: 'link',
        evidence_id: photo.evidence,
        subject_id: lotId,
        linked,
      })
      assert.strictEqual(moved.status, 200, JSON.stringify(moved.value))
    }
    const result = await prepare(fixture, batchId, [a])
    assert.strictEqual(result.status, 'blocked', JSON.stringify(result))
    const issues = (result as { issues: ManualIssueDto[] }).issues
    assert.deepEqual(
      issues.map((value) => [value.code, value.lot_id]),
      [['image_source_outside_lot', a]],
    )
    assert.match(issues[0].message, /Photo of lot 51/)
  })

  test('more confirmed fills than one preparation can carry block it by name, not as an internal error', async (t) => {
    // RES-0144's category maps 33 key parameters, none filled on the Part.
    const templates = Array.from({ length: 33 }, (_, index) => 201 + index)
    const fixture = await stageFixture(t, {
      ...res0144('/media/part_images/r.png'),
      categoryParameters: templates.map((template) => ({
        pk: template + 110,
        category: 90,
        template,
      })),
    })
    const { batchId, lots } = await decided(fixture, 'fill_gaps_1')
    const [a] = lots
    await confirmImages(fixture, batchId, a, null, await crops(fixture, batchId, a, 1))
    for (const template of templates) {
      const latest = await snapshot(fixture, batchId)
      const confirmed = await fixture.http(`/batches/${batchId}/edits`, {
        expected_revision: latest.revision,
        change: {
          kind: 'confirm_fill',
          lot_id: a,
          part_pk: '144',
          template_pk: String(template),
          value: `${template}`,
          source: { kind: 'operator' },
          base: null,
        },
      })
      assert.strictEqual(confirmed.status, 200, JSON.stringify(confirmed.value))
    }
    assert.deepEqual(await blockedCodes(fixture, batchId, [a]), ['gaps_fill_capacity'])
  })

  test('two lots disagreeing on many parameters of one Part get one issue each, and the blocked response replays', async (t) => {
    const templates = Array.from({ length: 51 }, (_, index) => 201 + index)
    const fixture = await stageFixture(t, {
      ...res0144('/media/part_images/r.png'),
      categoryParameters: templates.map((template) => ({
        pk: template + 110,
        category: 90,
        template,
      })),
    })
    const { batchId, lots } = await decided(fixture, 'fill_gaps_1')
    for (const lotId of lots) {
      await confirmImages(fixture, batchId, lotId, null, await crops(fixture, batchId, lotId, 1))
      for (const template of templates) {
        const latest = await snapshot(fixture, batchId)
        const confirmed = await fixture.http(`/batches/${batchId}/edits`, {
          expected_revision: latest.revision,
          change: {
            kind: 'confirm_fill',
            lot_id: lotId,
            part_pk: '144',
            template_pk: String(template),
            value: `${lotId.slice(0, 4)}-${template}`,
            source: { kind: 'operator' },
            base: null,
          },
        })
        assert.strictEqual(confirmed.status, 200, JSON.stringify(confirmed.value))
      }
    }
    const scope = {
      expected_batch_revision: (await snapshot(fixture, batchId)).revision,
      selected_lot_ids: lots,
    }
    const reviewed = await fixture.http(`/batches/${batchId}/reviews`, scope)
    assert.strictEqual(reviewed.status, 200, JSON.stringify(reviewed.value))
    const key = randomUUID()
    const first = await fixture.http(`/batches/${batchId}/preparations`, scope, key)
    assert.strictEqual(first.status, 200, JSON.stringify(first.value))
    const issues = (first.value as { issues: ManualIssueDto[] }).issues
    assert.deepEqual(
      issues.map((value) => [value.code, value.lot_id]).sort(),
      lots.map((lotId) => ['parameter_choice_required', lotId]).sort(),
    )
    assert.match(issues[0].message, /201 and 50 more/)
    const replay = await fixture.http(`/batches/${batchId}/preparations`, scope, key)
    assert.strictEqual(replay.status, 200, JSON.stringify(replay.value))
    assert.deepEqual(replay.value, first.value)
  })

  test('a crop confirmed in Images and also selected as the lot’s attachment is uploaded once', async (t) => {
    const fixture = await stageFixture(t, res0144('/media/part_images/r.png'))
    const { batchId, lots } = await decided(fixture, 'add_stock_1')
    const [a] = lots
    const photo = await lotPhoto(fixture, batchId, a, 61)
    const stock = await seedDecodedCrop(fixture, batchId, photo)
    const confirmed = await selectImages(fixture, batchId, a, null, [stock.recipe])
    assert.strictEqual(confirmed.status, 200, JSON.stringify(confirmed.value))
    const attached = await mediaCommand(fixture, batchId, {
      kind: 'select_attachment',
      subject_id: a,
      mode: 'selected',
      version_id: stock.derivation,
      destination: 'lot_attachment',
    })
    assert.strictEqual(attached.status, 200, JSON.stringify(attached.value))
    const preview = await prepared(fixture, batchId, [a])
    const stored = await plan(fixture, preview)
    assert.deepEqual(
      stored.attachments.map((item) => [item.stockOperationKey, item.versionId]),
      [[a, stock.derivation]],
    )
    const run = await approveAndRun(fixture, preview)
    assert.strictEqual(run.state, 'settled_complete', JSON.stringify(run.state))
    const uploads = (await fixture.fake.records()).filter(
      (record) => record.method === 'POST' && record.path === '/api/stock/attachment/',
    )
    assert.strictEqual(uploads.length, 1)
  })

  test('a blocked preparation retains every overflow issue by lot and reason and replays the same pages', async (t) => {
    const fixture = await stageFixture(t)
    const capture = await fixture.seedCapture()
    const batchId = capture.batch.id
    const scope = {
      expected_batch_revision: capture.batch.revision,
      selected_lot_ids: [capture.a.id],
    }
    const key = randomUUID()
    const issues = Array.from({ length: 153 }, (_, index) => ({
      lot_id: index % 2 ? capture.a.id : capture.b.id,
      run_id: null,
      code: index % 3 ? 'image_not_ready' : 'part_image_required',
      message: `Resolve image ${index}`,
    }))
    const first = (await transaction(fixture.api.pool, (client) =>
      idempotent(client, commandScope(fixture.config, 'manual_prepare', batchId, key), scope, () =>
        blockedPreparation(client, batchId, issues),
      ),
    )) as { issue_groups: string }
    const replay = await fixture.http(`/batches/${batchId}/preparations`, scope, key)
    assert.strictEqual(replay.status, 200)
    assert.deepEqual(replay.value, first)
    const fetchPage = async (id: string) => {
      const res = await fixture.http(`/preparation-issue-pages/${id}`)
      assert.strictEqual(res.status, 200)
      return res.value as PreparationIssuePageDto
    }
    const summary = await fetchPage(first.issue_groups)
    assert.strictEqual(summary.kind, 'groups')
    if (summary.kind !== 'groups') assert.fail()
    assert.strictEqual(summary.groups.length, 4)
    for (const group of summary.groups) {
      const expected = issues.filter(
        (item) => item.lot_id === group.lot_id && item.code === group.code,
      )
      assert.strictEqual(group.count, expected.length)
      let next: string | null = group.details
      const actual: ManualIssueDto[] = []
      while (next) {
        const details = await fetchPage(next)
        if (details.kind !== 'details') assert.fail()
        actual.push(...details.issues)
        next = details.next
      }
      assert.deepEqual(actual, expected)
    }
    await expect(
      readPreparationIssues(
        fixture.api.pool,
        { ...fixture.config, actorId: randomUUID() },
        first.issue_groups,
      ),
    ).rejects.toThrow(/preparation_issue_page_missing/)
  })

  test('old inline preparation receipts redact an inaccessible run on small and overflow replays', async (t) => {
    const fixture = await stageFixture(t)
    const capture = await fixture.seedCapture()
    const batchId = capture.batch.id
    const scope = {
      expected_batch_revision: capture.batch.revision,
      selected_lot_ids: [capture.a.id],
    }
    const hidden = randomUUID()
    for (const length of [1, 101]) {
      const key = randomUUID()
      const issues = Array.from({ length }, () => ({
        lot_id: capture.a.id,
        run_id: hidden,
        code: 'original_contribution_already_approved',
        message: 'Contribution already approved.',
      }))
      await transaction(fixture.api.pool, (client) =>
        idempotent(
          client,
          commandScope(fixture.config, 'manual_prepare', batchId, key),
          scope,
          async () => ({ issues }),
        ),
      )
      const replay = () => fixture.http(`/batches/${batchId}/preparations`, scope, key)
      const first = await replay()
      assert.strictEqual(first.status, 200, JSON.stringify(first.value))
      assert.strictEqual(JSON.stringify(first.value).includes(hidden), false)
      assert.deepEqual((await replay()).value, first.value)
      if (length > 100) {
        const summary = await fixture.http(`/preparation-issue-pages/${first.value.issue_groups}`)
        const detail = await fixture.http(
          `/preparation-issue-pages/${summary.value.groups[0].details}`,
        )
        assert.strictEqual(detail.status, 200)
        assert.ok(detail.value.issues.length)
        assert.strictEqual(JSON.stringify(detail.value).includes(hidden), false)
      }
    }
  })

  test('a parameter populated before preparation blocks stock until the stale confirmation is cleared', async (t) => {
    const fixture = await stageFixture(t, {
      ...res0144('/media/part_images/r.png'),
      categoryParameters: [{ pk: 311, category: 90, template: 201 }],
    })
    const {
      batchId,
      lots: [lotId],
    } = await decided(fixture, 'fill_gaps_1')
    await confirmImages(fixture, batchId, lotId, null, await crops(fixture, batchId, lotId, 1))
    const confirm = async (value: string | null, base: string | null) => {
      const response = await fixture.http(`/batches/${batchId}/edits`, {
        expected_revision: (await snapshot(fixture, batchId)).revision,
        change: {
          kind: 'confirm_fill',
          lot_id: lotId,
          part_pk: '144',
          template_pk: '201',
          value,
          source: { kind: 'operator' },
          base,
        },
      })
      assert.strictEqual(response.status, 200, JSON.stringify(response.value))
    }
    await confirm('4k7', null)
    const checked = await fixture.http(`/batches/${batchId}/match/checks`, { lot_ids: [lotId] })
    assert.strictEqual(checked.status, 202)
    await settlePendingSearches(
      fixture.api.pool,
      processing(fixture),
      matchSearch(fixture.api.pool, processing(fixture), undefined),
    )
    assert.strictEqual(
      (await matchOf(fixture, batchId)).lots.find((lot) => lot.lot_id === lotId)?.state,
      'unavailable',
    )
    await fixture.fake.seedMatch({
      parameters: [{ pk: 3002, model_type: 'part', model_id: 144, template: 201, data: '10k' }],
    })
    assert.deepEqual(await blockedCodes(fixture, batchId, [lotId]), [
      'parameter_fill_no_longer_missing',
    ])
    await confirm(null, '4k7')
    assert.deepEqual((await plan(fixture, await prepared(fixture, batchId, [lotId]))).gapsFills, [])
  })

  test('a confirmed fill whose Part’s key parameters pass 3 can’t establish blocks preparation, never dropped', async (t) => {
    let hideCategory = false
    const wrap = (reader: MatchReader): MatchReader => ({
      ...reader,
      category: (pk) =>
        hideCategory ? Promise.resolve({ kind: 'not_found' as const }) : reader.category(pk),
    })
    const fixture = await stageFixture(
      t,
      {
        ...res0144('/media/part_images/r.png'),
        categoryParameters: [{ pk: 311, category: 90, template: 201 }],
      },
      'stage',
      wrap,
    )
    const { batchId, lots } = await decided(fixture, 'fill_gaps_1')
    const [a] = lots
    await confirmImages(fixture, batchId, a, null, await crops(fixture, batchId, a, 1))
    const latest = await snapshot(fixture, batchId)
    for (const value of [' ', '4\t7']) {
      const refused = await fixture.http(`/batches/${batchId}/edits`, {
        expected_revision: latest.revision,
        change: {
          kind: 'confirm_fill',
          lot_id: a,
          part_pk: '144',
          template_pk: '201',
          value,
          source: { kind: 'operator' },
          base: null,
        },
      })
      assert.strictEqual(refused.status, 422)
    }
    const confirmed = await fixture.http(`/batches/${batchId}/edits`, {
      expected_revision: latest.revision,
      change: {
        kind: 'confirm_fill',
        lot_id: a,
        part_pk: '144',
        template_pk: '201',
        value: '10k',
        source: { kind: 'operator' },
        base: null,
      },
    })
    assert.strictEqual(confirmed.status, 200, JSON.stringify(confirmed.value))
    // RES-0144 still names category 90, but its detail read now finds nothing.
    hideCategory = true
    assert.deepEqual(await blockedCodes(fixture, batchId, [a]), ['fill_parameters_unknown'])
    // An older server could retain whitespace. Preparation names the issue before encoding any plan.
    hideCategory = false
    await fixture.db.pool.query(
      `INSERT INTO capture_fill_confirmation
     (id,batch_id,lot_id,part_pk,template_pk,value,source_kind,revision,actor_id)
     SELECT gen_random_uuid(),batch_id,lot_id,part_pk,template_pk,' ','operator',revision+1,actor_id
     FROM capture_fill_confirmation WHERE lot_id=$1`,
      [a],
    )
    assert.deepEqual(await blockedCodes(fixture, batchId, [a]), ['invalid_parameter_fill'])
  })

  test('a lot on a draft an earlier run created reuses that Part, but a New Part decision against it is blocked', async (t) => {
    const fixture = await stageFixture(t)
    const { batchId, lots } = await draftLots(fixture)
    await settle(fixture)
    const [a, b] = lots
    // A's run creates the draft's Part.
    const first = await approveAndRun(fixture, await prepared(fixture, batchId, [a]))
    assert.strictEqual(first.state, 'settled_complete', JSON.stringify(first.state))
    const created = (
      await fixture.db.pool.query<{ pk: string }>('SELECT pk::text FROM fake_part ORDER BY pk')
    ).rows.map((row) => row.pk)
    assert.strictEqual(created.length, 1)
    // B, on the same draft with its clear verdict, adds its stock to that Part.
    const reused = await plan(fixture, await prepared(fixture, batchId, [b]))
    assert.deepEqual(reused.effects.length, 0)
    const operations = (reused as unknown as { operations: { part: string | null }[] }).operations
    assert.deepEqual(
      operations.map((operation) => operation.part),
      created,
    )
    // InvenTree now holds it under the lot's MPN; checked again, B is decided a new Part.
    await fixture.fake.seedMatch({
      parts: [{ pk: Number(created[0]), name: MPN, category: 90 }],
      categories: [{ pk: 90, name: 'Passives' }],
      manufacturerParts: [
        {
          pk: 9501,
          part: Number(created[0]),
          mpn: MPN,
          manufacturer: 61,
          manufacturer_name: 'Company 61',
        },
      ],
    })
    const checked = await fixture.http(`/batches/${batchId}/match/checks`, { lot_ids: [b] })
    assert.strictEqual(checked.status, 202, JSON.stringify(checked.value))
    await settle(fixture)
    await answer(fixture, batchId, b, 'new_part')
    // The draft still resolves to the Part the operator declined: B needs a draft of its own.
    assert.deepEqual(await blockedCodes(fixture, batchId, [b]), ['match_target_disagrees'])
  })

  /** Each lot's representative Research attempt and its last message sequence. */
  const researchAttempts = new Map<string, { id: string; sequence: number }>()

  for (const hasImage of [true, false]) {
    test(`an operator choice of a Part with image present=${hasImage} requests the required photos and reaches approval`, async (t) => {
      const fixture = await stageFixture(t, res0144(hasImage ? '/media/part_images/r.png' : null))
      // The fixture's lots are added without evidence, and their Part is then set to Part 29.
      const capture = await fixture.seedCapture()
      const batchId = capture.batch.id
      const originalChoice = capture.batch.parts.find((part) => part.id === capture.partId)!.choice
      const lotOf = async (lotId: string) =>
        (await matchOf(fixture, batchId)).lots.find((item) => item.lot_id === lotId)!
      const first = await lotOf(capture.a.id)
      assert.strictEqual(first.identity.kind, 'operator')
      assert.strictEqual(first.state, 'decided')
      assert.strictEqual(first.target?.part_pk, '29')
      // Later edits of the lots' quantity and location don't decide again.
      assert.strictEqual(first.outcome?.revision, '1')

      // Choosing another existing Part decides again for it, in the edit's own transaction.
      const observed = await fixture.http(`/batches/${batchId}/observations`, {
        model: 'part',
        pk: '144',
      })
      assert.strictEqual(observed.status, 201, JSON.stringify(observed.value))
      const observation = observed.value as CaptureObservationDto
      await capture.edit({
        kind: 'part',
        id: capture.partId,
        choice: {
          mode: 'set',
          value: {
            observation_id: observation.id,
            target_context_id: observation.target_context_id,
            model: 'part',
            pk: '144',
          },
        },
      })
      for (const lotId of [capture.a.id, capture.b.id]) {
        const lot = await lotOf(lotId)
        assert.strictEqual(lot.state, 'decided')
        assert.notStrictEqual(lot.generation, lot.settled_generation)
        assert.deepEqual(lot.outcome?.basis, { kind: 'decision', decision: 'add_stock' })
        assert.deepEqual(lot.outcome?.research, { stage: 'research', mode: 'skipped' })
        assert.strictEqual(lot.outcome?.images.mode, 'waiting')
        assert.strictEqual(lot.outcome?.revision, '2')
        assert.strictEqual(lot.target?.part_pk, '144')
        assert.strictEqual(lot.identity_revision, first.identity_revision)
        assert.deepEqual(lot.waits, ['images'])
      }
      await settle(fixture)
      for (const lotId of [capture.a.id, capture.b.id]) {
        const lot = await lotOf(lotId)
        assert.strictEqual(lot.generation, lot.settled_generation)
        assert.deepEqual(lot.outcome?.images, {
          stage: 'images',
          mode: 'stock',
          part_image: !hasImage,
        })
        assert.deepEqual(lot.waits, [])
      }
      // Pinned to the identity revision and key digest of the lot's settled request.
      const pins = await fixture.db.pool.query<{ pinned: boolean }>(
        `SELECT o.identity_revision=m.identity_revision AND o.keys_digest=s.keys_digest AS pinned
     FROM processing_match m
     JOIN processing_match_outcome o ON o.lot_id=m.lot_id AND o.revision=m.outcome_revision
     JOIN processing_match_search s ON s.lot_id=m.lot_id AND s.generation=m.settled_generation
     WHERE m.lot_id = ANY($1::uuid[])`,
        [[capture.a.id, capture.b.id]],
      )
      assert.deepEqual(
        pins.rows.map((row) => row.pinned),
        [true, true],
      )
      // Nothing is left for the sweep: no search was requested and Capture's binding is Match's.
      const decidedAt = (await lotOf(capture.a.id)).generation
      await settle(fixture)
      assert.strictEqual((await lotOf(capture.a.id)).generation, decidedAt)

      const [stock, part] = await crops(fixture, batchId, capture.a.id, hasImage ? 1 : 2)
      await confirmImages(fixture, batchId, capture.a.id, part ?? null, [stock])
      const preview = await prepared(fixture, batchId, [capture.a.id])
      const validation = await fixture.db.pool.query<{ kind: string; result: string }>(
        'SELECT kind,result FROM manual_match_validation WHERE lot_id=$1',
        [capture.a.id],
      )
      assert.deepEqual(validation.rows, [{ kind: 'operator_choice', result: 'passed' }])
      // Pass 3 searches nothing: its one read is the chosen Part's detail, for whether it has an image.
      const reads = await fixture.db.pool.query<{ intent_bytes: Buffer; outcome: string }>(
        `SELECT i.intent_bytes,r.outcome FROM manual_list_read_intent i
     JOIN manual_list_read_result r ON r.intent_id=i.id WHERE i.lot_id=$1`,
        [capture.a.id],
      )
      assert.deepEqual(
        reads.rows.map((row) => [JSON.parse(row.intent_bytes.toString('utf8')).read, row.outcome]),
        [['get_part', 'found']],
      )
      const images = (await plan(fixture, preview)).partImages
      assert.deepEqual(
        images.map((image) => [image.part, image.version.versionId]),
        hasImage ? [] : [['144', part]],
      )
      const run = await approveAndRun(fixture, preview)
      assert.strictEqual(run.preparation_id, preview.id)

      const rebound = await fixture.http(`/batches/${batchId}/edits`, {
        expected_revision: (await snapshot(fixture, batchId)).revision,
        change: { kind: 'part', id: capture.partId, choice: originalChoice },
      })
      assert.strictEqual(rebound.status, 200, JSON.stringify(rebound.value))
      await settle(fixture)
      const match = await matchOf(fixture, batchId)
      const question = match.questions.find((q) => q.lot_id === capture.a.id && q.state === 'open')
      assert.strictEqual(question?.kind, 'contribution')
      assert.deepEqual((await lotOf(capture.a.id)).waits, ['research', 'images'])
      const gate = await transaction(fixture.db.pool, (client) =>
        matchGate(client, capture.a.id, 'images'),
      )
      assert.deepEqual(gate, { allowed: false, reason: 'held' })
    })
  }

  /**
   * A representative `research/1` of the lot's Research under its current outcome, naming a
   * datasheet: only the rows Review reads, written with constraint triggers off.
   */
  async function researchDatasheet(
    fixture: Fixture,
    batchId: string,
    lotId: string,
    datasheet: Record<string, unknown>,
  ) {
    const lot = (await matchOf(fixture, batchId)).lots.find((item) => item.lot_id === lotId)!
    const client = await fixture.db.pool.connect()
    try {
      await client.query('BEGIN')
      await client.query('SET LOCAL session_replication_role = replica')
      const attempt = researchAttempts.get(lotId) ?? { id: randomUUID(), sequence: 0 }
      attempt.sequence += 1
      researchAttempts.set(lotId, attempt)
      const ids = { attempt: attempt.id, message: randomUUID(), proposal: randomUUID() }
      const value = Buffer.from(
        JSON.stringify({ schema_version: 'research/1', subject_id: lotId, datasheet }),
      )
      await client.query(
        `INSERT INTO processing_message(id,attempt_id,sequence,envelope_bytes,envelope_digest,disposition)
       VALUES($1,$2,$3,'\\x7b7d',sha256('\\x7b7d'),'accepted')`,
        [ids.message, ids.attempt, attempt.sequence],
      )
      await client.query(
        'INSERT INTO processing_proposal(id,attempt_id,message_id,value_bytes,value_digest) VALUES($1,$2,$3,$4,sha256($4))',
        [ids.proposal, ids.attempt, ids.message, value],
      )
      await client.query(
        `INSERT INTO processing_proposal_match(proposal_id,lot_id,outcome_revision,identity_revision,binding)
       VALUES($1,$2,$3,$4,'{}')`,
        [ids.proposal, lotId, lot.outcome!.revision, lot.identity_revision],
      )
      await client.query('COMMIT')
    } finally {
      client.release()
    }
  }

  /** The PDF the operator selects as the Part attachment of the lot's Part: its datasheet. */
  async function selectDatasheet(fixture: Fixture, batchId: string, lotId: string, pdf: Original) {
    const partSubjectId = (await snapshot(fixture, batchId)).lots.find(
      (lot) => lot.id === lotId,
    )!.part_subject_id!
    await fixture.db.pool.query(
      `INSERT INTO media_attachment_selection(id,batch_id,subject_id,subject_kind,mode,version_id,destination,revision,actor_id)
     VALUES($1,$2,$3,'part','selected',$4,'part_attachment',
       (SELECT coalesce(max(revision),0)+1 FROM media_attachment_selection WHERE subject_id=$3),$5)`,
      [randomUUID(), batchId, partSubjectId, pdf.version, fixture.identity.actor],
    )
  }

  test('fill what’s missing adds the selected datasheet once for the Part, and leaves its link', async (t) => {
    const fixture = await stageFixture(t, res0144('/media/part_images/r.png'))
    const { batchId, lots } = await decided(fixture, 'fill_gaps_1')
    for (const lotId of lots) {
      await confirmImages(fixture, batchId, lotId, null, await crops(fixture, batchId, lotId, 1))
    }
    const pdf = await seedOriginal(fixture, batchId, 'application/pdf')
    // Both lots were relinked to one Part subject for RES-0144, so one selection serves both.
    await selectDatasheet(fixture, batchId, lots[0], pdf)
    const preview = await prepared(fixture, batchId, lots)
    const stored = await plan(fixture, preview)
    assert.deepEqual(
      stored.gapsFills.map((fill) => [fill.kind, fill.part, fill.version?.versionId]),
      [['datasheet', '144', pdf.version]],
    )
    const tree = await treeOf(fixture, preview)
    assert.strictEqual(tree.complete, true)
    assert.deepEqual(
      (tree.nodes ?? [])
        .filter((node) => node.key.startsWith('datasheet:'))
        .map((node) => [node.kind, node.state, node.parent_key]),
      [['attachment', 'new', 'part:pk:144']],
    )
    // It isn't also planned as an ordinary Part attachment.
    assert.deepEqual((stored as { partAttachments?: unknown[] }).partAttachments, [])
    const run = await approveAndRun(fixture, preview)
    assert.strictEqual(run.state, 'settled_complete', JSON.stringify(run.state))
    const records = await fixture.fake.records()
    const uploads = records.filter(
      (record) => record.method === 'POST' && record.path === '/api/attachment/',
    )
    assert.strictEqual(uploads.length, 1)
    assert.match(uploads[0].body.toString('utf8'), /Datasheet/)
    assert.strictEqual(
      records.some((record) => record.method === 'PATCH'),
      false,
    )
  })

  /** Two independent Capture subjects resolve to the same inventory Part. */
  async function chooseSamePartTwice(
    fixture: Fixture,
    batchId: string,
    fill: string,
    stock: string,
  ) {
    await answer(fixture, batchId, fill, 'fill_gaps_1')
    const capture = await snapshot(fixture, batchId)
    const stockSubject = capture.lots.find((lot) => lot.id === stock)!.part_subject_id!
    const fillSubject = capture.lots.find((lot) => lot.id === fill)!.part_subject_id!
    assert.notStrictEqual(stockSubject, fillSubject)
    const choice = capture.parts.find((part) => part.id === fillSubject)!.choice
    const saved = await fixture.http(`/batches/${batchId}/edits`, {
      expected_revision: capture.revision,
      change: { kind: 'part', id: stockSubject, choice },
    })
    assert.strictEqual(saved.status, 200, JSON.stringify(saved.value))
    await settle(fixture)
  }

  async function dismissSeparateSubjects(fixture: Fixture, batchId: string, lots: string[]) {
    for (const lotId of lots) {
      const capture = await snapshot(fixture, batchId)
      const review = (await fixture.http(`/batches/${batchId}/operator-review`))
        .value as OperatorReviewDto
      const warning = review.lots
        .find((item) => item.lot_id === lotId)!
        .issues.find((item) => item.code === 'possible_duplicate_part')!
      const dismissed = await fixture.http(`/batches/${batchId}/issue-dispositions`, {
        expected_batch_revision: capture.revision,
        subject_id: capture.lots.find((lot) => lot.id === lotId)!.part_subject_id,
        code: warning.code,
        dependency_digest: warning.dependency_digest,
        reason: 'These two Capture subjects intentionally select the same inventory Part.',
      })
      assert.strictEqual(dismissed.status, 200, JSON.stringify(dismissed.value))
    }
  }

  test('a later add-stock round reuses the verified datasheet PDF on the same Part', async (t) => {
    const fixture = await stageFixture(t, res0144('/media/part_images/r.png'))
    const {
      batchId,
      lots: [first, later, third],
    } = await draftLots(fixture, 1)
    await settle(fixture)
    await chooseSamePartTwice(fixture, batchId, first, later)
    const edit = async (change: Record<string, unknown>) => {
      const capture = await snapshot(fixture, batchId)
      const saved = await fixture.http(`/batches/${batchId}/edits`, {
        expected_revision: capture.revision,
        change,
      })
      assert.strictEqual(saved.status, 200, JSON.stringify(saved.value))
      return saved.value as CaptureSnapshotDto
    }
    const batch = await edit({ kind: 'add_part', label: 'Third subject' })
    const subject = batch.parts.find((part) => part.label === 'Third subject')!.id
    const chosen = batch.lots.find((lot) => lot.id === later)!.part_subject_id
    await edit({
      kind: 'part',
      id: subject,
      choice: batch.parts.find((part) => part.id === chosen)!.choice,
    })
    await edit({ kind: 'lot', id: third, part_subject_id: subject })
    await settle(fixture)
    for (const lot of [first, later, third]) {
      await confirmImages(fixture, batchId, lot, null, await crops(fixture, batchId, lot, 1))
    }
    const bytes = Buffer.from('%PDF-1.7\nidentical selected copies\n%%EOF')
    const pdf = await seedOriginal(fixture, batchId, 'application/pdf', [], bytes)
    const copy = await seedOriginal(fixture, batchId, 'application/pdf', [], bytes)
    assert.notStrictEqual(pdf.version, copy.version)
    assert.strictEqual(pdf.digest, copy.digest)
    await selectDatasheet(fixture, batchId, first, pdf)
    await selectDatasheet(fixture, batchId, later, copy)
    const another = await seedOriginal(fixture, batchId, 'application/pdf', [], bytes)
    await selectDatasheet(fixture, batchId, third, another)
    await dismissSeparateSubjects(fixture, batchId, [first, later, third])
    const filled = await approveAndRun(fixture, await prepared(fixture, batchId, [first]))
    assert.strictEqual(filled.state, 'settled_complete')
    const upload = filled.supported_effects!.find((effect) => effect.kind === 'datasheet_fill')!
    const pk = upload.remote_pks[0]
    const uploaded = (
      await fixture.db.pool.query('SELECT filename FROM fake_part_attachment WHERE pk=$1', [pk])
    ).rows[0]
    const expected = [`/api/attachment/${pk}/`, `/media/attachments/part/144/${uploaded.filename}`]
    const reads = async () =>
      (await fixture.fake.records())
        .filter((record) => record.method === 'GET' && expected.includes(record.path))
        .map((record) => record.path)
    const before = (await reads()).length
    const next = await prepared(fixture, batchId, [later, third])
    const stored = await plan(fixture, next)
    assert.deepEqual(
      stored.partAttachments.map((item) => item.version.versionId).sort(),
      [copy.version, another.version].sort(),
    )
    for (const transfer of stored.partAttachments) {
      assert.strictEqual(transfer.prior?.runId, filled.run_id)
      assert.strictEqual(transfer.prior?.operationKey, upload.operation_key)
    }
    assert.deepEqual((await reads()).slice(before), [...expected, ...expected])
    assert.strictEqual(
      stored.effects.some((effect) => effect.kind === 'part_attachment'),
      false,
    )
    assert.strictEqual((await approveAndRun(fixture, next)).state, 'settled_complete')
    assert.deepEqual((await reads()).slice(before + 4), [...expected, ...expected])
    const uploads = (await fixture.fake.records()).filter(
      (record) => record.method === 'POST' && record.path === '/api/attachment/',
    )
    assert.strictEqual(uploads.length, 1)
    assert.strictEqual(
      (await fixture.fake.records()).filter(
        (row) => row.method === 'POST' && row.path === '/api/stock/',
      ).length,
      3,
    )
  })

  test('two Capture subjects selecting one PDF in a mixed approval upload it once as the datasheet', async (t) => {
    const fixture = await stageFixture(t, res0144('/media/part_images/r.png'))
    const {
      batchId,
      lots: [fill, stock],
    } = await draftLots(fixture)
    await settle(fixture)
    await chooseSamePartTwice(fixture, batchId, fill, stock)
    const bytes = Buffer.from('%PDF-1.7\nidentical selected copies\n%%EOF')
    const pdf = await seedOriginal(fixture, batchId, 'application/pdf', [], bytes)
    const copy = await seedOriginal(fixture, batchId, 'application/pdf', [], bytes)
    assert.notStrictEqual(pdf.version, copy.version)
    assert.strictEqual(pdf.digest, copy.digest)
    for (const lot of [fill, stock]) {
      await confirmImages(fixture, batchId, lot, null, await crops(fixture, batchId, lot, 1))
      await selectDatasheet(fixture, batchId, lot, lot === fill ? pdf : copy)
    }
    await dismissSeparateSubjects(fixture, batchId, [fill, stock])
    const result = await approveAndRun(fixture, await prepared(fixture, batchId, [fill, stock]))
    assert.strictEqual(result.state, 'settled_complete')
    const uploads = (await fixture.fake.records()).filter(
      (record) => record.method === 'POST' && record.path === '/api/attachment/',
    )
    assert.strictEqual(uploads.length, 1)
    assert.match(uploads[0].body.toString('utf8'), /Datasheet/)
  })

  test('an existing ordinary PDF transfer blocks a second upload for a missing datasheet', async (t) => {
    const fixture = await stageFixture(t, res0144('/media/part_images/r.png'))
    const {
      batchId,
      lots: [first, later],
    } = await draftLots(fixture)
    await settle(fixture)
    await chooseSamePartTwice(fixture, batchId, later, first)
    for (const lot of [first, later]) {
      await confirmImages(fixture, batchId, lot, null, await crops(fixture, batchId, lot, 1))
    }
    const bytes = Buffer.from('%PDF-1.7\nidentical selected copies\n%%EOF')
    const pdf = await seedOriginal(fixture, batchId, 'application/pdf', [], bytes)
    const copy = await seedOriginal(fixture, batchId, 'application/pdf', [], bytes)
    assert.notStrictEqual(pdf.version, copy.version)
    assert.strictEqual(pdf.digest, copy.digest)
    await selectDatasheet(fixture, batchId, first, pdf)
    await selectDatasheet(fixture, batchId, later, copy)
    await dismissSeparateSubjects(fixture, batchId, [first, later])
    assert.strictEqual(
      (await approveAndRun(fixture, await prepared(fixture, batchId, [first]))).state,
      'settled_complete',
    )
    assert.deepEqual(await blockedCodes(fixture, batchId, [later]), ['datasheet_transfer_conflict'])
    assert.strictEqual(
      (await fixture.fake.records()).filter(
        (r) => r.method === 'POST' && r.path === '/api/attachment/',
      ).length,
      1,
    )
  })

  test('a later preparation reports the earlier datasheet conflict when no upload was sent', async (t) => {
    const fixture = await stageFixture(t, res0144('/media/part_images/r.png'))
    const {
      batchId,
      lots: [fill, stock],
    } = await draftLots(fixture)
    await settle(fixture)
    await chooseSamePartTwice(fixture, batchId, fill, stock)
    const pdf = await seedOriginal(fixture, batchId, 'application/pdf')
    for (const lot of [fill, stock]) {
      await confirmImages(fixture, batchId, lot, null, await crops(fixture, batchId, lot, 1))
      await selectDatasheet(fixture, batchId, lot, pdf)
    }
    await dismissSeparateSubjects(fixture, batchId, [fill, stock])
    const first = await approveAndRun(
      fixture,
      await prepared(fixture, batchId, [fill]),
      async () => {
        await fixture.fake.seedMatch({
          attachments: [
            {
              pk: 6601,
              model_type: 'part',
              model_id: 144,
              attachment: '/media/attachments/part/144/ds.pdf',
              comment: 'Datasheet',
            },
          ],
        })
      },
    )
    assert.strictEqual(first.state, 'settled_incomplete')
    assert.deepEqual(await blockedCodes(fixture, batchId, [stock]), ['datasheet_transfer_conflict'])
    assert.strictEqual(
      (await fixture.fake.records()).filter(
        (row) => row.method === 'POST' && row.path === '/api/attachment/',
      ).length,
      0,
    )
  })

  test('a datasheet Research found but none selected blocks the fill until the operator selects the file', async (t) => {
    const fixture = await stageFixture(t, res0144('/media/part_images/r.png'))
    const { batchId, lots } = await decided(fixture, 'fill_gaps_1')
    const [a] = lots
    await confirmImages(fixture, batchId, a, null, await crops(fixture, batchId, a, 1))
    await researchDatasheet(fixture, batchId, a, {
      url: 'https://example.com/res.pdf',
      sources: [],
    })
    assert.deepEqual(await blockedCodes(fixture, batchId, [a]), ['datasheet_file_required'])
    const pdf = await seedOriginal(fixture, batchId, 'application/pdf')
    await selectDatasheet(fixture, batchId, a, pdf)
    const preview = await prepared(fixture, batchId, [a])
    assert.deepEqual(
      (await plan(fixture, preview)).gapsFills.map((fill) => fill.version?.versionId),
      [pdf.version],
    )
  })

  test('two lots filling one Part parameter are coalesced when equal and blocked when different, and fills create or update', async (t) => {
    const fixture = await stageFixture(t, {
      ...res0144('/media/part_images/r.png'),
      // Template 201 has no row on the Part; 202 has an empty one.
      parameters: [{ pk: 3002, model_type: 'part', model_id: 144, template: 202, data: '' }],
      categoryParameters: [
        { pk: 311, category: 90, template: 201 },
        { pk: 312, category: 90, template: 202 },
      ],
    })
    const { batchId, lots } = await decided(fixture, 'fill_gaps_1')
    const [a, b] = lots
    for (const lotId of lots) {
      await confirmImages(fixture, batchId, lotId, null, await crops(fixture, batchId, lotId, 1))
    }
    // The operator confirms each lot's values in Records, as `confirm_fill` edits.
    const confirm = async (lotId: string, template: string, value: string, base: string | null) => {
      const latest = await snapshot(fixture, batchId)
      const result = await fixture.http(`/batches/${batchId}/edits`, {
        expected_revision: latest.revision,
        change: {
          kind: 'confirm_fill',
          lot_id: lotId,
          part_pk: '144',
          template_pk: template,
          value,
          source: { kind: 'operator' },
          base,
        },
      })
      assert.strictEqual(result.status, 200, JSON.stringify(result.value))
    }
    await confirm(a, '201', '10k', null)
    await confirm(a, '202', '1%', null)
    await confirm(b, '201', '4k7', null)
    assert.deepEqual(await blockedCodes(fixture, batchId, [a, b]), ['parameter_choice_required'])
    await confirm(b, '201', '10k', '4k7')
    const preview = await prepared(fixture, batchId, [a, b])
    const stored = (await plan(fixture, preview)) as unknown as {
      gapsFills: { kind: string; template: string; value: string; expected: unknown }[]
    }
    assert.deepEqual(
      stored.gapsFills.map((fill) => [fill.kind, fill.template, fill.value, fill.expected]),
      [
        ['parameter', '201', '10k', { row: null }],
        ['parameter', '202', '1%', { row: '3002', data: '' }],
      ],
    )
    // Ready to add shows each fill with its template and value: a new row, and an empty row filled.
    const tree = await treeOf(fixture, preview)
    assert.strictEqual(tree.complete, true)
    assert.deepEqual(
      (tree.nodes ?? [])
        .filter((node) => node.key.startsWith('parameter_fill:'))
        .map((node) => [node.label, node.state, node.parent_key]),
      [
        ['Parameter 201: 10k', 'new', 'part:pk:144'],
        ['Parameter 202: 1%', 'update', 'part:pk:144'],
      ],
    )
    const run = await approveAndRun(fixture, preview)
    assert.strictEqual(run.state, 'settled_complete', JSON.stringify(run.state))
    const writes = (await fixture.fake.records())
      .filter((record) => record.method !== 'GET' && record.path.includes('/parameter/'))
      .map((record) => `${record.method} ${record.path}`)
    assert.deepEqual(writes.sort(), ['PATCH /api/parameter/3002/', 'POST /api/parameter/'])
  })

  test('a fill whose follow-up read of the Part’s parameter rows fails is blocked, with no executable preparation', async (t) => {
    // Only the second read of RES-0144's parameters, pass 3's read of the rows to fill, fails.
    let mode: 'normal' | 'unavailable' | 'populated' = 'normal'
    let rowReads = 0
    const wrap = (reader: MatchReader): MatchReader => ({
      ...reader,
      list: ((operation, timeoutMs) => {
        if (mode !== 'normal' && operation.kind === 'list_part_parameters') {
          rowReads += 1
          if (rowReads > 1) {
            if (mode === 'populated') {
              return Promise.resolve({
                kind: 'found',
                count: 1,
                rows: [
                  {
                    pk: '555',
                    model_type: 'part.part',
                    model_id: '144',
                    template: '201',
                    data: '4k7',
                  },
                ],
              })
            }
            return Promise.resolve({ kind: 'unavailable', reason: 'transport' })
          }
        }
        return reader.list(operation, timeoutMs)
      }) as MatchReader['list'],
    })
    const fixture = await stageFixture(
      t,
      {
        ...res0144('/media/part_images/r.png'),
        categoryParameters: [{ pk: 311, category: 90, template: 201 }],
      },
      'stage',
      wrap,
    )
    const { batchId, lots } = await decided(fixture, 'fill_gaps_1')
    const [a] = lots
    await confirmImages(fixture, batchId, a, null, await crops(fixture, batchId, a, 1))
    const latest = await snapshot(fixture, batchId)
    const confirmed = await fixture.http(`/batches/${batchId}/edits`, {
      expected_revision: latest.revision,
      change: {
        kind: 'confirm_fill',
        lot_id: a,
        part_pk: '144',
        template_pk: '201',
        value: '10k',
        source: { kind: 'operator' },
        base: null,
      },
    })
    assert.strictEqual(confirmed.status, 200, JSON.stringify(confirmed.value))
    mode = 'unavailable'
    assert.deepEqual(await blockedCodes(fixture, batchId, [a]), ['match_validation_unavailable'])
    assert.strictEqual(rowReads, 2)
    const plans = await fixture.db.pool.query(
      'SELECT count(*)::int AS count FROM manual_preparation WHERE batch_id=$1',
      [batchId],
    )
    assert.strictEqual(plans.rows[0].count, 0)
    const recorded = await fixture.db.pool.query<{ result: string }>(
      'SELECT result FROM manual_match_validation WHERE lot_id=$1',
      [a],
    )
    assert.deepEqual(
      recorded.rows.map((row) => row.result),
      ['unavailable'],
    )
    rowReads = 0
    mode = 'populated'
    assert.deepEqual(await blockedCodes(fixture, batchId, [a]), ['match_validation_unavailable'])
    assert.strictEqual(rowReads, 2)
  })

  /** Each lot's review state in operator review. */
  async function reviewStates(fixture: Fixture, batchId: string, lotIds: string[]) {
    const read = await fixture.http(`/batches/${batchId}/operator-review`)
    assert.strictEqual(read.status, 200, JSON.stringify(read.value))
    const lots = (read.value as { lots: { lot_id: string; review_state: string }[] }).lots
    return lotIds.map((lotId) => lots.find((lot) => lot.lot_id === lotId)?.review_state)
  }

  async function reviewLots(fixture: Fixture, batchId: string, lotIds: string[]) {
    const reviewed = await fixture.http(`/batches/${batchId}/reviews`, {
      expected_batch_revision: (await snapshot(fixture, batchId)).revision,
      selected_lot_ids: lotIds,
    })
    assert.strictEqual(reviewed.status, 200, JSON.stringify(reviewed.value))
  }

  /** The facts in a subject's retained reviews, latest first. */
  async function reviewFacts(fixture: Fixture, subjectId: string) {
    const rows = await fixture.db.pool.query<{ dependency_bytes: Buffer }>(
      'SELECT dependency_bytes FROM manual_review WHERE subject_id=$1 ORDER BY created_at DESC',
      [subjectId],
    )
    return rows.rows.map((row) => JSON.parse(row.dependency_bytes.toString('utf8')).facts)
  }

  test('a changed image selection or confirmed fill needs the lot reviewed again, and leaves other lots reviewed', async (t) => {
    const fixture = await stageFixture(t, {
      ...res0144('/media/part_images/r.png'),
      categoryParameters: [{ pk: 311, category: 90, template: 201 }],
    })
    const { batchId, lots } = await decided(fixture, 'fill_gaps_1')
    const [a, b] = lots
    const [firstA, secondA] = await crops(fixture, batchId, a, 2)
    const [onlyB] = await crops(fixture, batchId, b, 1)
    await confirmImages(fixture, batchId, a, null, [firstA])
    await confirmImages(fixture, batchId, b, null, [onlyB])
    await reviewLots(fixture, batchId, [a, b])
    assert.deepEqual(await reviewStates(fixture, batchId, [a, b]), ['reviewed', 'reviewed'])
    // The review binds each lot's images as versioned facts.
    const [facts] = await reviewFacts(fixture, a)
    assert.strictEqual(facts.version, 'manual-lot-review/3')
    assert.deepEqual(
      facts.stageInputs.images.map((image: { role: string; version_id: string }) => [
        image.role,
        image.version_id,
      ]),
      [['stock_image', firstA]],
    )

    // Confirming another crop from the same lot's photos changes only A's facts.
    await confirmImages(fixture, batchId, a, null, [secondA])
    assert.deepEqual(await reviewStates(fixture, batchId, [a, b]), [
      'changed_after_review',
      'reviewed',
    ])
    const scope = {
      expected_batch_revision: (await snapshot(fixture, batchId)).revision,
      selected_lot_ids: [a],
    }
    const unreviewed = await fixture.http(`/batches/${batchId}/preparations`, scope)
    assert.strictEqual(unreviewed.status, 200, JSON.stringify(unreviewed.value))
    assert.deepEqual(
      (unreviewed.value as { issues: ManualIssueDto[] }).issues.map((value) => value.code),
      ['current_review_required'],
    )
    // Reviewed again, the plan attaches the crop that review saw.
    const preview = await prepared(fixture, batchId, [a])
    assert.deepEqual(
      (await plan(fixture, preview)).attachments.map((item) => item.versionId),
      [secondA],
    )

    // A confirmed fill value is bound the same way: changing it needs A reviewed again.
    const confirm = async (value: string, base: string | null) => {
      const latest = await snapshot(fixture, batchId)
      const result = await fixture.http(`/batches/${batchId}/edits`, {
        expected_revision: latest.revision,
        change: {
          kind: 'confirm_fill',
          lot_id: a,
          part_pk: '144',
          template_pk: '201',
          value,
          source: { kind: 'operator' },
          base,
        },
      })
      assert.strictEqual(result.status, 200, JSON.stringify(result.value))
    }
    await confirm('10k', null)
    await reviewLots(fixture, batchId, [a])
    await confirm('4k7', '10k')
    assert.deepEqual(await reviewStates(fixture, batchId, [a, b]), [
      'changed_after_review',
      'reviewed',
    ])
  })

  test('a lot with no confirmed images or fills records that it has none in its review facts', async (t) => {
    const fixture = await stageFixture(t, res0144('/media/part_images/r.png'))
    const { batchId, lots } = await draftLots(fixture)
    await settle(fixture)
    const [a] = lots
    await reviewLots(fixture, batchId, [a])
    const [facts] = await reviewFacts(fixture, a)
    assert.strictEqual(facts.stageInputs, null)
    assert.strictEqual(facts.version, 'manual-lot-review/3')
    assert.deepEqual(await reviewStates(fixture, batchId, [a]), ['reviewed'])
  })

  test('a lot whose confirmed crop failed to derive is blocked', async (t) => {
    const fixture = await stageFixture(t)
    const { batchId, lots } = await draftLots(fixture)
    await settle(fixture)
    const [a] = lots
    const failed = await seedCrop(
      fixture,
      batchId,
      await seedOriginal(fixture, batchId),
      'malformed',
    )
    await confirmImages(fixture, batchId, a, null, [failed])
    assert.deepEqual(await blockedCodes(fixture, batchId, [a]), ['image_derivation_failed'])
  })

  test('a new Part’s confirmed photo becomes its image, and an earlier effects version refuses it by name', async (t) => {
    const stage = await stageFixture(t)
    const { batchId, lots } = await draftLots(stage)
    await settle(stage)
    const [a] = lots
    const [part, stock] = await crops(stage, batchId, a, 2)
    await confirmImages(stage, batchId, a, part, [stock])
    const stored = await plan(stage, await prepared(stage, batchId, [a]))
    assert.deepEqual(
      stored.partImages.map((image) => [image.part, image.version.versionId]),
      [[null, part]],
    )
    assert.deepEqual(
      stored.effects.map((effect) => effect.kind),
      ['create_part', 'manufacturer', 'part_image'],
    )

    const older = await stageFixture(t, {}, 'records')
    const batch = await draftLots(older)
    await settle(older)
    const [lot] = batch.lots
    const [olderPart, olderStock] = await crops(older, batch.batchId, lot, 2)
    await confirmImages(older, batch.batchId, lot, olderPart, [olderStock])
    assert.deepEqual(await blockedCodes(older, batch.batchId, [lot]), [
      'part_image_unavailable',
      'stock_images_unavailable',
    ])
  })

  /** A representative Examine lead sealed `/6`: only the rows the pipeline-version rule reads. */
  async function sixLead(fixture: Fixture, batchId: string) {
    const client = await fixture.db.pool.connect()
    try {
      await client.query('BEGIN')
      await client.query('SET LOCAL session_replication_role = replica')
      const ids = { input: randomUUID(), attempt: randomUUID(), job: randomUUID() }
      const bytes = Buffer.from(JSON.stringify({ schema_version: 'bench-intake-input/6' }))
      await client.query(
        'INSERT INTO processing_input(id,batch_id,capture_revision,manifest_bytes,manifest_digest) VALUES ($1,$2,1,$3,sha256($3))',
        [ids.input, batchId, bytes],
      )
      await client.query(
        `INSERT INTO processing_attempt(id,batch_id,job_id,number,input_id,profile_id,command_id,channel_digest,state)
       VALUES ($1,$2,$3,1,$4,'synthetic-session/1',$5,sha256('x'),'ready')`,
        [ids.attempt, batchId, ids.job, ids.input, randomUUID()],
      )
      await client.query(
        "INSERT INTO processing_job(id,batch_id,subject_id,stage,current_attempt_id,state) VALUES ($1,$2,NULL,'examine',$3,'ready')",
        [ids.job, batchId, ids.attempt],
      )
      await client.query('COMMIT')
    } finally {
      client.release()
    }
  }

  test('a retained /6 lot prepared on the /3 deployment keeps its single attachment and gets no new effects', async (t) => {
    const fixture = await stageFixture(t)
    const { batchId, lots } = await draftLots(fixture)
    await sixLead(fixture, batchId)
    const [a] = lots
    const attached = await seedOriginal(fixture, batchId, 'image/png', [a])
    await fixture.db.pool.query(
      `INSERT INTO media_attachment_selection(id,batch_id,subject_id,mode,version_id,destination,revision,actor_id)
     VALUES($1,$2,$3,'selected',$4,'lot_attachment',1,$5)`,
      [randomUUID(), batchId, a, attached.version, fixture.identity.actor],
    )
    // Confirmed images on a `/6` lot don't become effects.
    const [part, stock] = await crops(fixture, batchId, a, 2)
    await confirmImages(fixture, batchId, a, part, [stock])
    const stored = await plan(fixture, await prepared(fixture, batchId, [a]))
    assert.strictEqual(stored.version, 'bench-effects-plan/3')
    assert.deepEqual(stored.partImages, [])
    assert.deepEqual(stored.gapsFills, [])
    assert.deepEqual(
      stored.attachments.map((item) => item.versionId),
      [attached.version],
    )
  })

  test('a /4 deployment prepares bench-effects-plan/4, then scans, creates, links and attaches the stock photo', async (t) => {
    const fixture = await stageFixture(t, res0144('/media/part_images/r.png'), 'fourth')
    const { batchId, lots } = await decided(fixture, 'add_stock_1')
    const [a] = lots
    const [stock] = await crops(fixture, batchId, a, 1)
    await confirmImages(fixture, batchId, a, null, [stock])
    const preview = await prepared(fixture, batchId, [a])
    const stored = await plan(fixture, preview)
    assert.strictEqual(stored.version, 'bench-effects-plan/4')
    assert.strictEqual(preview.capability, 'owned-fake-effects/4')
    assert.deepEqual(
      preview.supported_effects?.map((effect) => [effect.kind, effect.label]),
      [
        ['link_stock_barcode', 'Link the stock item to its intake barcode'],
        ['stock_attachment', 'Attach selected photo to the stock item'],
      ],
    )
    assert.strictEqual((await treeOf(fixture, preview)).complete, true)
    const run = await approveAndRun(fixture, preview)
    assert.strictEqual(run.state, 'settled_complete', JSON.stringify(run))
    const writes = (await fixture.fake.records())
      .filter((record) => record.method !== 'GET')
      .map((record) => `${record.method} ${record.path}`)
    assert.deepEqual(writes, [
      'POST /api/barcode/',
      'POST /api/stock/',
      'POST /api/barcode/link/',
      'POST /api/barcode/',
      'POST /api/attachment/',
    ])
    assert.deepEqual(
      run.supported_effects
        ?.filter((effect) => effect.kind !== 'create_stock')
        .map((effect) => [effect.kind, effect.certainty]),
      [
        ['link_stock_barcode', 'confirmed'],
        ['stock_attachment', 'confirmed'],
      ],
    )
  })

  test('a /4 run names the stock item of a lost stock photo, and the item owning a taken key', async (t) => {
    const fixture = await stageFixture(t, res0144('/media/part_images/r.png'), 'fourth')
    const { batchId, lots } = await decided(fixture, 'add_stock_1')
    const [a] = lots
    const [stock] = await crops(fixture, batchId, a, 1)
    await confirmImages(fixture, batchId, a, null, [stock])
    const lost = await approveAndRun(fixture, await prepared(fixture, batchId, [a]), () =>
      fixture.fake.fault('attachment_drop'),
    )
    assert.strictEqual(lost.state, 'recovery_required', JSON.stringify(lost))
    const [item] = await fixture.fake.items()
    const upload = lost.supported_effects?.find((effect) => effect.kind === 'stock_attachment')
    assert.deepEqual(
      [upload?.certainty, upload?.manual_inspection, upload?.stock_item],
      ['unknown', true, item.pk],
    )

    const taken = await stageFixture(t, res0144('/media/part_images/r.png'), 'fourth')
    const next = await decided(taken, 'add_stock_1')
    const [b] = next.lots
    const [photo] = await crops(taken, next.batchId, b, 1)
    await confirmImages(taken, next.batchId, b, null, [photo])
    const refused = await approveAndRun(taken, await prepared(taken, next.batchId, [b]), () =>
      taken.fake.fault('key_taken'),
    )
    assert.strictEqual(refused.state, 'settled_incomplete', JSON.stringify(refused))
    const keyed = refused.supported_effects?.find((effect) => effect.kind === 'create_stock')
    const [other] = await taken.fake.items()
    assert.deepEqual(
      [keyed?.conflict, keyed?.key_owner, keyed?.stock_item],
      ['attribution_key_taken', other.pk, undefined],
    )
  })

  test('a /4 lot with a 12 MiB photo is blocked naming it, and nothing is planned', async (t) => {
    const fixture = await stageFixture(t, res0144('/media/part_images/r.png'), 'fourth')
    const { batchId, lots } = await decided(fixture, 'add_stock_1')
    const [a] = lots
    const [stock] = await crops(fixture, batchId, a, 1)
    await confirmImages(fixture, batchId, a, null, [stock])
    const large = await seedOriginal(
      fixture,
      batchId,
      'image/png',
      [a],
      Buffer.alloc(12 * 1024 * 1024, 7),
    )
    await fixture.db.pool.query(
      `INSERT INTO media_attachment_selection(id,batch_id,subject_id,mode,version_id,destination,revision,actor_id)
     VALUES($1,$2,$3,'selected',$4,'lot_attachment',1,$5)`,
      [randomUUID(), batchId, a, large.version, fixture.identity.actor],
    )
    const label = (
      await fixture.db.pool.query('SELECT label FROM media_evidence WHERE id=$1', [large.evidence])
    ).rows[0].label as string
    const result = await prepare(fixture, batchId, [a])
    assert.strictEqual(result.status, 'blocked', JSON.stringify(result))
    const limit = (result as { issues: ManualIssueDto[] }).issues.filter(
      (value) => value.code === 'attachment_exceeds_server_limit',
    )
    assert.strictEqual(limit.length, 1, JSON.stringify(result))
    assert.strictEqual(limit[0].lot_id, a)
    assert.match(limit[0].message, new RegExp(`^${label} is 12.0 MiB`))
    const rows = await fixture.db.pool.query('SELECT count(*)::int AS n FROM manual_preparation')
    assert.strictEqual(rows.rows[0].n, 0, 'no plan is stored')
  })

  test('a /3 lot with a 12 MiB photo still plans, as /3 has no upload limit check', async (t) => {
    const fixture = await stageFixture(t, res0144('/media/part_images/r.png'))
    const { batchId, lots } = await decided(fixture, 'add_stock_1')
    const [a] = lots
    const [stock] = await crops(fixture, batchId, a, 1)
    await confirmImages(fixture, batchId, a, null, [stock])
    const large = await seedOriginal(
      fixture,
      batchId,
      'image/png',
      [a],
      Buffer.alloc(12 * 1024 * 1024, 7),
    )
    await fixture.db.pool.query(
      `INSERT INTO media_attachment_selection(id,batch_id,subject_id,mode,version_id,destination,revision,actor_id)
     VALUES($1,$2,$3,'selected',$4,'lot_attachment',1,$5)`,
      [randomUUID(), batchId, a, large.version, fixture.identity.actor],
    )
    const stored = await plan(fixture, await prepared(fixture, batchId, [a]))
    assert.strictEqual(stored.version, 'bench-effects-plan/3')
    assert.ok(stored.attachments.some((item) => item.versionId === large.version))
  })

  test('a /4 new supplier with a 12 MiB logo is blocked naming it', async (t) => {
    const fixture = await stageFixture(t, res0144('/media/part_images/r.png'), 'fourth')
    const { batchId, lots } = await decided(fixture, 'add_stock_1')
    const [a] = lots
    const [stock] = await crops(fixture, batchId, a, 1)
    await confirmImages(fixture, batchId, a, null, [stock])
    const logo = await seedOriginal(
      fixture,
      batchId,
      'image/png',
      [],
      Buffer.alloc(12 * 1024 * 1024, 9),
    )
    const current = await snapshot(fixture, batchId)
    const defaults = current.defaults.location as Extract<
      CaptureSnapshotDto['defaults']['location'],
      { mode: 'set' }
    >
    const supplier = randomUUID()
    // Answering the match moved the batch on, so the edit names the revision read just now.
    const edited = await fixture.http(`/batches/${batchId}/edits`, {
      expected_revision: current.revision,
      change: {
        kind: 'batch_settings',
        title: current.title,
        default_location: { mode: 'set', value: defaults.value },
        intent: {
          supplier: { absent: false, selection: { mode: 'draft', draft_id: supplier } },
          order: { reference: { mode: 'auto' }, purchase_date: { mode: 'auto' } },
          shared_tags: { manual: [], auto: false },
        },
        notes: { batch: null, order: null },
        drafts: [
          {
            draft_id: supplier,
            kind: 'company',
            value: {
              name: 'Acme Reels',
              description: '',
              also_manufacturer: false,
              logo: { evidence_id: logo.evidence, version_id: logo.version },
            },
          },
        ],
      },
    })
    assert.strictEqual(edited.status, 200, JSON.stringify(edited.value))
    const label = (
      await fixture.db.pool.query('SELECT label FROM media_evidence WHERE id=$1', [logo.evidence])
    ).rows[0].label as string
    const result = await prepare(fixture, batchId, [a])
    assert.strictEqual(result.status, 'blocked', JSON.stringify(result))
    const limit = (result as { issues: ManualIssueDto[] }).issues.filter(
      (value) => value.code === 'attachment_exceeds_server_limit',
    )
    assert.strictEqual(limit.length, 1, JSON.stringify(result))
    assert.strictEqual(limit[0].lot_id, null)
    assert.match(limit[0].message, new RegExp(`^${label} is 12.0 MiB`))
  })
})
