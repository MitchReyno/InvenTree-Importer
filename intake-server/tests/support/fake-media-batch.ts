import type { PoolClient } from 'pg'
import type { MediaDerivedRecipeDto } from '@invimport/contracts'
import { testId } from '@invimport/contracts/testing'
import { MEDIA_TOOLCHAIN, viewLayout } from '@invimport/contracts/media'
import { sha256Hex } from '@invimport/test-kit'
import type { BlobStore } from '#/media/blobs/blob-store.service.ts'
import { fakePool, type Query, type Route } from '@invimport/test-kit/fake-pool'
import { sha256 } from '#/digest.ts'
import { canonicalMedia } from '#/media/canonical.ts'
import { DECODER_BUILD } from '#/media/media.service.ts'

const AT = '2026-01-01 00:00:00+00'

export const FAKE_BATCH = testId('b', 1)
export const FAKE_STREAM = testId('b', 2)
export const FAKE_BINDING = {
  actorId: testId('b', 6),
  targetId: testId('b', 4),
  targetContextId: testId('b', 5),
}

const { actorId, targetId, targetContextId } = FAKE_BINDING
const scope = [FAKE_BATCH, actorId, targetId, targetContextId]

/** The `n`th photo's IDs: its item, its original and its one page's preview. */
export const photoIds = (n: number) => ({
  evidence: testId('d', n),
  original: testId('c', n),
  preview: testId('e', n),
})
export const photoDigest = (n: number) => sha256(`photo ${n}`).toString('hex')
/** Every photo's page is this size. */
export const PAGE = { width: 640, height: 480 }

export interface FakePhoto {
  n: number
  /** Null while its decode has no result. */
  state?: 'ready' | 'malformed' | 'interrupted' | 'limit_exceeded' | null
  /** Set for a PDF: how many pages were previewed. One over the limit has none. */
  pdfPages?: number
  group?: string | null
  /** The lots linked to it. */
  lots?: readonly string[]
  removed?: boolean
  note?: string
  /** Where it was fetched from; an upload has none. */
  fetchedFrom?: string
}

export interface FakeCrop {
  id: string
  /** The photo it is cut from. */
  of: number
  recipe: MediaDerivedRecipeDto
  /** Null while its decode has no result; only a ready one has a version. */
  state: 'ready' | 'malformed' | 'interrupted' | null
}

export interface FakeMediaBatch {
  photos?: readonly FakePhoto[]
  crops?: readonly FakeCrop[]
  lots?: readonly string[]
  retiredLots?: readonly string[]
  parts?: readonly string[]
  /** The Part each of these lots is of, by lot. */
  lotParts?: Readonly<Record<string, string>>
  groups?: readonly { id: string; label: string; retired?: boolean }[]
  attachments?: readonly {
    subject: string
    version: string | null
    destination?: 'lot_attachment' | 'part_attachment'
  }[]
  /** Each lot's confirmed images, a Part image first, by the crop that makes each. */
  images?: readonly { lot: string; part?: string; stock?: readonly string[] }[]
  revision?: string
  archived?: boolean
  /** Statements answered before the batch's own. */
  routes?: readonly Route[]
}

/**
 * A blob store in memory, holding what is published and whatever `held` gives, with the route by
 * which the database knows each published blob's size.
 */
export function fakeBlobStore(held: (digest: string) => Buffer | Promise<Buffer> = Buffer.from) {
  const published: Buffer[] = []
  const find = (digest: string) => published.find((bytes) => sha256Hex(bytes) === digest)
  const store = {
    read: async (digest: string) => find(digest) ?? held(digest),
    publish: async (_client: unknown, bytes: Buffer) => {
      published.push(bytes)
      return { digest: sha256Hex(bytes), size: String(bytes.length) }
    },
  } as unknown as BlobStore
  const sizes: Route = {
    match: 'from "media_blob"',
    reply: ([digest]) => {
      const bytes = find((digest as Buffer).toString('hex'))
      return bytes ? [[String(bytes.length)]] : []
    },
  }
  return { store, published, sizes }
}

const NO_ITEM = {
  role: null,
  position: null,
  derivation_id: null,
  evidence_id: null,
  recipe_bytes: null,
  recipe_digest: null,
  state: null,
}

/** The page the decoder makes of a crop (`decode.ts` in `media-decoder`). */
function cropSize(recipe: MediaDerivedRecipeDto) {
  if (recipe.version === 'pdf-page-extract/1') {
    return PAGE
  }
  if (recipe.version === 'bench-intake-view/2') {
    return viewLayout(recipe, 'full')
  }
  return { width: recipe.output_width, height: recipe.output_height }
}

/** A crop of a PDF's page is a picture; its original and its extracts are PDFs. */
function isPdf(photo: FakePhoto, kind: string, recipe: Buffer | null) {
  const extract = recipe?.includes('pdf-page-extract/1') ?? false
  return photo.pdfPages !== undefined && (kind === 'original' || extract)
}

/** The rows a run's inserts wrote to `table`, by column, in order. */
export function insertsInto(queries: readonly Query[], table: string) {
  return queries.flatMap(({ text, values }) => {
    const insert = new RegExp(`^insert into "${table}" \\(([^)]*)\\) values (.*)$`).exec(text)
    if (!insert) {
      return []
    }
    const columns = insert[1]!.split(', ').map((name) => name.replaceAll('"', ''))
    // Each row is a parenthesised list of `$n` parameters, or `default` for a column left out.
    return [...insert[2]!.matchAll(/\(((?:\$\d+|default)(?:, (?:\$\d+|default))*)\)/g)].map((row) =>
      Object.fromEntries(
        row[1]!
          .split(', ')
          .flatMap((given, index) =>
            given === 'default' ? [] : [[columns[index]!, values[Number(given.slice(1)) - 1]]],
          ),
      ),
    )
  })
}

/**
 * A database holding one batch's capture and media, answering the reads `capture.service.ts` and
 * the media repositories make of it. Its rows are fixed: a write is recorded, never read back.
 */
export function fakeMediaBatch(batch: FakeMediaBatch = {}) {
  const photos = batch.photos ?? [{ n: 1 }]
  const crops = batch.crops ?? []
  const lots = batch.lots ?? []
  const parts = batch.parts ?? []
  // A lot is retired only by a merge or split, whose successor is another lot.
  const retiredLots = batch.retiredLots ?? []
  const survivor = lots.find((id) => !retiredLots.includes(id))
  const revision = batch.revision ?? '4'

  const known = (values: readonly unknown[], id: string) => values.includes(id)
  const recipeOf = (crop: FakeCrop) => {
    const bytes = Buffer.from(canonicalMedia(crop.recipe))
    return [bytes, sha256(bytes)]
  }
  const versions = [
    ...photos.map((photo) => ({
      id: photoIds(photo.n).original,
      photo,
      kind: 'original',
      preview: null,
      digest: Buffer.from(photoDigest(photo.n), 'hex'),
      recipe: [null, null] as (Buffer | null)[],
      state: photo.state === undefined ? 'ready' : photo.state,
    })),
    ...crops
      .filter((crop) => crop.state === 'ready')
      .map((crop) => ({
        id: crop.id,
        photo: photos.find((photo) => photo.n === crop.of)!,
        kind: 'derived',
        preview: cropSize(crop.recipe),
        digest: sha256(crop.id),
        recipe: recipeOf(crop),
        state: 'ready',
      })),
  ]
  const removed = photos.filter((photo) => photo.removed)

  const capture: Route[] = [
    {
      match: 'from "capture_batch"',
      // `scopedBatch`'s parameters, in its order (`capture/batch.repository.ts`).
      reply: (values) =>
        values.join() === scope.join()
          ? [
              [
                FAKE_BATCH,
                testId('b', 3),
                FAKE_BINDING.actorId,
                FAKE_BINDING.targetId,
                FAKE_BINDING.targetContextId,
                'Batch',
                '2',
                batch.archived ?? false,
                FAKE_STREAM,
                AT,
                null,
              ],
            ]
          : [],
    },
    {
      match: 'from "capture_source"',
      reply: () => [[`native_batch:${testId('b', 3)}`, FAKE_BINDING.actorId]],
    },
    {
      match: 'from "capture_subject"',
      // By ID, as `selectSubjects` orders them (`capture/subjects.repository.ts`).
      reply: () =>
        [
          ...parts.map((id) => [id, 'Part', '1', 'part']),
          ...lots.map((id) => [id, 'Lot', '1', 'lot']),
        ].sort((left, right) => (left[0]! < right[0]! ? -1 : 1)),
    },
    {
      match: 'from "capture_lot"',
      reply: () =>
        lots.map((id) => [
          id,
          id,
          batch.lotParts?.[id] ?? null,
          'operator',
          null,
          false,
          false,
          null,
          null,
          AT,
          null,
          null,
          '0',
        ]),
    },
    {
      match: 'from "capture_lot_retirement"',
      reply: () => retiredLots.map((id) => [id, '2']),
    },
    {
      match: 'from "capture_lot_lineage"',
      reply: () => retiredLots.map((id) => [id, survivor, 'merge']),
    },
    { match: 'from "ui_stream"', reply: () => [['7']] },
    // Everything else the capture read asks for is absent from this batch.
    { match: /^select .* from "capture_/, reply: () => [] },
    { match: /^\s*(SELECT|WITH)[^]*public\.(capture|batch)_/, reply: () => [] },
  ]

  const media: Route[] = [
    { match: 'from "media_batch"', reply: () => [[revision]] },
    { match: /^select count\(.*from "media_evidence"/, reply: () => [[String(photos.length)]] },
    {
      match: /^select "id", "label", "source_url", "fetched_at" from "media_evidence"/,
      reply: () =>
        photos.map(({ n, fetchedFrom }) => [
          photoIds(n).evidence,
          `Photo ${n}`,
          fetchedFrom ?? null,
          fetchedFrom ? AT : null,
        ]),
    },
    {
      match: /^select "id" from "media_evidence"/,
      reply: (values) =>
        photos
          .map(({ n }) => photoIds(n).evidence)
          .flatMap((id) => (known(values, id) ? [[id]] : [])),
    },
    {
      match: /from "media_version" inner join "media_blob"/,
      reply: () =>
        versions.map(({ id, photo, kind, digest, recipe, state }) => [
          id,
          photoIds(photo.n).evidence,
          kind,
          digest,
          isPdf(photo, kind, recipe[0]) ? 'application/pdf' : 'image/png',
          ...recipe,
          '2048',
          state,
          // As `worker.service.ts` records it.
          state && `${DECODER_BUILD};${MEDIA_TOOLCHAIN};sha256:${'0'.repeat(64)}`,
        ]),
    },
    {
      match: /^select "evidence_id" from "media_version"/,
      reply: (values) =>
        versions
          .filter(({ id }) => known(values, id))
          .map(({ photo }) => [photoIds(photo.n).evidence]),
    },
    {
      match: /^select "evidence_id", "id" from "media_version"/,
      reply: (values) =>
        photos
          .map(({ n }) => photoIds(n))
          .filter(({ evidence }) => known(values, evidence))
          .map(({ evidence, original }) => [evidence, original]),
    },
    {
      match: /^select "blob_digest" from "media_version"/,
      reply: (values) =>
        versions.filter(({ id }) => known(values, id)).map(({ digest }) => [digest]),
    },
    {
      match: /^select "id", "version_id", "page", "width", "height" from "media_preview"/,
      reply: () =>
        versions
          .filter(({ state }) => state === 'ready')
          .flatMap(({ id, photo, preview }, index) =>
            Array.from({ length: preview ? 1 : (photo.pdfPages ?? 1) }, (_, page) => [
              preview || page ? testId('e', 90 + index * 100 + page) : photoIds(photo.n).preview,
              id,
              page + 1,
              (preview ?? PAGE).width,
              (preview ?? PAGE).height,
            ]),
          ),
    },
    {
      match: 'from "media_group_history"',
      reply: () =>
        (batch.groups ?? []).flatMap((group, index) =>
          group.retired
            ? [
                [
                  testId('9', index + 1),
                  FAKE_BATCH,
                  group.id,
                  revision,
                  group.label,
                  true,
                  FAKE_BINDING.actorId,
                  AT,
                ],
              ]
            : [],
        ),
    },
    {
      match: /^select count\(.*from "media_group"/,
      reply: () => [[String(batch.groups?.length ?? 0)]],
    },
    {
      match: 'from "media_group"',
      reply: () => (batch.groups ?? []).map(({ id, label }) => [id, label]),
    },
    {
      match: 'from "media_group_selection"',
      // `selectLatestMemberships` names items; the other two read the whole batch.
      reply: (values, text) =>
        photos.flatMap(({ n, group }) => {
          const { evidence } = photoIds(n)
          const asked = !text.includes(' in (') || known(values, evidence)
          return group === undefined || !asked ? [] : [[evidence, group]]
        }),
    },
    {
      match: 'from "media_subject_link"',
      reply: () =>
        photos.flatMap(({ n, lots: linked = [] }) =>
          linked.map((lot) => [photoIds(n).evidence, lot, true]),
        ),
    },
    {
      match: 'from "media_attachment_selection"',
      reply: () =>
        (batch.attachments ?? []).map(({ subject, version, destination }, index) => [
          testId('f', index + 1),
          subject,
          version ? 'selected' : 'unset',
          version,
          destination ?? 'lot_attachment',
        ]),
    },
    {
      match: 'from "media_derivation"',
      reply: () =>
        crops.map((crop) => [
          crop.id,
          photoIds(crop.of).evidence,
          ...recipeOf(crop),
          crop.state,
          null,
          crop.state === 'ready' ? crop.id : null,
        ]),
    },
    {
      match: 'from "media_evidence_removal"',
      reply: () => removed.map(({ n }) => [photoIds(n).evidence, true, '3', AT]),
    },
    {
      match: 'from "media_evidence_note"',
      reply: () =>
        photos.flatMap(({ n, note }) =>
          note === undefined
            ? []
            : [[testId('f', n), FAKE_BATCH, photoIds(n).evidence, '1', note, actorId, AT]],
        ),
    },
    {
      match: 'SELECT v.id FROM public.media_version v',
      reply: ([, asked]) =>
        versions
          .filter(({ id, photo }) => photo.removed && (asked as string[]).includes(id))
          .map(({ id }) => ({ id })),
    },
    {
      match: 'FROM public.media_image_selection s',
      // By lot, then position (`image-selections/image-selections.repository.ts`).
      reply: () =>
        [...(batch.images ?? [])]
          .sort((left, right) => (left.lot < right.lot ? -1 : 1))
          .flatMap(({ lot, part, stock = [] }): object[] => {
            const ids = [...(part ? [part] : []), ...stock]
            const selection = { lot_id: lot, revision: '3' }
            // The left join gives a cleared selection one row with no item.
            if (!ids.length) {
              return [{ ...selection, ...NO_ITEM }]
            }
            return ids.map((id, index) => {
              const crop = crops.find((candidate) => candidate.id === id)!
              const [recipe_bytes, recipe_digest] = recipeOf(crop)
              return {
                ...selection,
                role: id === part ? 'part_image' : 'stock_image',
                position: part ? index : index + 1,
                derivation_id: id,
                evidence_id: photoIds(crop.of).evidence,
                recipe_bytes,
                recipe_digest,
                state: crop.state,
              }
            })
          }),
    },
    {
      match: 'SELECT DISTINCT ON (d.recipe_digest)',
      // The first queued or ready crop of each recipe, in digest order, as
      // `selectReusableDerivations` picks it.
      reply: ([, asked]) =>
        [...(asked as Buffer[])].sort(Buffer.compare).flatMap((recipe_digest) => {
          const reusable = crops.find(
            (crop) =>
              (crop.state === null || crop.state === 'ready') &&
              recipeOf(crop)[1]!.equals(recipe_digest),
          )
          return reusable ? [{ id: reusable.id, recipe_digest }] : []
        }),
    },
    { match: 'public.media_approval_pin', reply: () => [] },
    // A media-only deployment: its roles see nothing of Processing.
    { match: 'has_table_privilege', reply: () => [{ processing: false, visible: false }] },
  ]

  const fake = fakePool([
    ...(batch.routes ?? []),
    { match: /^(BEGIN|COMMIT|ROLLBACK|SAVEPOINT|SET )/, reply: () => [] },
    { match: /pg_advisory_xact_lock/, reply: () => [] },
    { match: 'from "idempotency_record"', reply: () => [] },
    { match: /^update "ui_stream"/, reply: () => [['8']] },
    { match: /^(insert into|update) /, reply: () => [] },
    ...media,
    // The capture schema, and with it every table, is visible to the media roles.
    ...capture,
  ])
  return {
    ...fake,
    client: fake.pool as unknown as PoolClient,
    /** The batch's own reads, for a fixture that keeps other tables too. */
    reads: [...media, ...capture] as readonly Route[],
    binding: FAKE_BINDING,
    /** The rows written to `table`, by column. */
    written: (table: string) => insertsInto(fake.queries, table),
  }
}
