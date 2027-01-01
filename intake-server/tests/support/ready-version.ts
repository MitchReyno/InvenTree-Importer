import { createHash, randomUUID } from 'node:crypto'
import { transaction } from '#/db/database.ts'
import type { MediaPlanEvidence } from '#/execution/media-plan.ts'
import type { manualFixture } from './manual.ts'

/** A ready original version of the batch, seeded by the migration owner as the decoder leaves it. */
export async function seedReadyVersion(
  fixture: Awaited<ReturnType<typeof manualFixture>>,
  batchId: string,
  mediaType: MediaPlanEvidence['mediaType'],
  bytes: Buffer,
  label = 'Stage effect evidence',
): Promise<MediaPlanEvidence> {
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
      [ids.evidence, batchId, label, fixture.identity.actor],
    )
    await client.query(
      `INSERT INTO media_version(id,batch_id,evidence_id,kind,blob_digest,media_type,actor_id)
       VALUES($1,$2,$3,'original',$4,$5,$6)`,
      [ids.version, batchId, ids.evidence, digest, mediaType, fixture.identity.actor],
    )
    await client.query(
      "INSERT INTO media_decode_command(id,batch_id,version_id,build) VALUES($1,$2,$3,'stage-effects-fixture/1')",
      [ids.decode, batchId, ids.version],
    )
    await client.query(
      "INSERT INTO media_decode_result(command_id,state,decoder_build) VALUES($1,'ready','stage-effects-fixture/1')",
      [ids.decode],
    )
  })
  return {
    versionId: ids.version,
    evidenceId: ids.evidence,
    blobDigest: digest.toString('hex'),
    byteSize: String(bytes.length),
    mediaType,
    kind: 'original',
    originalVersionId: ids.version,
    originalDigest: digest.toString('hex'),
    recipeDigest: null,
  }
}
