import { randomUUID } from 'node:crypto'
import type {
  AgentSettingsDto,
  AgentSettingsUpdateDto,
  SessionInputDto,
} from '@invimport/contracts'
import { processingFixture } from './processing.ts'
import { transaction } from '#/db/database.ts'
import { reserveProcessingMedia } from '#/processing/media.service.ts'
import { createSessionAttempt } from '#/processing/sessions/session-attempts.service.ts'
import { decodeSessionInput } from '#/processing/session-input.ts'

export type Fixture = Awaited<ReturnType<typeof processingFixture>>

/** Claude on with subscription sign-in as the default, Codex on with an API key. */
export function bothProviders(expected_revision: string): AgentSettingsUpdateDto {
  return {
    page_save: 1,
    expected_revision,
    save_id: randomUUID(),
    providers: {
      claude: { enabled: true, authentication: 'subscription', default_model: 'sonnet' },
      codex: { enabled: true, authentication: 'api_key', default_model: 'gpt-6.1-sol' },
    },
    default_provider: 'claude',
    stage_selections: { research: { provider: 'codex', model: 'gpt-6-luna' } },
    stage_instructions: {},
    session_concurrency: 2,
    lots_per_session: { research: 5, images: 8 },
    new_batch_instructions: 'Count reels by their labels.',
    part_description_style: 'Type, key values, package, then variant',
    auto_tags_default: true,
    low_confidence: 'provisional',
    important_fields: ['quantity'],
    web: { public_pages: false, prefer_datasheets: true },
  }
}

/** Queues one session attempt for a lot at a stage, the way Processing does. */
export async function queueLotAttempt(
  fixture: Fixture,
  capture: Awaited<ReturnType<Fixture['seedCapture']>>,
  lotId: string,
  stage: 'research' | 'images',
  settings?: AgentSettingsDto,
  profileId:
    | 'native-agent/2'
    | 'synthetic-session/1'
    | 'shared-vm-agent/1'
    | 'shared-vm-agent/4' = 'native-agent/2',
) {
  // The VM stage profile seals `/7`, and only under a configuration that runs it.
  const stageProfile = profileId === 'shared-vm-agent/4'
  const config = stageProfile ? { ...fixture.config, profileId } : fixture.config
  return transaction(fixture.api.pool, async (client) => {
    const media = await reserveProcessingMedia(client, fixture.config, capture.batch, [lotId])
    const jobId = randomUUID()
    const attempt = await createSessionAttempt(
      client,
      config,
      profileId,
      capture.batch,
      { id: jobId, subject_id: lotId, stage },
      '1',
      media.get(lotId)!,
      null,
      { settings, ...(stageProfile ? { inputVersion: 'bench-intake-input/7' as const } : {}) },
    )
    await client.query(
      `INSERT INTO processing_job(id,batch_id,subject_id,stage,current_attempt_id,state)
       VALUES($1,$2,$3,$4,$5,'queued')`,
      [jobId, capture.batch.id, lotId, stage, attempt.attemptId],
    )
    return attempt
  })
}

export async function sealedInput(fixture: Fixture, inputId: string): Promise<SessionInputDto> {
  const row = await fixture.db.pool.query<{ manifest_bytes: Buffer; manifest_digest: Buffer }>(
    'SELECT manifest_bytes,manifest_digest FROM processing_input WHERE id=$1',
    [inputId],
  )
  return decodeSessionInput(row.rows[0].manifest_bytes, row.rows[0].manifest_digest)
}
