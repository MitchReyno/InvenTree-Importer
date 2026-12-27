import type { TestHooks } from '@invimport/test-kit'
import { useSystemClock } from '#test/support/clocks.ts'
import { randomUUID } from 'node:crypto'
import { assert, expect, test, describe } from 'vitest'
import type {
  BatchRecordsDto,
  CaptureSnapshotDto,
  ManualIssueDto,
  ManualPreviewDto,
  PreparationIssuePageDto,
  PreparationTreeDto,
} from '@invimport/contracts'
import { matchSearch } from '#/processing/match/search.service.ts'
import { settlePendingSearches } from '#/processing/match/settle.service.ts'
import { transaction } from '#/db/database.ts'
import { idempotent } from '#/db/authority.ts'
import {
  blockedPreparation,
  readPreparationIssues,
} from '#/review/preparation/preparation-issues.service.ts'
import { commandScope } from '#/review/selection.service.ts'
import type { MatchReader } from '#/inventory/match-reads.ts'
import {
  blockedCodes,
  decided,
  draftLots,
  lotPhoto,
  MAKER,
  matchOf,
  mediaCommand,
  plan,
  prepare,
  prepared,
  processing,
  res0144,
  selectDatasheet,
  selectImages,
  settle,
  snapshot,
  stageFixture,
  type StageFixture,
} from '#test/support/stage-preparation.ts'
import { applyInProcess } from '#test/support/in-process-apply.ts'
import { markFetched } from '#test/support/fetched-media.ts'
import { researchDatasheet } from '#test/support/research-datasheet.ts'
import {
  confirmImages,
  crops,
  seedCrop,
  seedDecodedCrop,
  seedOriginal,
  seedPages,
} from '#test/support/stage-images.ts'

useSystemClock()

describe('stage-preparation', () => {
  type Fixture = StageFixture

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

  test('a datasheet Research found but none selected blocks the fill until the operator selects the file', async (t) => {
    const fixture = await stageFixture(t, res0144('/media/part_images/r.png'))
    const { batchId, lots } = await decided(fixture, 'fill_gaps_1')
    const [a] = lots
    await confirmImages(fixture, batchId, a, null, await crops(fixture, batchId, a, 1))
    await researchDatasheet(fixture, batchId, a, { url: 'https://example.com/res.pdf' })
    // The seeded research has no job, so Records shows the fill without its address.
    const datasheetFill = async () => {
      const { value } = await fixture.http(`/batches/${batchId}/records`)
      const part = (value as BatchRecordsDto).records.find(
        ({ type, lot_ids: on }) => type === 'part' && on.includes(a),
      )!
      return part.fills?.find(({ kind }) => kind === 'datasheet')?.state
    }
    assert.deepEqual(await blockedCodes(fixture, batchId, [a]), ['datasheet_file_required'])
    assert.strictEqual(await datasheetFill(), 'needs_confirmation')
    const pdf = await seedOriginal(fixture, batchId, 'application/pdf')
    await selectDatasheet(fixture, batchId, a, pdf)
    const preview = await prepared(fixture, batchId, [a])
    assert.deepEqual(
      (await plan(fixture, preview)).gapsFills.map((fill) => fill.version?.versionId),
      [pdf.version],
    )

    // Declined, the Part goes without, and what was prepared with the file no longer holds.
    await selectDatasheet(fixture, batchId, a, 'declined')
    assert.deepInclude(await approve(fixture, preview), { status: 409 })
    const without = await prepared(fixture, batchId, [a])
    assert.isEmpty((await plan(fixture, without)).gapsFills)
    assert.isUndefined(await datasheetFill())
    await selectDatasheet(fixture, batchId, a, 'unset')
    const refused = await approve(fixture, without)
    assert.deepEqual([refused.status, refused.value.code], [409, 'datasheet_file_required'])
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

  /** A `/5` lot on a new Part with a manufacturer, ready but for its datasheet. */
  async function newPartLot(t: TestHooks) {
    const stage = await stageFixture(t, {}, 'fifth')
    const yageo = { pk: Number(MAKER), name: 'Yageo', is_manufacturer: true, is_supplier: false }
    await stage.fake.seedCatalogue({ companies: [yageo] })
    const { batchId, lots } = await draftLots(stage)
    await settle(stage)
    const [a] = lots
    await confirmImages(stage, batchId, a, null, await crops(stage, batchId, a, 1))
    await researchDatasheet(stage, batchId, a, { url: 'https://example.com/book.pdf' })
    return { stage, batchId, a, b: lots[1] }
  }

  test('a /5 new Part sends pages without a book over 10 MiB, and never such a book itself', async (t) => {
    const { stage, batchId, a } = await newPartLot(t)
    await selectDatasheet(stage, batchId, a, 'declined')
    const none = await plan(stage, await prepared(stage, batchId, [a]))
    assert.isEmpty([...none.partAttachments, ...none.manufacturerDatasheets!])

    const book = await seedOriginal(
      stage,
      batchId,
      'application/pdf',
      [],
      Buffer.alloc(12 * 1024 * 1024, 7),
    )
    await selectDatasheet(stage, batchId, a, book)
    assert.deepEqual(await blockedCodes(stage, batchId, [a]), ['attachment_exceeds_server_limit'])

    const pages = await seedPages(stage, batchId, book)
    await selectDatasheet(stage, batchId, a, pages)
    const preview = await prepared(stage, batchId, [a])
    const { nodes } = (await stage.http(`/preparations/${preview.id}/tree`)).value as {
      nodes: { kind: string; detail: string | null }[]
    }
    const left = nodes.filter(({ kind, detail }) => kind === 'attachment' && detail !== null)
    assert.lengthOf(left, 2)
    assert.include(left[0]!.detail, 'stays only in this app')
    const run = await approveAndApply(stage, preview)
    assert.strictEqual(run.state, 'settled_complete', JSON.stringify(run))
    const { rows } = await stage.db.pool.query(
      "SELECT model_type, comment FROM fake_part_attachment WHERE model_type <> 'stockitem' ORDER BY model_type",
    )
    assert.deepEqual(
      rows.map((row) => [row.model_type, row.comment]),
      [
        ['manufacturerpart', 'Datasheet'],
        ['part', 'Datasheet'],
      ],
    )
  })

  test('a /5 new Part gets its datasheet and the book it was cut from, as its manufacturer part does', async (t) => {
    const { stage, batchId, a } = await newPartLot(t)
    assert.deepEqual(await blockedCodes(stage, batchId, [a]), ['datasheet_file_required'])

    const book = await seedOriginal(stage, batchId, 'application/pdf')
    const pages = await seedPages(stage, batchId, book)
    await selectDatasheet(stage, batchId, a, pages)
    const preview = await prepared(stage, batchId, [a])
    const { manufacturerDatasheets, partAttachments } = await plan(stage, preview)
    const comments = [
      ['Datasheet', pages.version],
      ['Datasheet (full document)', book.version],
    ]
    assert.deepEqual(
      partAttachments.map(({ comment, version }) => [comment, version.versionId]),
      comments,
    )
    assert.deepEqual(
      manufacturerDatasheets!.map(({ version }) => version.versionId),
      [pages.version, book.version],
    )
    const tree = await stage.http(`/preparations/${preview.id}/tree`)
    assert.isTrue(tree.value.complete)
    const { nodes } = tree.value as PreparationTreeDto
    const labels = nodes!.map(({ label }) => label).filter((label) => /^Datasheet\b/.test(label))
    // Both files of the Part, then the same two on its manufacturer part.
    assert.lengthOf(labels, 4)
    assert.deepEqual(labels.slice(2), labels.slice(0, 2))
    assert.match(labels[0]!, /^Datasheet · Photo \d+ · pages 3–4$/)
    assert.match(labels[1]!, /^Datasheet \(full document\) · Photo \d+$/)
    const run = await approveAndApply(stage, preview)
    assert.strictEqual(run.state, 'settled_complete', JSON.stringify(run))
    const { rows } = await stage.db.pool.query(
      "SELECT model_type, comment FROM fake_part_attachment WHERE model_type <> 'stockitem' ORDER BY model_type, comment",
    )
    assert.deepEqual(
      rows.map((row) => [row.model_type, row.comment]),
      [
        ['manufacturerpart', 'Datasheet'],
        ['manufacturerpart', 'Datasheet (full document)'],
        ['part', 'Datasheet'],
        ['part', 'Datasheet (full document)'],
      ],
    )
  })

  test('what a Part is told of its datasheet is what preparing then does, whatever was found and its size', async (t) => {
    const { stage, batchId, a, b } = await newPartLot(t)
    const url = 'https://example.com/book.pdf'
    const sizes = { small: 2048, large: 12 * 1024 * 1024 }
    const pdf = (size: keyof typeof sizes, fill: number) =>
      seedOriginal(stage, batchId, 'application/pdf', [], Buffer.alloc(sizes[size], fill))
    const files = { small: await pdf('small', 1), large: await pdf('large', 2) }
    const asked = async () => {
      const result = (await prepare(stage, batchId, [a])) as { issues?: ManualIssueDto[] }
      return result.issues?.map(({ code, message }) => [code, message] as const) ?? []
    }
    const fetched = async (size: keyof typeof sizes) => {
      const copy = await pdf(size, 3)
      await markFetched(stage.db.pool, copy.evidence, url)
      return copy
    }
    // The addresses come last: a fetched copy stays its address's from then on.
    const given = [
      ['file', 'small'],
      ['file', 'large'],
      ['both', 'small'],
      ['both', 'large'],
      ['neither', undefined],
      ['address', undefined],
      ['address', 'small'],
      ['address', 'large'],
    ] as const
    for (const [found, size] of given) {
      const name = `${found} ${size ?? 'not fetched'}`
      const file = size && (found === 'address' ? await fetched(size) : files[size])
      await selectDatasheet(stage, batchId, a, 'unset')
      await researchDatasheet(stage, batchId, a, {
        ...(found === 'address' || found === 'both' ? { url } : {}),
        ...(found !== 'address' && file ? { version: file } : {}),
      })

      const [[code, advice] = [], ...others] = await asked()
      assert.deepEqual([code, others], ['datasheet_file_required', []], name)
      assert.strictEqual(advice!.includes('Fetch PDF'), found === 'address' && !file, name)
      assert.include(advice, 'as the attachment under “Edit shared Part” in Lots.', name)
      const takesWhole = advice!.includes('hoose it, or pages')
      assert.strictEqual(takesWhole, size === 'small', name)
      if (file) {
        await selectDatasheet(stage, batchId, a, file)
        const refused = (await asked()).map(([refusal]) => refusal)
        assert.deepEqual(refused, takesWhole ? [] : ['attachment_exceeds_server_limit'], name)
        // The way round it that the advice gives.
        await selectDatasheet(stage, batchId, a, await seedPages(stage, batchId, file))
        assert.deepEqual(await asked(), [], name)
      }
      await selectDatasheet(stage, batchId, a, 'declined')
      assert.deepEqual(await asked(), [], name)
    }

    // A file the Part's other lot found is named before this lot's address, and neither after it.
    await selectDatasheet(stage, batchId, a, 'unset')
    const inFiles = { version: files.small }
    for (const [other, says] of [
      [inFiles, /in this batch’s files\. Choose it/],
      [{}, /was fetched, but it is over 10 MiB/],
    ] as const) {
      await researchDatasheet(stage, batchId, b, other)
      assert.match((await asked())[0]![1], says)
    }
  })

  function approve(stage: Fixture, preview: ManualPreviewDto) {
    return stage.http(
      `/preparations/${preview.id}/approvals`,
      {
        preparation_id: preview.id,
        expected_plan_sha256: preview.plan_sha256,
        expected_review_fingerprint: preview.review_fingerprint,
        selected_lot_ids: preview.selected_lot_ids,
        expected_target_revision: preview.target_revision,
      },
      randomUUID(),
    )
  }

  async function approveAndApply(stage: Fixture, preview: ManualPreviewDto) {
    const { status, value } = await approve(stage, preview)
    assert.strictEqual(status, 200, JSON.stringify(value))
    return applyInProcess(stage, value.run_id as string)
  }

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
