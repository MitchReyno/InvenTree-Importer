import { validate, type MediaSnapshotDto } from '@invimport/contracts'
import { DecodeError } from '@invimport/contracts/json'
import { testId } from '@invimport/contracts/testing'
import { assert, describe, test } from 'vitest'
import { sha256 } from '#/digest.ts'
import { croppedFrom, originalVersion, pagesFrom } from '#test/support/media-inputs.ts'
import { canonicalMedia } from './canonical.ts'
import type { MediaInputVersion } from './input-manifest.ts'
import {
  cutPages,
  projectMediaSnapshot,
  retainedDerivedRecipe,
  type MediaRows,
} from './projection.ts'

const BATCH = testId('b', 1)
const LOTS = [testId('a', 1), testId('a', 2)] as const
const photos = [originalVersion(1), originalVersion(2)] as const
const crop = croppedFrom(photos[0], 3)

const recipeOf = (version: MediaInputVersion) => {
  const bytes = version.recipe ? Buffer.from(canonicalMedia(version.recipe)) : null
  return { recipe_bytes: bytes, recipe_digest: bytes && sha256(bytes) }
}

const row = (version: MediaInputVersion, fields: object = {}) =>
  ({
    id: version.versionId,
    evidence_id: version.evidenceId,
    kind: version.kind,
    blob_digest: Buffer.from(version.digest, 'hex'),
    byte_size: version.byteSize,
    media_type: version.mediaType,
    state: 'ready',
    decoder_build: 'build',
    ...recipeOf(version),
    ...fields,
  }) as MediaRows['versions'][number]

const preview = (version: MediaInputVersion, index: number) => ({
  id: testId('e', index),
  version_id: version.versionId,
  page: 1,
  width: 100,
  height: 50,
})

const derivation = (version: MediaInputVersion, fields: object = {}) =>
  ({
    id: version.versionId,
    evidence_id: version.evidenceId,
    state: 'ready',
    produced_version_id: version.versionId,
    ...recipeOf(version),
    ...fields,
  }) as MediaRows['derivations'][number]

/** Two decoded photos, the first cropped, unless changed. */
function project(changes: Partial<MediaRows> = {}): MediaSnapshotDto {
  const snapshot = projectMediaSnapshot(BATCH, {
    revision: '4',
    evidence: photos.map((photo, index) => ({
      id: photo.evidenceId,
      label: `Photo ${index}`,
      source_url: null,
      fetched_at: null,
    })),
    versions: [row(photos[0]), row(crop), row(photos[1])],
    previews: [...photos, crop].map(preview),
    groups: [],
    membership: [],
    links: [],
    observation_links: [],
    attachments: [],
    derivations: [derivation(crop)],
    removals: [],
    ...changes,
  })
  validate('MediaSnapshot', snapshot)
  return snapshot
}

describe('projection', () => {
  test('each file has its own versions, pages and recipe', () => {
    const [first, second] = project().evidence

    assert.deepEqual(
      first!.versions.map((version) => [version.id, version.recipe, version.pages.length]),
      [
        [photos[0].versionId, null, 1],
        [crop.versionId, crop.recipe, 1],
      ],
    )
    assert.strictEqual(first!.versions[0]!.digest, photos[0].digest)
    assert.deepEqual(second!.versions[0]!.pages, [
      {
        page: 1,
        width: 100,
        height: 50,
        preview_id: testId('e', 1),
        sizes: [{ size: 'full', width: 100, height: 50 }],
      },
    ])
  })

  test('a file with no decode result yet is queued', () => {
    const snapshot = project({
      versions: [row(photos[0], { state: null, decoder_build: null }), row(photos[1])],
      previews: [preview(photos[1], 1)],
      derivations: [],
    })

    assert.strictEqual(snapshot.evidence[0]!.versions[0]!.state, 'queued')
    assert.strictEqual(snapshot.evidence[1]!.versions[0]!.state, 'ready')
  })

  test("a file's lots are its links and the lots its observations reach, each once", () => {
    const evidence_id = photos[0].evidenceId
    const [first, second] = project({
      links: [
        { evidence_id, subject_id: LOTS[0], linked: true },
        { evidence_id, subject_id: LOTS[1], linked: false },
      ],
      observation_links: [
        { evidence_id, subject_id: LOTS[0] },
        { evidence_id: photos[1].evidenceId, subject_id: LOTS[1] },
      ],
      membership: [{ evidence_id, group_id: testId('f', 1) }],
      groups: [{ id: testId('f', 1), label: 'Tray' }],
    }).evidence

    assert.deepEqual(first!.linked_subject_ids, [LOTS[0]])
    assert.deepEqual(second!.linked_subject_ids, [LOTS[1]])
    assert.deepEqual([first!.group_id, second!.group_id], [testId('f', 1), null])
  })

  test('a removed file leaves the lists and keeps its place, label and first page', () => {
    const removal = (evidence_id: string, removed: boolean) => ({
      evidence_id,
      removed,
      revision: '3',
      created_at: new Date('2026-01-01T00:00:00.000Z'),
    })
    const waiting = { state: null, produced_version_id: null }
    const [kept, gone] = [croppedFrom(photos[0], 4), croppedFrom(photos[1], 5)]
    const snapshot = project({
      removals: [removal(photos[1].evidenceId, true), removal(photos[0].evidenceId, false)],
      derivations: [derivation(kept, waiting), derivation(gone, waiting)],
    })

    assert.deepEqual(
      snapshot.evidence.map((item) => item.id),
      [photos[0].evidenceId],
    )
    assert.deepEqual(snapshot.removed, [
      {
        id: photos[1].evidenceId,
        label: 'Photo 1',
        preview_id: testId('e', 1),
        removed_revision: '3',
        removed_at: '2026-01-01T00:00:00.000Z',
        position: 1,
        removed_versions: [{ id: photos[1].versionId, kind: 'original', media_type: 'image/png' }],
      },
    ])
    assert.deepEqual(
      snapshot.derivations.map((item) => [item.id, item.state]),
      [[kept.versionId, 'queued']],
    )
    assert.notProperty(project(), 'removed')
  })

  test('a fetched file says where and when it came from, and a failed extract why', () => {
    const source_url = 'https://maker.example/a.pdf'
    const fetched_at = new Date('2026-01-02T00:00:00.000Z')
    const pages = {
      version: 'pdf-page-extract/1',
      source_version_id: photos[0].versionId,
      source_digest: photos[0].digest,
      first_page: 8,
      last_page: 9,
    }
    const recipe_bytes = Buffer.from(JSON.stringify(pages))
    const { evidence, derivations } = project({
      evidence: photos.map(({ evidenceId }, index) => ({
        id: evidenceId,
        label: 'Datasheet',
        source_url: index ? null : source_url,
        fetched_at: index ? null : fetched_at,
      })),
      derivations: [
        derivation(crop, {
          recipe_bytes,
          recipe_digest: sha256(recipe_bytes),
          state: 'unsupported',
          reason: 'page_range_out_of_bounds',
          produced_version_id: null,
        }),
      ],
    })

    assert.deepEqual(evidence[0]!.fetched_from, {
      url: source_url,
      fetched_at: fetched_at.toISOString(),
    })
    assert.notProperty(evidence[1], 'fetched_from')
    assert.deepInclude<object>(derivations[0]!, {
      recipe: pages,
      state: 'unsupported',
      extract_failure: 'page_range_out_of_bounds',
    })
  })

  test('cut pages are named by the pages they came from, and nothing else is', () => {
    const book = { ...originalVersion(4), mediaType: 'application/pdf' as const }
    const pages = pagesFrom(book, 5)
    const rows = [row(photos[0]), row(crop), row(book), row(pages)]
    const every = rows.map(({ id }) => id)

    assert.deepEqual([...cutPages(rows, every)], [[pages.versionId, 'pages 3–4']])
    assert.strictEqual(cutPages(rows, [book.versionId]).size, 0)
  })

  test('recipe bytes that do not match, or are half there, are corrupt', () => {
    const { recipe_bytes: bytes, recipe_digest: digest } = recipeOf(crop)

    assert.deepEqual(retainedDerivedRecipe(bytes!, digest!), crop.recipe!)
    assert.throws(() => retainedDerivedRecipe(bytes!, sha256('other')), 'retained_bytes_corrupt')
    for (const half of [{ recipe_bytes: null }, { recipe_digest: null }]) {
      assert.throws(
        () => project({ versions: [row(photos[0]), row(crop, half)] }),
        'recipe_authority_missing',
      )
    }
    const other = Buffer.from('{"version":"bench-intake-view/2"}')
    assert.throws(() => retainedDerivedRecipe(other, sha256(other)), 'invalid_view_recipe')
  })

  test('a recipe only an earlier build wrote can’t be read', () => {
    const old = Buffer.from(canonicalMedia({ ...crop.recipe, version: 'documentary-crop/1' }))

    assert.throws(() => retainedDerivedRecipe(old, sha256(old)), DecodeError)
  })
})
