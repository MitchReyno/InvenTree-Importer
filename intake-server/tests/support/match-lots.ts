import { testCleanup, type TestHooks } from '@invimport/test-kit'
import { captureLogs, type CapturedLogs } from './logs.ts'
import { claimLotGroups, lotClaimRuns } from '#/processing/lot-claim.service.ts'
import { UNPACED } from './claim-pacing.ts'
import { randomUUID } from 'node:crypto'
import { assert, type TestContext } from 'vitest'
import type {
  BatchMatchDto,
  CaptureSnapshotDto,
  MatchQuestionDto,
  StageProfileId,
} from '@invimport/contracts'
import { inventoryTransport } from '#/inventory/transport.ts'
import { matchReader } from '#/inventory/match-reads.ts'
import { decodeSessionInput } from '#/processing/session-input.ts'
import type { Pool } from 'pg'
import { inventoryFake, type MatchFakeRecords } from '#test/fixtures/inventory-fake.ts'
import { processingFixture } from './processing.ts'
import type { Fixture } from './lot-pipeline.ts'

export const MPN = 'RC0603FR-0710KL'

export const YAGEO = '61'

/** An InvenTree with RES-0144 under the Yageo MPN: an image, no datasheet, one key parameter empty. */
export const RES_0144: MatchFakeRecords = {
  categories: [
    { pk: 80, name: 'Passives' },
    { pk: 81, name: 'Resistors', parent: 80 },
  ],
  parts: [
    {
      pk: 144,
      name: '10k resistor 0603',
      ipn: 'RES-0144',
      category: 81,
      image: '/media/part_images/r.png',
    },
  ],
  manufacturerParts: [
    { pk: 501, part: 144, mpn: MPN, manufacturer: 61, manufacturer_name: 'Yageo Corporation' },
  ],
  parameters: [{ pk: 3001, model_type: 'part', model_id: 144, template: 201, data: '10k' }],
  categoryParameters: [
    { pk: 311, category: 81, template: 201 },
    { pk: 312, category: 80, template: 202 },
  ],
}

export async function matchFixture(
  t: TestHooks,
  records: MatchFakeRecords = {},
  profileId: StageProfileId = 'synthetic-session/1',
) {
  const fixture = await processingFixture({ profileId })
  fixture.config.syntheticRoute = 'local'
  testCleanup(t).after(() => fixture.dispose())
  const fake = await inventoryFake(fixture.db.pool)
  testCleanup(t).after(() => fake.close())
  await fake.seedMatch(records)
  const binding = { targetId: fixture.config.targetId, contextId: fixture.config.targetContextId }
  const transport = inventoryTransport({
    kind: 'protected-read-only',
    origin: fake.origin,
    ...binding,
    protectedOrigins: [fake.origin],
    credential: 'fake-only',
  })
  const reader = matchReader({
    matchList: (operation, timeoutMs) => transport.matchList(binding, operation, timeoutMs),
    read: (operation) => transport.read(binding, operation),
    targetContextId: fixture.config.targetContextId,
  })
  return { fixture, fake, reader }
}

/** Retains catalogue observations a Part spec can cite, as the pickers would. */
export async function observe(fixture: Fixture, batchId: string) {
  const category = randomUUID()
  const company = randomUUID()
  const context = fixture.config.targetContextId
  for (const [id, model, pk, label, mapping] of [
    [category, 'category', '81', 'Resistors', { kind: 'category' }],
    [company, 'company', YAGEO, 'Yageo', { kind: 'company', manufacturer: true, supplier: false }],
  ] as const) {
    await fixture.db.pool.query(
      `INSERT INTO capture_observation(id,batch_id,target_id,target_context_id,model,pk,label,observed_at,mapping)
       VALUES ($1,$2,$3,$4,$5,$6,$7,now(),$8)`,
      [id, batchId, fixture.config.targetId, context, model, pk, label, mapping],
    )
  }
  return {
    category: {
      observation_id: category,
      target_context_id: context,
      model: 'category' as const,
      pk: '81',
    },
    company: {
      observation_id: company,
      target_context_id: context,
      model: 'company' as const,
      pk: YAGEO,
    },
  }
}

/** Two operator lots sharing a draft Part whose spec the operator confirms with `mpn`. */
export async function operatorLots(fixture: Fixture, mpn: string | null) {
  const capture = await fixture.seedCapture()
  const refs = await observe(fixture, capture.batch.id)
  await capture.edit({ kind: 'add_part', label: 'Resistor' })
  const part = capture.batch.parts[0]
  for (const lot of [capture.packetA, capture.packetB]) {
    await capture.edit({ kind: 'lot', id: lot.id, part_subject_id: part.id })
  }
  await capture.edit({
    kind: 'part',
    id: part.id,
    choice: {
      mode: 'create',
      spec: {
        name: mpn ?? 'Mystery resistor',
        category: refs.category,
        parameters: [],
        manufacturer: mpn ? { company: refs.company, mpn } : null,
        supplier: null,
        tags: [],
      },
    },
  })
  return { capture, part, a: capture.packetA, b: capture.packetB }
}

export async function readMatch(fixture: Fixture, batchId: string) {
  const read = await fixture.http(`/batches/${batchId}/match`)
  assert.strictEqual(read.status, 200, JSON.stringify(read.value))
  return read.value as BatchMatchDto
}

export async function stageJobs(fixture: Fixture, lotId: string) {
  // Lots queued since wait unclaimed until the session worker's claim groups them.
  await claimLotGroups(fixture.writer.pool, fixture.config, lotClaimRuns(), UNPACED)
  const rows = await fixture.db.pool.query<{
    stage: string
    attempt_id: string
    attempt_state: string
    manifest_bytes: Buffer
    manifest_digest: Buffer
  }>(
    `SELECT j.stage,a.id AS attempt_id,a.state AS attempt_state,i.manifest_bytes,i.manifest_digest
     FROM processing_job j JOIN processing_attempt a ON a.id=j.current_attempt_id
     JOIN processing_attempt_lot ml ON ml.attempt_id=a.id AND ml.job_id=j.id
     JOIN processing_input i ON i.id=ml.input_id
     WHERE j.subject_id=$1 AND j.stage IN ('research','images') ORDER BY j.stage`,
    [lotId],
  )
  return rows.rows.map((row) => {
    const input = decodeSessionInput(row.manifest_bytes, row.manifest_digest)
    return {
      stage: row.stage,
      attemptId: row.attempt_id,
      state: row.attempt_state,
      match: 'match' in input ? input.match : undefined,
    }
  })
}

export function answer(question: MatchQuestionDto, optionId: string) {
  return {
    expected_question_revision: question.revision,
    steps: [{ step_id: 'decision', value: { kind: 'choice', option_id: optionId } }],
  }
}

export function openQuestion(match: BatchMatchDto, lotId: string) {
  return match.questions.find((question) => question.lot_id === lotId && question.state === 'open')
}

/** Binds a Part subject of the batch to the existing InvenTree Part `pk`, as the picker would. */
export async function existingPart(fixture: Fixture, batchId: string, pk: string) {
  const edit = async (change: unknown) => {
    const current = (await fixture.http(`/batches/${batchId}`)).value as CaptureSnapshotDto
    const response = await fixture.http(`/batches/${batchId}/edits`, {
      expected_revision: current.revision,
      change,
    })
    assert.strictEqual(response.status, 200, JSON.stringify(response.value))
    return response.value as CaptureSnapshotDto
  }
  const label = `Existing ${pk}`
  const added = await edit({ kind: 'add_part', label })
  const part = added.parts.find((item) => item.label === label)!
  const observation = randomUUID()
  await fixture.db.pool.query(
    `INSERT INTO capture_observation(id,batch_id,target_id,target_context_id,model,pk,label)
     VALUES($1,$2,$3,$4,'part',$5,$6)`,
    [observation, batchId, fixture.config.targetId, fixture.config.targetContextId, pk, label],
  )
  await edit({
    kind: 'part',
    id: part.id,
    choice: {
      mode: 'set',
      value: {
        observation_id: observation,
        target_context_id: fixture.config.targetContextId,
        model: 'part',
        pk,
      },
    },
  })
  return { part, edit }
}

/** The pool, with every query and connection refused while `failing()` holds for its SQL. */
export function faultyPool(pool: Pool, failing: (sql: string) => boolean): Pool {
  return new Proxy(pool, {
    get(target, property, receiver) {
      if (property === 'query') {
        return (text: unknown, ...rest: unknown[]) => {
          const sql = typeof text === 'string' ? text : ((text as { text?: string }).text ?? '')
          if (failing(sql)) {
            return Promise.reject(new Error('database unreachable'))
          }
          return (target.query as (...args: unknown[]) => unknown)(text, ...rest)
        }
      }
      if (property === 'connect') {
        return (...args: unknown[]) =>
          failing('connect')
            ? Promise.reject(new Error('database unreachable'))
            : (target.connect as (...args: unknown[]) => unknown)(...args)
      }
      const value = Reflect.get(target, property, receiver) as unknown
      return typeof value === 'function' ? (value as Function).bind(target) : value
    },
  })
}

export const events = (log: CapturedLogs) => log.records.map((record) => record.event)

/** The sweep's own records; the API requests of the same test write theirs too. */
export const sweepLog = (t: TestContext) =>
  captureLogs(t, { keep: (record) => String(record.event).startsWith('match_') })

export async function dueNow(fixture: Fixture) {
  await fixture.db.pool.query(
    'UPDATE processing_match_search SET retry_after=NULL WHERE settlement IS NULL',
  )
}
