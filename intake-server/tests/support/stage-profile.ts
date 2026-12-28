import { randomUUID } from 'node:crypto'
import type { Fixture } from './lot-pipeline.ts'
import { decodeSessionInput } from '#/processing/session-input.ts'

export const STAGE_ONLY_PROFILES = ['shared-vm-agent/4', 'native-agent/3'] as const

export const EXAMINE_GUIDE = [
  'transcription',
  'packaging-and-nos',
  'quantities',
  'inspect-region',
  'logos',
  'logo-look-alikes',
  'same-part',
]

export async function attemptInput(fixture: Fixture, attemptId: string) {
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
    inputId: row.id,
    manifest: decodeSessionInput(row.manifest_bytes, row.manifest_digest),
  }
}

export async function packText(fixture: Fixture, profileId: string, stage: string) {
  const rows = await fixture.db.pool.query<{ text: string }>(
    `SELECT convert_from(instruction_bytes,'UTF8') AS text FROM processing_stage_instructions
     WHERE profile_id=$1 AND stage=$2`,
    [profileId, stage],
  )
  return rows.rows[0].text
}

export async function guideRows(fixture: Fixture, profileId: string, stage: string) {
  const rows = await fixture.db.pool.query<{ section: string; text: string; bytes: number }>(
    `SELECT section,convert_from(text_bytes,'UTF8') AS text,octet_length(text_bytes) AS bytes
     FROM processing_stage_guide WHERE profile_id=$1 AND stage=$2 ORDER BY position`,
    [profileId, stage],
  )
  return rows.rows
}

/** Records catalogue observations on the batch, as the observation command would. */
export async function observe(
  fixture: Fixture,
  batchId: string,
  rows: { model: string; pk: string; label: string; mapping: object | null }[],
) {
  const identity = await fixture.db.pool.query<{ target_id: string; target_context_id: string }>(
    'SELECT target_id,target_context_id FROM capture_batch WHERE id=$1',
    [batchId],
  )
  const { target_id: targetId, target_context_id: contextId } = identity.rows[0]
  const ids: string[] = []
  for (const row of rows) {
    const id = randomUUID()
    ids.push(id)
    await fixture.db.pool.query(
      `INSERT INTO capture_observation(id,batch_id,target_id,target_context_id,model,pk,label,mapping)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,
      [id, batchId, targetId, contextId, row.model, row.pk, row.label, row.mapping],
    )
  }
  return { ids, contextId }
}

export const CATALOGUE = [
  { model: 'category', pk: '12', label: 'Diodes', mapping: { kind: 'category' } },
  {
    model: 'parameter_template',
    pk: '31',
    label: 'Forward Voltage',
    mapping: { kind: 'parameter_template', model_type: 'part.part', enabled: true },
  },
  {
    model: 'category_parameter',
    pk: '44',
    label: 'Diodes: Forward Voltage',
    mapping: { kind: 'category_parameter', category_id: '12', template_id: '31' },
  },
  {
    model: 'company',
    pk: '7',
    label: 'Diodes Incorporated',
    mapping: { kind: 'company', manufacturer: true, supplier: false },
  },
  // A Part observation is not vocabulary.
  { model: 'part', pk: '900', label: '1N4148W-7-F', mapping: null },
]
