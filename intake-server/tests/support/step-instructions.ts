import { assert } from 'vitest'
import type {
  AgentSettingsUpdateDto,
  BriefEntryDto,
  ProcessingInputV7Dto,
  SessionInputDto,
} from '@invimport/contracts'
import { processingFixture } from './processing.ts'
import { singleProvider } from './agent-settings.ts'
import { readAgentSettings, saveAgentSettings } from '#/agents/settings.service.ts'
import { decodeSessionInput } from '#/processing/session-input.ts'

export type Fixture = Awaited<ReturnType<typeof processingFixture>>

export const RESEARCH_A = 'Open the manufacturer’s own datasheet before any distributor page.'

export const RESEARCH_B = 'Record the datasheet revision and its date.'

export const IMAGES = 'Keep the anti-static bag in the stock photo.'

export const SELECTION = {
  provider: 'claude',
  authentication: 'api_key',
  model: 'claude-sonnet-5-5',
} as const

export function withInstructions(
  expected_revision: string,
  stage_instructions: AgentSettingsUpdateDto['stage_instructions'],
  session_concurrency = 3,
) {
  return {
    ...singleProvider({ expected_revision, selection: SELECTION, session_concurrency }),
    stage_instructions,
  }
}

export async function currentRevision(fixture: Fixture) {
  return (await readAgentSettings(fixture.api.pool, fixture.config)).revision
}

export async function saveInstructions(
  fixture: Fixture,
  stageInstructions: AgentSettingsUpdateDto['stage_instructions'],
  sessionConcurrency = 3,
) {
  return saveAgentSettings(
    fixture.api.pool,
    fixture.config,
    withInstructions(await currentRevision(fixture), stageInstructions, sessionConcurrency),
  )
}

export async function inputOf(fixture: Fixture, attemptId: string) {
  const rows = await fixture.db.pool.query<{
    id: string
    manifest_bytes: Buffer
    manifest_digest: Buffer
  }>(
    `SELECT i.id,i.manifest_bytes,i.manifest_digest FROM processing_attempt a
     JOIN processing_input i ON i.id=a.input_id WHERE a.id=$1`,
    [attemptId],
  )
  const row = rows.rows[0]
  return {
    id: row.id,
    digest: row.manifest_digest.toString('hex'),
    manifest: decodeSessionInput(row.manifest_bytes, row.manifest_digest),
  }
}

export function guidanceOf(entries: readonly BriefEntryDto[]) {
  return entries.filter((entry) => entry.kind === 'step_guidance')
}

export function briefEntries(manifest: SessionInputDto) {
  assert.strictEqual(manifest.schema_version, 'bench-intake-input/7')
  return (manifest as ProcessingInputV7Dto).brief.pages.flatMap((page) => page.entries ?? [])
}

export const THREE_LOTS = '16 MHz crystal; LED 0603 red ×500; 1N4148 diode reel'

/** Each lot job of a stage with the attempt holding it and the input it sealed there. */
export async function stageLots(fixture: Fixture, batchId: string, stage: 'research' | 'images') {
  const rows = await fixture.db.pool.query<{
    job_id: string
    lot_id: string
    attempt_id: string | null
    manifest_bytes: Buffer | null
    manifest_digest: Buffer | null
  }>(
    `SELECT j.id AS job_id, j.subject_id AS lot_id, j.current_attempt_id AS attempt_id,
       i.manifest_bytes, i.manifest_digest
     FROM processing_job j
     LEFT JOIN processing_attempt_lot m ON m.attempt_id=j.current_attempt_id AND m.job_id=j.id
     LEFT JOIN processing_input i ON i.id=m.input_id
     WHERE j.batch_id=$1 AND j.stage=$2 ORDER BY j.id`,
    [batchId, stage],
  )
  return rows.rows.map((row) => {
    const manifest =
      row.manifest_bytes && row.manifest_digest
        ? decodeSessionInput(row.manifest_bytes, row.manifest_digest)
        : undefined
    return { jobId: row.job_id, lotId: row.lot_id, attemptId: row.attempt_id, manifest }
  })
}

export async function researchLots(fixture: Fixture, batchId: string) {
  return stageLots(fixture, batchId, 'research')
}
