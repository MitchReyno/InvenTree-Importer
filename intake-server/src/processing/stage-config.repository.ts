import type { PoolClient } from 'pg'
import type { StageProfileId } from '@invimport/contracts'
import type { GuideRow } from './model.ts'

export function selectStageInstructions(
  client: PoolClient,
  manifestProfileId: StageProfileId,
  manifestStage: 'research' | 'images' | 'inventory' | 'examine',
) {
  return client.query<{ instruction_bytes: Buffer; instruction_digest: Buffer }>(
    `SELECT instruction_bytes,instruction_digest FROM public.processing_stage_instructions
     WHERE profile_id=$1 AND stage=$2`,
    [manifestProfileId, manifestStage],
  )
}

export function selectStageGuide(
  client: PoolClient,
  manifestProfileId: StageProfileId,
  manifestStage: 'research' | 'images' | 'inventory' | 'examine',
) {
  return client.query<GuideRow>(
    `SELECT section,title,text_bytes,text_digest FROM public.processing_stage_guide
     WHERE profile_id=$1 AND stage=$2 ORDER BY position`,
    [manifestProfileId, manifestStage],
  )
}
