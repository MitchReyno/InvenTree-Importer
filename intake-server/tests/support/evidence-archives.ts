import { testId } from '@invimport/contracts/testing'
import type { MediaSnapshotDto } from '@invimport/contracts'
import { transaction } from '#/db/database.ts'
import { sha256 } from '#/digest.ts'
import {
  encodeEvidenceArchive,
  evidenceArchive,
} from '#/execution/record-files/evidence-archive.ts'
import type { FourthEffects } from './fourth-effects.ts'

type Evidence = MediaSnapshotDto['evidence'][number]
type MediaType = Evidence['versions'][number]['media_type']

/** The batch's `index`th photo or document: its original, of `bytes` or only of a size. */
export function evidenceFile(
  index: number,
  label: string,
  content: Buffer | number,
  mediaType: MediaType = 'image/jpeg',
): Evidence {
  const id = testId('e', index)
  const sized = typeof content === 'number'
  return {
    id,
    label,
    group_id: null,
    linked_subject_ids: [],
    versions: [
      {
        id: testId('f', index),
        evidence_id: id,
        kind: 'original',
        digest: sha256(sized ? `file ${index}` : content).toString('hex'),
        byte_size: String(sized ? content : content.length),
        media_type: mediaType,
        state: 'ready',
        decoder_build: null,
        recipe: null,
        pages: [],
      },
    ],
  }
}

/** Stores these files, by name, as a batch's evidence is stored, and lists them for its archive. */
export async function storedArchive({ fixture }: FourthEffects, files: Record<string, Buffer>) {
  const evidence = Object.entries(files).map(([label, bytes], index) =>
    evidenceFile(index + 1, label, bytes),
  )
  await transaction(fixture.db.pool, async (client) => {
    for (const bytes of Object.values(files)) {
      await fixture.store!.publish(client, bytes)
    }
  })
  return encodeEvidenceArchive(evidenceArchive(evidence)!)
}
