import { randomUUID } from 'node:crypto'
import { assert, describe, test } from 'vitest'
import { sha256Hex } from '@invimport/test-kit'
import { fakePool, type Route } from '@invimport/test-kit/fake-pool'
import { decodedPhoto } from '#test/support/noted-media.ts'
import { croppedPhoto, groupedLots, sessionPrincipal } from '#test/support/session-principals.ts'
import { principalForLot, type SessionPrincipal } from './capability.service.ts'
import {
  deliverableVersions,
  deliveredPages,
  deliveredSourcePredicate,
  refuseRemovedVersions,
  requireLiveMediaLot,
} from './evidence-scope.service.ts'
import { ToolRefusal } from './refusal.ts'
import type { SessionToolContext } from './session-tool-context.ts'

describe('evidence scope', () => {
  /** Only the worker's delivered pages are read from the context here. */
  function context(deliveredMedia: SessionToolContext['deliveredMedia'] = new Map()) {
    return { deliveredMedia } as SessionToolContext
  }

  async function client(routes: readonly Route[] = []) {
    const fake = fakePool(routes)
    return { client: await fake.pool.connect(), queries: fake.queries }
  }

  async function refusal(work: Promise<unknown>) {
    const error = await work.then(
      () => undefined,
      (thrown: unknown) => thrown,
    )
    assert.instanceOf(error, ToolRefusal)
    return { code: error.code, message: error.message, issues: error.listIssues() }
  }

  const notices = (rows: { evidence_id: string; version_id: string }[]): Route => ({
    match: "kind='evidence'",
    reply: () => rows,
  })

  /** Views released to the attempt, as `selectReleasedPages` returns them. */
  const released = (rows: { version_id: string; page: number }[]): Route => ({
    match: "r.kind='photo_release'",
    reply: () => rows,
  })

  describe('deliverable versions', () => {
    const photo = croppedPhoto(decodedPhoto(1))
    const [original, crop] = photo.versions
    const notice = { evidence_id: randomUUID(), version_id: randomUUID() }
    const named = (version: typeof original) => ({
      evidence_id: version.evidence_id,
      version_id: version.id,
    })

    test('a lot session may fetch its pinned originals and crops, then its notices', async () => {
      const principal = sessionPrincipal({ photos: [photo] })
      const { client: db, queries } = await client([notices([notice])])

      const versions = await deliverableVersions(db, principal)

      assert.sameDeepMembers(versions.slice(0, 2), [named(original), named(crop)])
      assert.deepEqual(versions.slice(2), [notice])
      assert.deepEqual(queries[0].values, [principal.lineageId])
    })

    test('the lead session may fetch only the originals pinned for it, then its notices', async () => {
      const principal = sessionPrincipal({ stage: 'examine', photos: [photo] })
      const { client: db } = await client([notices([notice])])

      assert.deepEqual(await deliverableVersions(db, principal), [named(original), notice])
    })
  })

  test('evidence the operator deleted is refused, and present evidence is not', async () => {
    const [present, removed] = [randomUUID(), randomUUID()]
    const removal: Route = {
      match: 'FROM public.media_version v',
      reply: ([, ids]) => (ids as string[]).filter((id) => id === removed).map((id) => ({ id })),
    }
    const { client: db, queries } = await client([removal])

    assert.deepEqual(await refusal(refuseRemovedVersions(db, randomUUID(), [present, removed])), {
      code: 'media_evidence_removed',
      message: 'That evidence was deleted by the operator.',
      issues: undefined,
    })
    await refuseRemovedVersions(db, randomUUID(), [present])
    assert.strictEqual(queries.length, 2)
  })

  describe('a lot retired by Review', () => {
    const retirement = (retired: boolean): Route => ({
      match: 'capture_lot_retirement',
      reply: () => (retired ? [{}] : []),
    })

    test('a /7 lot session is refused its image once its lot is retired', async () => {
      const principal = sessionPrincipal()
      const { client: gone } = await client([retirement(true)])
      const { client: live } = await client([retirement(false)])

      assert.deepEqual(await refusal(requireLiveMediaLot(gone, principal)), {
        code: 'stale',
        message: 'Review retired this lot before its image was delivered.',
        issues: undefined,
      })
      await requireLiveMediaLot(live, principal)
    })

    test('a lead session and a /6 session are not checked', async () => {
      const { client: db, queries } = await client([retirement(true)])

      await requireLiveMediaLot(db, sessionPrincipal({ stage: 'examine' }))
      await requireLiveMediaLot(db, sessionPrincipal({ input: 6 }))

      assert.deepEqual(queries, [])
    })
  })

  describe('delivered pages', () => {
    const [first, second] = [randomUUID(), randomUUID()]

    test("a /6 session has its job's versions with only its own attempt's pages", async () => {
      const principal = sessionPrincipal({ input: 6 })
      const delivered = new Map([
        [
          principal.jobId,
          new Map([
            [first, new Map([[principal.attemptId, new Set([1, 3])]])],
            [second, new Map([[randomUUID(), new Set([2])]])],
          ]),
        ],
        [randomUUID(), new Map([[randomUUID(), new Map()]])],
      ])
      const { client: db, queries } = await client()

      assert.deepEqual(
        await deliveredPages(db, context(delivered), principal),
        new Map([
          [first, new Set([1, 3])],
          [second, new Set<number>()],
        ]),
      )
      assert.deepEqual(await deliveredPages(db, context(), principal), new Map())
      assert.deepEqual(queries, [])
    })

    test("a /7 session has its attempt's released views, whatever this worker delivered", async () => {
      const principal = sessionPrincipal()
      const worker = new Map([
        [principal.jobId, new Map([[second, new Map([[principal.attemptId, new Set([5])]])]])],
      ])
      const { client: db, queries } = await client([
        released([
          { version_id: first, page: 2 },
          { version_id: first, page: 1 },
        ]),
      ])

      assert.deepEqual(
        await deliveredPages(db, context(worker), principal),
        new Map([[first, new Set([1, 2])]]),
      )
      assert.deepEqual(queries[0].values, [principal.attemptId])
    })
  })

  describe('delivered sources', () => {
    const fetchedPhoto = decodedPhoto(1)
    const unfetchedPhoto = decodedPhoto(2)
    const [pinned] = fetchedPhoto.versions
    const [unfetched] = unfetchedPhoto.versions
    const noticed = { id: randomUUID(), evidence_id: randomUUID(), sha256: 'e'.repeat(64) }
    const cite = (evidence: string, version: string, digest: string) => ({
      kind: 'media_version' as const,
      evidence_id: evidence,
      version_id: version,
      sha256: digest,
    })
    const digests: Route = {
      match: 'encode(blob_digest',
      reply: ([, ids]) => [noticed].filter((row) => (ids as string[]).includes(row.id)),
    }

    /** `noticedBy` holds the versions sent to each lineage, as `selectEvidenceVersions` reads them. */
    async function predicate(
      principal: SessionPrincipal,
      noticedBy: Record<string, string[]> = {},
    ) {
      const { client: db } = await client([
        released([
          { version_id: pinned.id, page: 1 },
          { version_id: noticed.id, page: 1 },
        ]),
        {
          match: "kind='evidence'",
          reply: ([lineage]) =>
            (noticedBy[lineage as string] ?? []).map((version_id) => ({ version_id })),
        },
        digests,
      ])
      return deliveredSourcePredicate(db, context(), principal)
    }

    test('a note counts by its exact text', async () => {
      const principal = sessionPrincipal({ photos: [fetchedPhoto] })
      const [note] = principal.manifest.notes
      const delivered = await predicate(principal)
      const named = { kind: 'note' as const, note_id: note.id }

      assert.isTrue(
        delivered({ ...named, text_sha256: sha256Hex('Human counted 17.000001 units.') }),
      )
      assert.isFalse(delivered({ ...named, text_sha256: sha256Hex('Human counted 17 units.') }))
    })

    test('a pinned version counts once fetched, under its own evidence and digest', async () => {
      const principal = sessionPrincipal({ photos: [fetchedPhoto, unfetchedPhoto] })
      const delivered = await predicate(principal)

      assert.isTrue(delivered(cite(pinned.evidence_id, pinned.id, '1'.repeat(64))))
      assert.isFalse(delivered(cite(pinned.evidence_id, pinned.id, '2'.repeat(64))))
      assert.isFalse(delivered(cite(unfetched.evidence_id, pinned.id, '1'.repeat(64))))
      assert.isFalse(delivered(cite(unfetched.evidence_id, unfetched.id, '2'.repeat(64))))
    })

    test('a fetched notice counts under its own evidence and digest', async () => {
      const delivered = await predicate(sessionPrincipal({ photos: [fetchedPhoto] }))

      assert.isTrue(delivered(cite(noticed.evidence_id, noticed.id, 'e'.repeat(64))))
      assert.isFalse(delivered(cite(pinned.evidence_id, noticed.id, 'e'.repeat(64))))
      assert.isFalse(delivered(cite(noticed.evidence_id, noticed.id, '1'.repeat(64))))
    })

    test("a lot of a group may cite only the notices sent to it, not a peer's", async () => {
      const { group, lot, peer } = groupedLots({ photos: [fetchedPhoto] })
      const asLot = principalForLot(group, lot.subjectId)!
      const source = cite(noticed.evidence_id, noticed.id, 'e'.repeat(64))

      assert.isTrue((await predicate(asLot, { [lot.jobId]: [noticed.id] }))(source))
      assert.isFalse((await predicate(asLot, { [peer.jobId]: [noticed.id] }))(source))
    })
  })
})
