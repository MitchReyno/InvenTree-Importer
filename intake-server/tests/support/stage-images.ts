import { createHash, randomUUID } from 'node:crypto'
import type { Pool } from 'pg'
import type { MediaLitViewRecipeDto, PdfExtractRecipeDto } from '@invimport/contracts'
import { transaction } from '#/db/database.ts'
import type { BlobStore } from '#/media/blobs/blob-store.service.ts'
import { sha256 } from '#/digest.ts'
import { canonicalMedia } from '#/media/encoding.service.ts'

/**
 * Confirmed images seeded as the decoder and `select_images` leave them, for preparation tests:
 * ready originals, their crops and a lot's current selection.
 */

/** What seeding needs of a media-enabled manual fixture. */
interface Fixture {
  db: { pool: Pool }
  store?: BlobStore
  identity: { actor: string }
}

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAD0lEQVQImWP4ICLHdUIDAAhZAh0cg3OhAAAAAElFTkSuQmCC',
  'base64',
)

let unique = 0

/** A ready original of the batch, as the decoder leaves it, optionally linked to lots. */
export async function seedOriginal(
  fixture: Fixture,
  batchId: string,
  mediaType: 'image/png' | 'application/pdf' = 'image/png',
  linkedTo: string[] = [],
  content?: Buffer,
) {
  unique += 1
  const bytes = content ?? Buffer.concat([PNG, Buffer.from(`original ${unique}`)])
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
  })
  for (const lotId of linkedTo) {
    await linkOriginal(fixture, batchId, ids.evidence, lotId)
  }
  return { evidence: ids.evidence, version: ids.version, digest: digest.toString('hex') }
}

/** Makes an original one of a lot's photos, as linking it for the first time leaves it. */
export async function linkOriginal(
  fixture: Fixture,
  batchId: string,
  evidenceId: string,
  lotId: string,
) {
  await fixture.db.pool.query(
    `INSERT INTO media_subject_link(id,batch_id,evidence_id,subject_id,linked,revision,actor_id)
     VALUES($1,$2,$3,$4,true,1,$5)`,
    [randomUUID(), batchId, evidenceId, lotId, fixture.identity.actor],
  )
}

export type Original = Awaited<ReturnType<typeof seedOriginal>>

/**
 * `count` more photos of one ready original's bytes, as separate uploads leave them, each linked to
 * the subject and with a note of `noteLength` characters when one is given. Decoding them is still
 * waiting unless `decoded`.
 */
export async function seedLinkedPhotos(
  fixture: Fixture,
  batchId: string,
  subjectId: string,
  count: number,
  { noteLength = 0, decoded = true } = {},
) {
  const { digest } = await seedOriginal(fixture, batchId)
  const actor = fixture.identity.actor
  const evidence = Array.from({ length: count }, () => randomUUID())
  const versions = evidence.map(() => randomUUID())
  const decodes = evidence.map(() => randomUUID())
  const ids = () => evidence.map(() => randomUUID())
  await transaction(fixture.db.pool, async (client) => {
    await client.query(
      `INSERT INTO media_evidence(id,batch_id,label,actor_id)
       SELECT id,$2,'Bench photo',$3 FROM unnest($1::uuid[]) id`,
      [evidence, batchId, actor],
    )
    await client.query(
      `INSERT INTO media_version(id,batch_id,evidence_id,kind,blob_digest,media_type,actor_id)
       SELECT version,$3,item,'original',decode($4,'hex'),'image/png',$5
       FROM unnest($1::uuid[],$2::uuid[]) photo(version,item)`,
      [versions, evidence, batchId, digest, actor],
    )
    await client.query(
      `INSERT INTO media_decode_command(id,batch_id,version_id,build)
       SELECT id,$3,version,'stage-preparation/1' FROM unnest($1::uuid[],$2::uuid[]) photo(id,version)`,
      [decodes, versions, batchId],
    )
    if (decoded) {
      await client.query(
        `INSERT INTO media_decode_result(command_id,state,decoder_build)
         SELECT id,'ready','stage-preparation/1' FROM unnest($1::uuid[]) id`,
        [decodes],
      )
    }
    await client.query(
      `INSERT INTO media_subject_link(id,batch_id,evidence_id,subject_id,linked,revision,actor_id)
       SELECT id,$3,item,$4,true,1,$5 FROM unnest($1::uuid[],$2::uuid[]) photo(id,item)`,
      [ids(), evidence, batchId, subjectId, actor],
    )
    if (noteLength) {
      await client.query(
        `INSERT INTO media_evidence_note(id,batch_id,evidence_id,revision,text,actor_id)
         SELECT id,$3,item,1,repeat('n',$4),$5 FROM unnest($1::uuid[],$2::uuid[]) photo(id,item)`,
        [ids(), evidence, batchId, noteLength, actor],
      )
    }
  })
  return evidence
}

/**
 * A crop of the original as the media worker leaves it once decoded (or failed), with the recipe
 * `select_images` names to reuse it.
 */
export async function seedDecodedCrop(
  fixture: Fixture,
  batchId: string,
  original: Original,
  state = 'ready',
) {
  unique += 1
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
  const bytes = Buffer.concat([PNG, Buffer.from(`crop ${unique}`)])
  const file = { recipe, bytes, mediaType: 'image/png' as const }
  return { derivation: await seedDerived(fixture, batchId, original, file, state), recipe }
}

/** Two pages of the original PDF, as the media worker leaves them once cut. */
export async function seedPages(
  fixture: Fixture,
  batchId: string,
  original: { evidence: string; version: string; digest: string },
  firstPage = 3,
) {
  unique += 1
  const recipe: PdfExtractRecipeDto = {
    version: 'pdf-page-extract/1',
    source_version_id: original.version,
    source_digest: original.digest,
    first_page: firstPage,
    last_page: firstPage + 1,
  }
  const bytes = Buffer.from(`%PDF-1.7\n% pages ${unique}`)
  const file = { recipe, bytes, mediaType: 'application/pdf' as const }
  return {
    ...original,
    version: await seedDerived(fixture, batchId, original, file, 'ready'),
    digest: sha256(bytes).toString('hex'),
    byteSize: String(bytes.length),
    recipeDigest: sha256(canonicalMedia(recipe)).toString('hex'),
  }
}

/** Resolves with the derivation's ID, which is also its version's. */
async function seedDerived(
  fixture: Fixture,
  batchId: string,
  original: { evidence: string; version: string },
  file: {
    recipe: MediaLitViewRecipeDto | PdfExtractRecipeDto
    bytes: Buffer
    mediaType: 'image/png' | 'application/pdf'
  },
  state: string,
) {
  const { recipe, bytes, mediaType } = file
  const digest = createHash('sha256').update(bytes).digest()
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
         VALUES($1,$2,$3,'derived',$4,$9,$5,$6,$7,$8)`,
        [
          ids.derivation,
          batchId,
          original.evidence,
          digest,
          original.version,
          recipeBytes,
          recipeDigest,
          fixture.identity.actor,
          mediaType,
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

/** A crop of the original, decoded as the media worker leaves it, or failed. */
export async function seedCrop(
  fixture: Fixture,
  batchId: string,
  original: Original,
  state = 'ready',
) {
  return (await seedDecodedCrop(fixture, batchId, original, state)).derivation
}

/** The lot's confirmed images, as `select_images` appends them: a Part image and stock images. */
export async function confirmImages(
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
export async function crops(fixture: Fixture, batchId: string, lotId: string, count: number) {
  const made: string[] = []
  for (let index = 0; index < count; index += 1) {
    made.push(
      await seedCrop(fixture, batchId, await seedOriginal(fixture, batchId, 'image/png', [lotId])),
    )
  }
  return made
}
