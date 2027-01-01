import type { Route } from '@invimport/test-kit/fake-pool'
import { testId } from '@invimport/contracts/testing'
import { assert, describe, expect, test } from 'vitest'
import {
  fakeMediaBatch,
  FAKE_BATCH,
  photoDigest,
  photoIds,
} from '#test/support/fake-media-batch.ts'
import { digestLockKey } from './blobs/blob-digest.ts'
import { decodeMediaInputs } from './inputs.service.ts'
import {
  lockBatchMediaInputs,
  lockMediaInputs,
  lockMediaInputScopes,
} from './locked-inputs.service.ts'

const [LOT, OTHER, SHARING] = [testId('a', 1), testId('a', 2), testId('a', 3)]
const COMMAND = testId('8', 1)

/** Two lots with a photo each, and one sharing the first's, inside a transaction whose locks and command can be lost. */
function world() {
  const state = {
    transaction: '7',
    /** The handle's own lock, and the blob locks, as `pg_locks` shows them. */
    handleHeld: true,
    blobsHeld: true,
    owned: true,
    binding: undefined as { manifest_bytes: Buffer; manifest_digest: Buffer } | undefined,
    pins: [] as { version_id: string; blob_digest: string; batch_id: string }[],
  }
  const routes: Route[] = [
    {
      match: 'AS backend_pid',
      reply: () => [{ backend_pid: 1, transaction_id: state.transaction }],
    },
    {
      match: 'count(*)::text AS held',
      reply: ([classes]) => [{ held: String(state.blobsHeld ? (classes as string[]).length : 0) }],
    },
    { match: 'SELECT 1 FROM pg_catalog.pg_locks', reply: () => (state.handleHeld ? [{}] : []) },
    {
      match: 'SELECT 1 FROM public.command ',
      reply: () => (state.owned ? [{}] : []),
    },
    {
      match: 'SELECT manifest_bytes,manifest_digest',
      reply: () => (state.binding ? [state.binding] : []),
    },
    {
      match: 'INSERT INTO public.media_command_binding',
      reply: (values) => {
        const [manifest_bytes, manifest_digest] = values.slice(5) as Buffer[]
        state.binding = { manifest_bytes: manifest_bytes!, manifest_digest: manifest_digest! }
        return []
      },
    },
    { match: 'FROM public.media_command_pin', reply: () => state.pins },
    {
      match: 'INSERT INTO public.media_command_pin',
      reply: ([, batch_id, version_id, digest]) => {
        state.pins.push({
          version_id: version_id as string,
          blob_digest: (digest as Buffer).toString('hex'),
          batch_id: batch_id as string,
        })
        return []
      },
    },
  ]
  const db = fakeMediaBatch({
    lots: [LOT, OTHER, SHARING],
    photos: [
      { n: 1, lots: [LOT, SHARING] },
      { n: 2, lots: [OTHER] },
    ],
    routes,
  })
  return { ...db, state }
}
const pin = (n: number) => ({
  version_id: photoIds(n).original,
  blob_digest: photoDigest(n),
  batch_id: FAKE_BATCH,
})
type World = ReturnType<typeof world>
const lockLot = ({ client, binding }: World) => lockMediaInputs(client, binding, FAKE_BATCH, [LOT])

describe('locked-inputs.service', () => {
  test('every blob of every scope is locked, in one order, before a scope is given out', async () => {
    const db = world()

    const scopes = await lockMediaInputScopes(db.client, db.binding, FAKE_BATCH, [[OTHER], [LOT]])

    assert.deepEqual(
      scopes.map((scope) => scope.versions.map((version) => version.versionId)),
      [[photoIds(2).original], [photoIds(1).original]],
    )
    const locks = db.queries.flatMap(({ text, values }) =>
      text.includes('pg_advisory_xact_lock($1::bigint)') ? [values[0]] : [],
    )
    const blobs = [photoDigest(1), photoDigest(2)]
      .sort()
      .map((digest) => digestLockKey(digest).toString())
    assert.deepEqual(locks.slice(0, 2), blobs)
  })

  test('the batch scope takes every photo', async () => {
    const { client, binding } = world()

    const { versions, manifest, manifestDigest } = await lockBatchMediaInputs(
      client,
      binding,
      FAKE_BATCH,
    )

    assert.lengthOf(versions, 2)
    const read = decodeMediaInputs(Buffer.from(manifest), Buffer.from(manifestDigest, 'hex'))
    assert.deepEqual(read.versions, [...versions])
  })

  test('a scope’s versions cannot be changed by who holds it', async () => {
    const { versions } = await lockLot(world())

    assert.throws(() => Object.assign(versions[0]!, { digest: 'other' }), TypeError)
    assert.throws(() => (versions as unknown[]).push({}), TypeError)
  })

  test('a command is pinned to its scope, and the same pin again changes nothing', async () => {
    const db = world()
    const scope = await lockLot(db)

    await scope.pinCommand(COMMAND)
    await scope.pinCommand(COMMAND)

    assert.deepEqual(db.state.pins, [pin(1)])
    assert.strictEqual(db.state.binding?.manifest_bytes.toString(), scope.manifest)
  })

  test('a command already pinned to another scope is refused, even one of the same photo', async () => {
    for (const first of [OTHER, SHARING]) {
      const db = world()
      const pinned = await lockMediaInputs(db.client, db.binding, FAKE_BATCH, [first])
      await pinned.pinCommand(COMMAND)
      const scope = await lockLot(db)

      await expect(scope.pinCommand(COMMAND)).rejects.toThrow('media_command_pin_scope_changed')
    }
  })

  test('pins that no longer match their retained scope are refused', async () => {
    const db = world()
    const scope = await lockLot(db)
    await scope.pinCommand(COMMAND)
    db.state.pins = [pin(2)]

    await expect(scope.pinCommand(COMMAND)).rejects.toThrow('media_command_pin_scope_changed')
  })

  test('a scope pins only in its own transaction, while its locks are held', async () => {
    for (const [lost, code] of [
      [{ transaction: '8' }, 'media_input_transaction_changed'],
      [{ handleHeld: false }, 'media_input_lock_lost'],
      [{ blobsHeld: false }, 'media_input_lock_lost'],
      [{ owned: false }, 'media_pin_owner_binding_invalid'],
    ] as const) {
      const db = world()
      const scope = await lockLot(db)
      Object.assign(db.state, lost)
      await expect(scope.pinCommand(COMMAND)).rejects.toThrow(code)
      assert.lengthOf(db.state.pins, 0)
    }
    await expect((await lockLot(world())).pinCommand('command')).rejects.toThrow(
      'invalid_media_command_id',
    )
  })
})
