import { useSystemClock } from '#test/support/clocks.ts'
import { randomUUID } from 'node:crypto'
import { assert, test, describe } from 'vitest'
import type {
  CaptureObservationDto,
  CaptureSnapshotDto,
  ManualPreviewDto,
  ManualRunDto,
  OperatorReviewDto,
  PreparationTreeDto,
} from '@invimport/contracts'
import { transaction } from '#/db/database.ts'
import { matchGate } from '#/processing/match/gate.service.ts'
import { executeManualDispatch } from '#/review/runner/runner.service.ts'
import {
  answer,
  blockedCodes,
  decided,
  draftLots,
  lotPhoto,
  matchOf,
  mediaCommand,
  MPN,
  plan,
  prepared,
  res0144,
  selectDatasheet,
  selectImages,
  settle,
  snapshot,
  stageFixture,
  type StageFixture,
} from '#test/support/stage-preparation.ts'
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
  type Fixture = StageFixture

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

  /** What Changes › Ready to add shows of the preparation, read over HTTP. */
  async function treeOf(fixture: Fixture, preview: ManualPreviewDto) {
    const read = await fixture.http(`/preparations/${preview.id}/tree`)
    assert.strictEqual(read.status, 200, JSON.stringify(read.value))
    return read.value as PreparationTreeDto
  }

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

  test('a file an earlier round withheld for a datasheet already there can go with a later lot', async (t) => {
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
    const later = await plan(fixture, await prepared(fixture, batchId, [stock]))
    assert.deepEqual(
      later.partAttachments.map(({ version, prior }) => [version.versionId, prior]),
      [[pdf.version, null]],
    )
    assert.strictEqual(
      (await fixture.fake.records()).filter(
        (row) => row.method === 'POST' && row.path === '/api/attachment/',
      ).length,
      0,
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
        ['Parameter 202', 'update', 'part:pk:144'],
      ],
    )
    const run = await approveAndRun(fixture, preview)
    assert.strictEqual(run.state, 'settled_complete', JSON.stringify(run.state))
    const writes = (await fixture.fake.records())
      .filter((record) => record.method !== 'GET' && record.path.includes('/parameter/'))
      .map((record) => `${record.method} ${record.path}`)
    assert.deepEqual(writes.sort(), ['PATCH /api/parameter/3002/', 'POST /api/parameter/'])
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
      [upload?.certainty, upload?.effect_answers?.lost?.not_made_ready, upload?.stock_item],
      ['unknown', false, item.pk],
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
})
