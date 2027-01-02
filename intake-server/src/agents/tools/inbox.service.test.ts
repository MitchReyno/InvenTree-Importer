import type { PoolClient } from 'pg'
import type { RevisionChangeDto } from '@invimport/contracts'
import { testId } from '@invimport/contracts/testing'
import { assert, beforeEach, describe, test, vi } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import {
  acknowledgeSessionInbox,
  appendSessionInbox,
  deliverablePayload,
  inboxRefusal,
  INBOX_READ_LIMIT,
  pendingSessionInbox,
  readSessionInbox,
  releaseInboxItems,
  type InboxSubmission,
} from './inbox.service.ts'

const LINEAGE = testId('2', 1)
const BATCH = testId('b', 1)
const BINDING = {
  actorId: testId('1', 1),
  targetId: testId('1', 2),
  targetContextId: testId('1', 3),
}

interface Item {
  id: string
  seq: bigint
  kind: string
  payload: unknown
  idempotencyKey: string
  actorId: string | null
  expectedAttemptId: string | null
  sourceRecordKey: string | null
  sourceCaptureRevision: bigint | null
  createdAt: Date
}

/** One lineage's stored inbox; `inbox.repository.ts` holds the real statements. */
const db = vi.hoisted(() => ({
  items: [] as Item[],
  cursor: undefined as bigint | undefined,
  acks: [] as { fromSeq: bigint; toSeq: bigint; attemptId: string }[],
  released: [] as string[],
  removed: [] as { id: string; evidence_id: string }[],
  archived: false,
  live: true,
  events: 0,
  modes: false,
  member: undefined as
    | {
        grouped: boolean
        membership: string | null
        held: boolean
        subjectId: string | null
        attemptState: string
        sessionState: string | null
      }
    | undefined,
}))
vi.mock('./inbox.repository.ts', () => {
  const stored = (row: Partial<Item>) =>
    db.items.push({
      actorId: null,
      expectedAttemptId: null,
      sourceRecordKey: null,
      sourceCaptureRevision: null,
      createdAt: new Date('2026-11-06T09:00:00.000Z'),
      ...row,
    } as Item)
  /** `inbox_item_reads`: a message for another session is not given to this one. */
  const givenTo = (reader: string, after: bigint) =>
    db.items.filter(
      ({ seq, expectedAttemptId }) =>
        seq > after && (expectedAttemptId === null || expectedAttemptId === reader),
    )
  const cursor = async () => (db.cursor === undefined ? [] : [{ ackedSeq: db.cursor }])

  return {
    selectLineageBatch: async (_client: unknown, lineage: string) => ({
      rows:
        lineage === LINEAGE
          ? [
              {
                batch_id: BATCH,
                stream_id: testId('b', 2),
                actor_id: BINDING.actorId,
                target_id: BINDING.targetId,
                target_context_id: BINDING.targetContextId,
                archived: db.archived,
              },
            ]
          : [],
    }),
    selectLineageLive: async () => ({ rowCount: db.live ? 1 : 0 }),
    selectItemByKey: async (_client: unknown, _lineage: string, key: string) =>
      db.items.filter((item) => item.idempotencyKey === key),
    selectLastSeq: async () => db.items.slice(-1),
    insertInboxItem: async (_client: unknown, row: Item) => stored(row),
    insertRawInboxItem: async (
      _client: unknown,
      id: string,
      _lineage: string,
      seq: string,
      kind: string,
      payload: unknown,
      idempotencyKey: string,
    ) => stored({ id, seq: BigInt(seq), kind, payload, idempotencyKey }),
    selectCursor: cursor,
    lockCursor: cursor,
    upsertCursor: async (_client: unknown, _row: unknown, acked: bigint) => {
      db.cursor = acked
    },
    insertAck: async (_client: unknown, row: (typeof db.acks)[number]) => db.acks.push(row),
    // The statement keeps only a group's instruction or a message naming its session, once each,
    // and returns the batch of a message given for the first time.
    insertItemReleases: async (_client: unknown, ids: string[]) => {
      const given = db.items
        .filter(({ id, expectedAttemptId }) => ids.includes(id) && expectedAttemptId !== null)
        .map(({ id }) => id)
        .filter((id) => !db.released.includes(id))
      db.released.push(...given)
      return { rows: given.length ? [{ batch_id: 'batch', stream_id: 'stream' }] : [] }
    },
    selectPendingCount: async (
      _client: unknown,
      _lineage: string,
      reader: string,
      acked: bigint,
    ) => [{ pending: givenTo(reader, acked).length }],
    selectDeliverableItems: async (
      _client: unknown,
      _lineage: string,
      reader: string,
      acked: bigint,
      limit: number,
    ) => givenTo(reader, acked).slice(0, limit),
  }
})
vi.mock('./evidence-reads.repository.ts', () => ({
  selectRemovedObservations: async (_client: unknown, ids: string[]) => {
    const rows = db.removed.filter(({ id }) => ids.includes(id))

    return { rows, rowCount: rows.length }
  },
}))
vi.mock('#/processing/reads.service.ts', async (original) => ({
  ...(await original<object>()),
  lineageBatchId: async () => ({ rows: [{ batch_id: BATCH }] }),
  jobForUpdate: async () => undefined,
  groupLineageForUpdate: async () => undefined,
  jobMembership: async () => (db.member ? [db.member] : []),
}))
vi.mock('#/capture/reads.service.ts', async (original) => ({
  ...(await original<object>()),
  lockBatchShared: async () => undefined,
}))
vi.mock('#/db/authority.ts', async (original) => ({
  ...(await original<object>()),
  appendEvent: async () => {
    db.events += 1
  },
}))
vi.mock('#/processing/match/modes.service.ts', async (original) => ({
  ...(await original<object>()),
  applyAcknowledgedModes: async () => db.modes,
}))

useSystemClock()

describe('a session’s inbox', () => {
  const client = {} as PoolClient
  const LOT = testId('4', 1)
  const member = (more: Partial<NonNullable<typeof db.member>> = {}) => ({
    grouped: false,
    membership: 'active',
    held: false,
    subjectId: LOT,
    attemptState: 'running',
    sessionState: 'running',
    ...more,
  })
  const [READER, OTHER] = [testId('a', 1), testId('a', 2)]

  beforeEach(() => {
    Object.assign(db, {
      items: [],
      cursor: undefined,
      acks: [],
      released: [],
      removed: [],
      archived: false,
      live: true,
      events: 0,
      modes: false,
      member: member(),
    })
  })

  const chat = (key: string, more: Partial<InboxSubmission> = {}): InboxSubmission => ({
    binding: BINDING,
    lineageId: LINEAGE,
    actorId: BINDING.actorId,
    idempotencyKey: key,
    kind: 'chat',
    payload: { text: 'Count them again.' },
    ...more,
  })
  const send = (key: string, more: Partial<InboxSubmission> = {}) =>
    appendSessionInbox(client, chat(key, more))

  /** The code a send is refused with. */
  async function refused(key: string, more: Partial<InboxSubmission> = {}) {
    const error = await send(key, more).catch((caught: Error & { code: string }) => caught)

    return 'code' in error ? error.code : undefined
  }

  const read = async (afterSeq: bigint, reader = READER) =>
    (await readSessionInbox(client, LINEAGE, reader, afterSeq)).items.map(({ seq }) => seq)

  describe('taking an item', () => {
    test('items count up from one and tell the batch', async () => {
      const notice: Partial<InboxSubmission> = {
        actorId: null,
        kind: 'evidence',
        payload: { evidence_id: testId('e', 1), version_id: testId('7', 1) },
      }
      assert.strictEqual((await send('a')).seq, '1')
      assert.strictEqual((await send('b', notice)).seq, '2')
      assert.deepEqual(
        db.items.map(({ actorId }) => actorId),
        [BINDING.actorId, null],
      )
      assert.strictEqual(db.events, 2)
    })

    test('a caller that publishes its own event isn’t given a second', async () => {
      await appendSessionInbox(client, chat('a'), { publish: false })
      assert.strictEqual(db.events, 0)
    })

    test('the same item sent again gives its first receipt, even once archived', async () => {
      const first = await send('a')
      db.archived = true
      assert.deepEqual(await send('a'), first)
      assert.lengthOf(db.items, 1)
      assert.strictEqual(db.events, 1)
    })

    test('a key used for anything else is a conflict', async () => {
      await send('a')
      const changes: Partial<InboxSubmission>[] = [
        { payload: { text: 'Something else.' } },
        { actorId: null },
        { attemptId: READER },
      ]
      for (const more of changes) {
        assert.strictEqual(await refused('a', more), 'idempotency_conflict')
      }
      assert.lengthOf(db.items, 1)
    })

    test('another account, target or batch finds no session', async () => {
      for (const field of ['actorId', 'targetId', 'targetContextId'] as const) {
        const binding = { ...BINDING, [field]: testId('1', 9) }
        assert.strictEqual(await refused('a', { binding }), 'session_not_found')
      }
      assert.strictEqual(await refused('a', { batchId: testId('b', 9) }), 'session_not_found')
      assert.strictEqual(await refused('a', { lineageId: testId('2', 9) }), 'session_not_found')
      db.live = false
      assert.strictEqual(await refused('a'), 'session_not_found')
      assert.isEmpty(db.items)
    })

    test('an outdated tab gets a receipt it already had, and otherwise only told to reload', async () => {
      const first = await send('a')
      const outdated = { replay: 'outdated' as const }
      assert.deepEqual(await send('a', outdated), first)
      for (const more of [{ payload: { text: 'Other' } }, { lineageId: testId('2', 9) }]) {
        assert.strictEqual(await refused('a', { ...outdated, ...more }), 'update_required')
      }
      assert.strictEqual(await refused('b', outdated), 'update_required')
      assert.lengthOf(db.items, 1)
    })

    test('a page asking whether its message arrived gets the receipt or is told it didn’t', async () => {
      const first = await send('a', { attemptId: READER })
      const asking = { attemptId: READER, replay: 'receipt' as const }
      db.member = member({ attemptState: 'cancelled' })
      assert.deepEqual(await send('a', asking), first)
      db.member = member()
      assert.strictEqual(await refused('b', asking), 'message_not_committed')
      assert.strictEqual(
        await refused('a', { ...asking, attemptId: OTHER }),
        'idempotency_conflict',
      )
      assert.lengthOf(db.items, 1)
      assert.strictEqual(db.events, 1)
    })

    test('an Ask is taken only while its record still leads to what the session works on', async () => {
      const ask = (subjects: string[] | null, more = {}) => ({
        attemptId: READER,
        source: {
          recordKey: 'part:1',
          captureRevision: '7',
          subjects: async () => subjects && new Set(subjects),
          ...more,
        },
      })
      for (const gone of [ask([OTHER]), ask(null)]) {
        assert.strictEqual(await refused('a', gone), 'ask_source_changed')
      }
      assert.isEmpty(db.items)
      const receipt = await send('a', ask([LOT]))

      // The receipt replays once the record has moved on, but never for another record or revision.
      assert.deepEqual(await send('a', ask(null)), receipt)
      for (const more of [{ recordKey: 'part:2' }, { captureRevision: '8' }]) {
        assert.strictEqual(await refused('a', ask([LOT], more)), 'idempotency_conflict')
      }
      assert.strictEqual(await refused('a', { attemptId: READER }), 'idempotency_conflict')
      assert.lengthOf(db.items, 1)
    })

    test('an item the contract refuses is never stored', async () => {
      const invalid = await send('a', { payload: { text: '' } }).catch((error: unknown) => error)
      assert.instanceOf(invalid, Error)
      assert.isEmpty(db.items)
    })
  })

  describe('whether a session can be written to', () => {
    const refusal = (attempt?: string, archived = false) =>
      inboxRefusal(client, LINEAGE, attempt, archived)

    test('an archived batch takes nothing new', async () => {
      assert.isNull(await refusal(READER))
      assert.strictEqual(await refusal(READER, true), 'batch_archived')
      assert.strictEqual(await refusal(undefined, true), 'batch_archived')
    })

    test('a session that was ended takes nothing new, before its turn settles too', async () => {
      for (const ended of [
        { attemptState: 'cancelled' },
        { attemptState: 'superseded' },
        { sessionState: 'cancelling' },
      ]) {
        db.member = member(ended)
        assert.strictEqual(await refusal(READER), 'session_not_reading', JSON.stringify(ended))
      }
      for (const open of [
        { attemptState: 'ready', sessionState: 'finished' },
        { attemptState: 'failed', sessionState: 'failed' },
        { attemptState: 'interrupted', sessionState: 'interrupted' },
      ]) {
        db.member = member(open)
        assert.isNull(await refusal(READER), JSON.stringify(open))
      }
    })

    test('a group’s session reads a lot only while the lot is active and Match doesn’t hold it', async () => {
      db.member = member({ grouped: true })
      assert.isNull(await refusal(READER))
      for (const left of [
        member({ grouped: true, held: true }),
        member({ grouped: true, membership: 'released' }),
        undefined,
      ]) {
        db.member = left
        assert.strictEqual(await refusal(READER), 'session_not_reading')
      }
      assert.isNull(await refusal(), 'an item for whichever session holds the lot')
    })
  })

  describe('reading and acknowledging', () => {
    const fill = async (count: number, more: Partial<InboxSubmission> = {}) => {
      for (let index = 1; index <= count; index += 1) {
        await send(`item ${index}`, more)
      }
    }

    test('a lost reply is given again until a later read passes it', async () => {
      await fill(3)
      assert.deepEqual(await read(0n), ['1', '2', '3'])
      assert.deepEqual(await read(0n), ['1', '2', '3'])
      assert.deepEqual(await read(2n), ['3'])
      assert.strictEqual(await pendingSessionInbox(client, LINEAGE, READER), 1)
    })

    test('a page is bounded, and what it gives is recorded as given', async () => {
      await fill(INBOX_READ_LIMIT + 1, { attemptId: READER })
      assert.lengthOf(await read(0n), INBOX_READ_LIMIT)
      assert.lengthOf(db.released, INBOX_READ_LIMIT)
      assert.deepEqual(await read(BigInt(INBOX_READ_LIMIT)), [String(INBOX_READ_LIMIT + 1)])
    })

    test('a message for one session is not given to another', async () => {
      await send('a', { attemptId: OTHER })
      await send('b')
      assert.deepEqual(await read(0n), ['2'])
      assert.deepEqual(await read(0n, OTHER), ['1', '2'])
    })

    test('the cursor never moves back or past the newest item', async () => {
      await fill(3)
      const acknowledge = (upTo: bigint) => acknowledgeSessionInbox(client, LINEAGE, READER, upTo)
      assert.strictEqual(await acknowledge(0n), 'unchanged')
      assert.strictEqual(await acknowledge(2n), 'cursor')
      assert.strictEqual(await acknowledge(1n), 'unchanged')
      assert.strictEqual(await acknowledge(99n), 'cursor')
      assert.strictEqual(db.cursor, 3n)
      // Each interval starts where the last one ended, so an item keeps one read time.
      assert.deepEqual(
        db.acks.map(({ fromSeq, toSeq }) => [fromSeq, toSeq]),
        [
          [0n, 2n],
          [2n, 3n],
        ],
      )
    })

    test('an acknowledgement says when it also applied a mode', async () => {
      await fill(1)
      db.modes = true
      assert.strictEqual(await acknowledgeSessionInbox(client, LINEAGE, READER, 1n), 'modes')
    })

    test('open pages are told once that a message was given, and not of other items', async () => {
      await send('for anyone')
      const sent = db.events
      await read(0n)
      assert.strictEqual(db.events, sent)
      await send('a', { attemptId: READER })
      const before = db.events
      await read(0n)
      await read(0n)
      assert.strictEqual(db.events, before + 1)
    })

    test('nothing given records no release', async () => {
      await releaseInboxItems(client, [])
      assert.isEmpty(db.released)
    })
  })

  describe('a revision about evidence since removed', () => {
    const [KEPT, GONE, ALSO_GONE] = [testId('4', 1), testId('4', 2), testId('4', 3)]
    const ALSO_KEPT = testId('4', 4)
    const EVIDENCE = testId('e', 1)
    const removal = { kind: 'evidence', evidence_id: EVIDENCE, removed: true }
    const corrected = (id: string): RevisionChangeDto => ({
      kind: 'reading_in_brief',
      observation_id: id,
      revision: '3',
    })
    const field: RevisionChangeDto = {
      kind: 'field',
      subject_id: null,
      field: 'quantity',
      from: '10',
      to: '12',
    }

    const revision = (changes: RevisionChangeDto[]) => ({
      schema_version: 'bench-intake-revision/2',
      changes,
    })
    const given = async (changes: RevisionChangeDto[]) =>
      ((await deliverablePayload(client, 'revision', revision(changes))) as { changes: unknown[] })
        .changes

    beforeEach(() => {
      db.removed = [GONE, ALSO_GONE].map((id) => ({ id, evidence_id: EVIDENCE }))
    })

    test('names the removal once, in place of what the photo showed', async () => {
      assert.deepEqual(
        await given([field, corrected(GONE), corrected(KEPT), corrected(ALSO_GONE)]),
        [field, removal, corrected(KEPT)],
      )
    })

    test('a same-item mark is withheld when either photo is gone', async () => {
      const mark = (id: string, from: string | null, to: string | null): RevisionChangeDto => ({
        kind: 'same_item',
        observation_id: id,
        same_as_from: from,
        same_as_to: to,
      })
      assert.deepEqual(await given([mark(KEPT, null, GONE)]), [removal])
      assert.deepEqual(await given([mark(KEPT, GONE, null)]), [removal])
      assert.deepEqual(await given([mark(GONE, null, KEPT)]), [removal])
      const unmarked = mark(KEPT, ALSO_KEPT, null)
      assert.deepEqual(await given([unmarked]), [unmarked])
    })

    test('any other payload is given as stored', async () => {
      const untouched = revision([field, corrected(KEPT)])
      assert.strictEqual(await deliverablePayload(client, 'revision', untouched), untouched)
      const message = { text: 'Hello' }
      assert.strictEqual(await deliverablePayload(client, 'chat', message), message)
    })
  })
})
