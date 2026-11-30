import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { test, type TestContext } from 'node:test'
import type {
  BatchMatchDto,
  CaptureObservationDto,
  CaptureSnapshotDto,
  ManualIssueDto,
  ManualPreviewDto,
  ManualRunDto,
  MediaLitViewRecipeDto,
} from '@invimport/contracts'
import { transaction } from '#/db/database.ts'
import { canonicalMedia } from '#/media/encoding.ts'
import type { ProcessingConfig } from '#/processing/attempts.ts'
import { requestDriftedSearches } from '#/processing/match/commands.ts'
import { matchSearch } from '#/processing/match/search.ts'
import { settlePendingSearches } from '#/processing/match/settle.ts'
import { executeManualDispatch } from '#/review/runner.ts'
import type { MatchFakeRecords } from '../fixtures/inventory-fake.ts'
import { manualFixture } from '../support/manual.ts'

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

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAD0lEQVQImWP4ICLHdUIDAAhZAh0cg3OhAAAAAElFTkSuQmCC',
  'base64',
)

function processing(fixture: Fixture) {
  return fixture.config as unknown as ProcessingConfig
}

async function stageFixture(
  t: TestContext,
  records: MatchFakeRecords = {},
  deployment: 'stage' | 'records' = 'stage',
) {
  const fixture = await manualFixture({
    media: true,
    match: true,
    ...(deployment === 'stage' ? { stage: true } : { records: true }),
  })
  t.after(() => fixture.dispose())
  await fixture.fake.seedMatch(records)
  return fixture
}

async function settle(fixture: Fixture) {
  for (;;) {
    await requestDriftedSearches(fixture.api.pool, processing(fixture))
    const settled = await settlePendingSearches(
      fixture.api.pool,
      processing(fixture),
      matchSearch(fixture.api.pool, processing(fixture), fixture.matchReader),
    )
    if (!settled.length) {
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
  assert.equal(response.status, 201, JSON.stringify(response.value))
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
  assert.equal(answered.status, 200, JSON.stringify(answered.value))
}

async function prepare(fixture: Fixture, batchId: string, lotIds: string[]) {
  const scope = {
    expected_batch_revision: (await snapshot(fixture, batchId)).revision,
    selected_lot_ids: lotIds,
  }
  const reviewed = await fixture.http(`/batches/${batchId}/reviews`, scope)
  assert.equal(reviewed.status, 200, JSON.stringify(reviewed.value))
  const prepared = await fixture.http(`/batches/${batchId}/preparations`, scope)
  assert.equal(prepared.status, 200, JSON.stringify(prepared.value))
  return prepared.value as
    | { status: 'prepared'; preparation: ManualPreviewDto }
    | { status: 'blocked'; issues: ManualIssueDto[] }
}

async function prepared(fixture: Fixture, batchId: string, lotIds: string[]) {
  const result = await prepare(fixture, batchId, lotIds)
  assert.equal(result.status, 'prepared', JSON.stringify(result))
  return (result as { preparation: ManualPreviewDto }).preparation
}

async function blockedCodes(fixture: Fixture, batchId: string, lotIds: string[]) {
  const result = await prepare(fixture, batchId, lotIds)
  assert.equal(result.status, 'blocked', JSON.stringify(result))
  return [
    ...new Set((result as { issues: ManualIssueDto[] }).issues.map((value) => value.code)),
  ].sort()
}

async function approveAndRun(fixture: Fixture, preview: ManualPreviewDto) {
  const approved = await fixture.http(`/preparations/${preview.id}/approvals`, {
    preparation_id: preview.id,
    expected_plan_sha256: preview.plan_sha256,
    expected_review_fingerprint: preview.review_fingerprint,
    selected_lot_ids: preview.selected_lot_ids,
    expected_target_revision: preview.target_revision,
  })
  assert.equal(approved.status, 200, JSON.stringify(approved.value))
  const runId = approved.value.run_id as string
  const before = (await fixture.http(`/runs/${runId}`)).value as ManualRunDto
  const started = await fixture.http(`/runs/${runId}/start`, {
    expected_run_revision: before.revision,
  })
  assert.equal(started.status, 200, JSON.stringify(started.value))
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
  assert.equal(read.status, 200, JSON.stringify(read.value))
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
    partImages: { part: string | null; version: { versionId: string } }[]
    gapsFills: { kind: string; part: string; version?: { versionId: string } }[]
    evidence: unknown[]
  }
}

let unique = 0

/** A ready original of the batch, as the decoder leaves it, optionally linked to lots. */
async function seedOriginal(
  fixture: Fixture,
  batchId: string,
  mediaType: 'image/png' | 'application/pdf' = 'image/png',
  linkedTo: string[] = [],
) {
  unique += 1
  const bytes = Buffer.concat([PNG, Buffer.from(`original ${unique}`)])
  const ids = { evidence: randomUUID(), version: randomUUID(), decode: randomUUID() }
  const digest = createHash('sha256').update(bytes).digest()
  await transaction(fixture.db.pool, async (client) => {
    await fixture.store!.publish(client, bytes)
    await client.query('INSERT INTO media_batch(batch_id) VALUES($1) ON CONFLICT DO NOTHING', [
      batchId,
    ])
    await client.query(
      'INSERT INTO media_blob(digest,byte_size) VALUES($1,$2) ON CONFLICT DO NOTHING',
      [digest, String(bytes.length)],
    )
    await client.query(
      'INSERT INTO media_evidence(id,batch_id,label,actor_id) VALUES($1,$2,$3,$4)',
      [ids.evidence, batchId, `Photo ${unique}`, fixture.identity.actor],
    )
    await client.query(
      `INSERT INTO media_version(id,batch_id,evidence_id,kind,blob_digest,media_type,actor_id)
       VALUES($1,$2,$3,'original',$4,$5,$6)`,
      [ids.version, batchId, ids.evidence, digest, mediaType, fixture.identity.actor],
    )
    await client.query(
      "INSERT INTO media_decode_command(id,batch_id,version_id,build) VALUES($1,$2,$3,'stage-preparation/1')",
      [ids.decode, batchId, ids.version],
    )
    await client.query(
      "INSERT INTO media_decode_result(command_id,state,decoder_build) VALUES($1,'ready','stage-preparation/1')",
      [ids.decode],
    )
    for (const lotId of linkedTo) {
      await client.query(
        `INSERT INTO media_subject_link(id,batch_id,evidence_id,subject_id,linked,revision,actor_id)
         VALUES($1,$2,$3,$4,true,1,$5)`,
        [randomUUID(), batchId, ids.evidence, lotId, fixture.identity.actor],
      )
    }
  })
  return { evidence: ids.evidence, version: ids.version, digest: digest.toString('hex') }
}

type Original = Awaited<ReturnType<typeof seedOriginal>>

/** A crop of the original, decoded as the media worker leaves it, or failed. */
async function seedCrop(fixture: Fixture, batchId: string, original: Original, state = 'ready') {
  unique += 1
  const bytes = Buffer.concat([PNG, Buffer.from(`crop ${unique}`)])
  const digest = createHash('sha256').update(bytes).digest()
  const recipe: MediaLitViewRecipeDto = {
    version: 'bench-intake-view/2',
    source_version_id: original.version,
    source_digest: original.digest,
    page: 1,
    page_width: 32,
    page_height: 24,
    view: {
      region: { x: unique % 16, y: 0, width: 16, height: 12 },
      quarter_turns: 0,
      straighten_millidegrees: 0,
    },
    light: {
      white_balance: false,
      contrast_clip_permille: null,
      gamma_thousandths: null,
      sharpen: false,
    },
  }
  const recipeBytes = Buffer.from(canonicalMedia(recipe))
  const recipeDigest = createHash('sha256').update(recipeBytes).digest()
  const ids = { derivation: randomUUID(), decode: randomUUID() }
  await transaction(fixture.db.pool, async (client) => {
    await client.query(
      `INSERT INTO media_derivation(id,batch_id,evidence_id,source_version_id,recipe_bytes,recipe_digest,actor_id)
       VALUES($1,$2,$3,$4,$5,$6,$7)`,
      [
        ids.derivation,
        batchId,
        original.evidence,
        original.version,
        recipeBytes,
        recipeDigest,
        fixture.identity.actor,
      ],
    )
    await client.query(
      "INSERT INTO media_decode_command(id,batch_id,version_id,derivation_id,build) VALUES($1,$2,$3,$4,'stage-preparation/1')",
      [ids.decode, batchId, original.version, ids.derivation],
    )
    if (state === 'ready') {
      await fixture.store!.publish(client, bytes)
      await client.query(
        'INSERT INTO media_blob(digest,byte_size) VALUES($1,$2) ON CONFLICT DO NOTHING',
        [digest, String(bytes.length)],
      )
      await client.query(
        `INSERT INTO media_version(id,batch_id,evidence_id,kind,blob_digest,media_type,source_version_id,recipe_bytes,recipe_digest,actor_id)
         VALUES($1,$2,$3,'derived',$4,'image/png',$5,$6,$7,$8)`,
        [
          ids.derivation,
          batchId,
          original.evidence,
          digest,
          original.version,
          recipeBytes,
          recipeDigest,
          fixture.identity.actor,
        ],
      )
    }
    await client.query(
      "INSERT INTO media_decode_result(command_id,state,decoder_build) VALUES($1,$2,'stage-preparation/1')",
      [ids.decode, state],
    )
  })
  return ids.derivation
}

/** The lot's confirmed images, as `select_images` appends them: a Part image and stock images. */
async function confirmImages(
  fixture: Fixture,
  batchId: string,
  lotId: string,
  partImage: string | null,
  stockImages: string[],
) {
  await transaction(fixture.db.pool, async (client) => {
    const id = randomUUID()
    await client.query(
      `INSERT INTO media_image_selection(id,batch_id,subject_id,revision,actor_id)
       VALUES($1,$2,$3,(SELECT coalesce(max(revision),0)+1 FROM media_image_selection WHERE subject_id=$3),$4)`,
      [id, batchId, lotId, fixture.identity.actor],
    )
    const items: [string, number, string][] = [
      ...(partImage ? [['part_image', 0, partImage] as [string, number, string]] : []),
      ...stockImages.map(
        (derivation, index) => ['stock_image', index + 1, derivation] as [string, number, string],
      ),
    ]
    for (const [role, position, derivation] of items) {
      await client.query(
        `INSERT INTO media_image_selection_item(selection_id,batch_id,role,position,derivation_id)
         VALUES($1,$2,$3,$4,$5)`,
        [id, batchId, role, position, derivation],
      )
    }
  })
}

/** Crops of their own originals, each original linked to the lot. */
async function crops(fixture: Fixture, batchId: string, lotId: string, count: number) {
  const made: string[] = []
  for (let index = 0; index < count; index += 1) {
    made.push(
      await seedCrop(fixture, batchId, await seedOriginal(fixture, batchId, 'image/png', [lotId])),
    )
  }
  return made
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
  assert.equal(stored.attachments.length, 1)
})

test('an entire /3 add-stock run sets the Part image, then adds the stock with both stock photos attached', async (t) => {
  const fixture = await stageFixture(t, res0144())
  const { batchId, lots } = await decided(fixture, 'add_stock_1')
  const [a] = lots
  const [part, first, second] = await crops(fixture, batchId, a, 3)
  await confirmImages(fixture, batchId, a, part, [first, second])
  const preview = await prepared(fixture, batchId, [a])
  const stored = await plan(fixture, preview)
  assert.equal(stored.version, 'bench-effects-plan/3')
  assert.deepEqual(
    stored.partImages.map((image) => [image.part, image.version.versionId]),
    [['144', part]],
  )
  assert.deepEqual(stored.attachments.map((item) => item.versionId).sort(), [first, second].sort())
  assert.equal(preview.effects[0].part_id, '144')
  const run = await approveAndRun(fixture, preview)
  assert.equal(run.state, 'settled_complete', JSON.stringify(run))
  const writes = (await fixture.fake.records())
    .filter((record) => record.method !== 'GET')
    .map((record) => `${record.method} ${record.path}`)
  assert.deepEqual(writes, [
    'PATCH /api/part/144/',
    'POST /api/stock/',
    'POST /api/stock/attachment/',
    'POST /api/stock/attachment/',
  ])
  assert.equal(run.attachments?.length, 2)
})

test('eight stock photos on a lot are accepted, and its attachment as a ninth is blocked', async (t) => {
  const fixture = await stageFixture(t)
  const { batchId, lots } = await draftLots(fixture)
  await settle(fixture)
  const [a] = lots
  const eight = await crops(fixture, batchId, a, 8)
  await confirmImages(fixture, batchId, a, null, eight)
  const preview = await prepared(fixture, batchId, [a])
  assert.equal((await plan(fixture, preview)).attachments.length, 8)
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
    assert.equal(stored.evidence.length, 64)
    assert.equal(stored.attachments.length, 32)
    const run = await approveAndRun(fixture, preview)
    assert.equal(run.state, 'settled_complete', JSON.stringify(run.state))
    assert.equal(run.attachments?.length, 32)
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
    assert.deepEqual(await blockedCodes(fixture, fresh.batchId, fresh.lots), ['media_scope_limit'])
  },
)

test('two lots for one image-less Part with different Part photos are blocked until they agree, then set it once', async (t) => {
  const fixture = await stageFixture(t, res0144())
  const { batchId, lots } = await decided(fixture, 'add_stock_1')
  const [a, b] = lots
  const [partA, stockA] = await crops(fixture, batchId, a, 2)
  const [partB, stockB] = await crops(fixture, batchId, b, 2)
  await confirmImages(fixture, batchId, a, partA, [stockA])
  await confirmImages(fixture, batchId, b, partB, [stockB])
  assert.deepEqual(await blockedCodes(fixture, batchId, [a, b]), ['part_image_choice_required'])
  // The operator confirms A's Part photo for B too.
  await confirmImages(fixture, batchId, b, partA, [stockB])
  const preview = await prepared(fixture, batchId, [a, b])
  const stored = await plan(fixture, preview)
  assert.deepEqual(
    stored.partImages.map((image) => image.version.versionId),
    [partA],
  )
  const run = await approveAndRun(fixture, preview)
  assert.equal(run.state, 'settled_complete', JSON.stringify(run.state))
  const patches = (await fixture.fake.records()).filter((record) => record.method === 'PATCH')
  assert.equal(patches.length, 1)
})

/** Each lot's representative Research attempt and its last message sequence. */
const researchAttempts = new Map<string, { id: string; sequence: number }>()

/**
 * A representative `research/1` of the lot's Research under its current outcome, naming a
 * datasheet: only the rows Review reads, written with constraint triggers off.
 */
test('an operator lot set to an existing Part records an add-stock decision pinned to its identity, prepared without a search and approved', async (t) => {
  const fixture = await stageFixture(t, res0144('/media/part_images/r.png'))
  // The fixture's lots are added without evidence, and their Part is then set to Part 29.
  const capture = await fixture.seedCapture()
  const batchId = capture.batch.id
  const lotOf = async (lotId: string) =>
    (await matchOf(fixture, batchId)).lots.find((item) => item.lot_id === lotId)!
  const first = await lotOf(capture.a.id)
  assert.equal(first.identity.kind, 'operator')
  assert.equal(first.state, 'decided')
  assert.equal(first.target?.part_pk, '29')
  // Later edits of the lots' quantity and location don't decide again.
  assert.equal(first.outcome?.revision, '1')

  // Choosing another existing Part decides again for it, in the edit's own transaction.
  const observed = await fixture.http(`/batches/${batchId}/observations`, {
    model: 'part',
    pk: '144',
  })
  assert.equal(observed.status, 201, JSON.stringify(observed.value))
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
    assert.equal(lot.state, 'decided')
    assert.equal(lot.generation, lot.settled_generation)
    assert.deepEqual(lot.outcome?.basis, { kind: 'decision', decision: 'add_stock' })
    assert.deepEqual(lot.outcome?.research, { stage: 'research', mode: 'skipped' })
    assert.equal(lot.outcome?.images.mode, 'stock')
    assert.equal(lot.outcome?.revision, '2')
    assert.equal(lot.target?.part_pk, '144')
    assert.equal(lot.identity_revision, first.identity_revision)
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
  assert.equal((await lotOf(capture.a.id)).generation, decidedAt)

  const [stock] = await crops(fixture, batchId, capture.a.id, 1)
  await confirmImages(fixture, batchId, capture.a.id, null, [stock])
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
  // The Part has an image, so none is planned for it.
  assert.deepEqual((await plan(fixture, preview)).partImages, [])
  const run = await approveAndRun(fixture, preview)
  assert.equal(run.preparation_id, preview.id)
})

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
  // It isn't also planned as an ordinary Part attachment.
  assert.deepEqual((stored as { partAttachments?: unknown[] }).partAttachments, [])
  const run = await approveAndRun(fixture, preview)
  assert.equal(run.state, 'settled_complete', JSON.stringify(run.state))
  const records = await fixture.fake.records()
  const uploads = records.filter(
    (record) => record.method === 'POST' && record.path === '/api/attachment/',
  )
  assert.equal(uploads.length, 1)
  assert.match(uploads[0].body.toString('utf8'), /Datasheet/)
  assert.equal(
    records.some((record) => record.method === 'PATCH'),
    false,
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
  const confirm = async (lotId: string, template: string, value: string) => {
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
      },
    })
    assert.equal(result.status, 200, JSON.stringify(result.value))
  }
  await confirm(a, '201', '10k')
  await confirm(a, '202', '1%')
  await confirm(b, '201', '4k7')
  assert.deepEqual(await blockedCodes(fixture, batchId, [a, b]), ['parameter_choice_required'])
  await confirm(b, '201', '10k')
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
  const run = await approveAndRun(fixture, preview)
  assert.equal(run.state, 'settled_complete', JSON.stringify(run.state))
  const writes = (await fixture.fake.records())
    .filter((record) => record.method !== 'GET' && record.path.includes('/parameter/'))
    .map((record) => `${record.method} ${record.path}`)
  assert.deepEqual(writes.sort(), ['PATCH /api/parameter/3002/', 'POST /api/parameter/'])
})

test('a lot whose confirmed crop failed to derive is blocked', async (t) => {
  const fixture = await stageFixture(t)
  const { batchId, lots } = await draftLots(fixture)
  await settle(fixture)
  const [a] = lots
  const failed = await seedCrop(fixture, batchId, await seedOriginal(fixture, batchId), 'malformed')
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
  assert.equal(stored.version, 'bench-effects-plan/3')
  assert.deepEqual(stored.partImages, [])
  assert.deepEqual(stored.gapsFills, [])
  assert.deepEqual(
    stored.attachments.map((item) => item.versionId),
    [attached.version],
  )
})
