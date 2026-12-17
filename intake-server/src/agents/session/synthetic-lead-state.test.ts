import { assert, expect, test, describe } from 'vitest'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  LeadCheckpoint,
  applyLeadEvent,
  decodeCheckpoint,
  encodeCheckpoint,
  savedAtOnce,
  type LeadEvent,
  type LeadState,
} from '#/agents/session/synthetic-lead-state.ts'

describe('synthetic-lead-state', () => {
  const OPENING = { revision: '1', originals: ['v1', 'v2'] }

  const recorded = (id: string, extra: Record<string, unknown> = {}) => ({
    id,
    marking: 'LED 0603 red',
    key: 'led 0603 red',
    quantity: '5',
    revision: '2',
    evidenceId: 'e1',
    readFrom: 'LED 0603 red ×5',
    fromNote: true,
    ...extra,
  })

  /** A checkpoint as today's lead writes it, with an observation in each state. */
  const TODAY = {
    revision: '9',
    lots: { 'led 0603 red': 'lot1' },
    observations: {
      'v1#0': recorded('o1', { lotId: 'lot1', published: true }),
      'v1#1': null,
      'v2#0': recorded('o2', { lotId: 'lot1' }),
      'v2#1': recorded('o3', { unformed: true, operatorEdited: true }),
      'v2#2': recorded('o4'),
    },
    examined: ['v1', 'v2'],
    pending: ['lot1'],
    identityPublished: ['lot1@2@o1@n1:abc'],
    items: { v1: [{ marking: 'LED 0603 red', quantity: '5' }, { marking: 'Bad part' }] },
    itemTexts: { v1: 'LED 0603 red ×5; Bad part' },
    itemFromNote: { v1: true },
    estimateSent: { lot1: { from: 'o1', key: 'lot1@2@o1@n1:abc' } },
    selectedFrom: { lot1: 'o1' },
    proposalLots: { p1: 'lot1' },
  }

  const today = (): LeadState => decodeCheckpoint(structuredClone(TODAY), OPENING)

  const statusOf = (state: LeadState, at: string) => state.observations[at]?.status

  test("today's checkpoint decodes each observation's flags to one status", () => {
    const state = today()
    assert.deepEqual(statusOf(state, 'v1#0'), { kind: 'settled', lotId: 'lot1' })
    assert.strictEqual(state.observations['v1#1'], null)
    assert.deepEqual(statusOf(state, 'v2#0'), { kind: 'placed', lotId: 'lot1' })
    assert.deepEqual(statusOf(state, 'v2#1'), { kind: 'unformed' })
    assert.deepEqual(statusOf(state, 'v2#2'), { kind: 'recorded' })
    assert.strictEqual(state.observations['v2#1']?.operatorEdited, true)
    assert.strictEqual(state.observations['v2#2']?.operatorEdited, false)
  })

  test("today's checkpoint encodes back to the same file", () => {
    assert.deepEqual(encodeCheckpoint(today()), TODAY)
  })

  test('a missing checkpoint starts afresh at the opening revision, with no photo examined', () => {
    assert.deepEqual(encodeCheckpoint(decodeCheckpoint(undefined, OPENING)), {
      revision: '1',
      lots: {},
      observations: {},
      examined: [],
      pending: [],
      identityPublished: [],
      items: {},
      itemTexts: {},
      itemFromNote: {},
      estimateSent: {},
      selectedFrom: {},
      proposalLots: {},
    })
  })

  test('a checkpoint from before photos were tracked takes the sealed photos as examined', () => {
    const { examined: _examined, ...older } = structuredClone(TODAY)
    assert.deepEqual(decodeCheckpoint(older, OPENING).examined, ['v1', 'v2'])
  })

  test('a checkpoint from before the newer maps gets each of them empty', () => {
    const state = decodeCheckpoint({ revision: '4', lots: { a: 'lot1' } }, OPENING)
    const encoded = encodeCheckpoint(state)
    assert.deepEqual(encoded, {
      revision: '4',
      lots: { a: 'lot1' },
      observations: {},
      examined: ['v1', 'v2'],
      pending: [],
      identityPublished: [],
      items: {},
      itemTexts: {},
      itemFromNote: {},
      estimateSent: {},
      selectedFrom: {},
      proposalLots: {},
    })
  })

  test("an earlier release's estimate marks become sent estimates with no key, and are dropped", () => {
    const { estimateSent: _sent, ...older } = structuredClone(TODAY)
    const encoded = encodeCheckpoint(
      decodeCheckpoint(
        { ...older, estimateFrom: { lot1: 'o1' }, estimateDue: ['lot1'], estimatePending: {} },
        OPENING,
      ),
    )
    assert.deepEqual(encoded.estimateSent, { lot1: { from: 'o1', key: '' } })
    for (const field of ['estimateFrom', 'estimateDue', 'estimatePending']) {
      assert.strictEqual(field in encoded, false, field)
    }
  })

  test('sent estimates are kept over an earlier release estimateFrom, which is still dropped', () => {
    const encoded = encodeCheckpoint(
      decodeCheckpoint({ ...structuredClone(TODAY), estimateFrom: { lot1: 'o9' } }, OPENING),
    )
    assert.deepEqual(encoded.estimateSent, TODAY.estimateSent)
    assert.strictEqual('estimateFrom' in encoded, false)
  })

  test('a count the quantity contract refuses is dropped from items and observations', () => {
    const older = structuredClone(TODAY)
    older.items.v1[0].quantity = '05'
    older.observations['v1#0']!.quantity = '0'
    const state = decodeCheckpoint(older, OPENING)
    assert.strictEqual('quantity' in state.items.v1[0], false)
    assert.strictEqual('quantity' in state.observations['v1#0']!, false)
    assert.strictEqual(state.observations['v2#0']?.quantity, '5')
  })

  test('older reading and identity forms are kept as they were, and unknown fields pass through', () => {
    const older = structuredClone(TODAY) as Record<string, unknown> & typeof TODAY
    delete (older.observations['v2#0'] as Record<string, unknown>).readFrom
    delete (older.observations['v2#0'] as Record<string, unknown>).fromNote
    older.identityPublished = ['lot1@2']
    older.laterField = { kept: true }
    ;(older.observations['v2#2'] as Record<string, unknown>).laterFlag = 1
    const encoded = encodeCheckpoint(decodeCheckpoint(structuredClone(older), OPENING))
    assert.deepEqual(encoded, older)
  })

  /** Applies `events` to today's checkpoint and returns the state. */
  function after(...events: LeadEvent[]) {
    const state = today()
    for (const event of events) {
      applyLeadEvent(state, event)
    }
    return state
  }

  test('revisionSeen and lotForgotten change only the revision and the marking cache', () => {
    assert.strictEqual(after({ kind: 'revisionSeen', revision: '12' }).revision, '12')
    assert.deepEqual(after({ kind: 'lotForgotten', key: 'led 0603 red' }).lots, {})
  })

  test('itemsRead keeps the items, text and source of a photo version', () => {
    const state = after({
      kind: 'itemsRead',
      versionId: 'v3',
      items: [{ marking: 'Crystal' }],
      text: 'Crystal',
      fromNote: false,
    })
    assert.deepEqual(state.items.v3, [{ marking: 'Crystal' }])
    assert.strictEqual(state.itemTexts.v3, 'Crystal')
    assert.strictEqual(state.itemFromNote.v3, false)
  })

  test('observationRefused and observationRecorded fill an empty slot', () => {
    const state = after(
      { kind: 'observationRefused', at: 'v3#0' },
      { kind: 'observationRecorded', at: 'v3#1', observation: recorded('o9') },
    )
    assert.strictEqual(state.observations['v3#0'], null)
    assert.deepEqual(statusOf(state, 'v3#1'), { kind: 'recorded' })
    assert.strictEqual(state.observations['v3#1']?.operatorEdited, false)
  })

  test('operatorEditSeen marks each status it reaches, and leaves the status', () => {
    const state = after({ kind: 'operatorEditSeen', ats: ['v1#0', 'v2#0', 'v2#2'] })
    for (const at of ['v1#0', 'v2#0', 'v2#2']) {
      assert.strictEqual(state.observations[at]?.operatorEdited, true, at)
    }
    assert.deepEqual(statusOf(state, 'v1#0'), { kind: 'settled', lotId: 'lot1' })
    assert.deepEqual(statusOf(state, 'v2#2'), { kind: 'recorded' })
  })

  test('groupPlaced places recorded readings, caches the lot and makes it pending once', () => {
    const state = after(
      { kind: 'groupPlaced', key: 'crystal', lotId: 'lot2', ats: ['v2#2'] },
      { kind: 'groupPlaced', key: 'crystal', lotId: 'lot2', ats: ['v2#2'] },
    )
    assert.deepEqual(statusOf(state, 'v2#2'), { kind: 'placed', lotId: 'lot2' })
    assert.strictEqual(state.lots.crystal, 'lot2')
    assert.deepEqual(state.pending, ['lot1', 'lot2'])
  })

  test('groupUnformed leaves a recorded reading out of every lot', () => {
    assert.deepEqual(statusOf(after({ kind: 'groupUnformed', ats: ['v2#2'] }), 'v2#2'), {
      kind: 'unformed',
    })
  })

  test('photosExamined replaces the examined list, and noticesApplied changes nothing', () => {
    assert.deepEqual(after({ kind: 'photosExamined', versionIds: ['v2', 'v1', 'v3'] }).examined, [
      'v2',
      'v1',
      'v3',
    ])
    assert.deepEqual(encodeCheckpoint(after({ kind: 'noticesApplied' })), TODAY)
  })

  test('lotRequeued makes a lot pending once; proposalStale forgets its identity too', () => {
    assert.deepEqual(after({ kind: 'lotRequeued', lotId: 'lot1' }).pending, ['lot1'])
    assert.deepEqual(after({ kind: 'lotRequeued', lotId: 'lot2' }).pending, ['lot1', 'lot2'])
    const stale = after(
      { kind: 'lotSettled', lotId: 'lot1', hidden: [], held: false },
      {
        kind: 'proposalStale',
        lotId: 'lot1',
      },
    )
    assert.deepEqual(stale.identityPublished, [])
    assert.deepEqual(stale.pending, ['lot1'])
    assert.deepEqual(stale.proposalLots, TODAY.proposalLots)
  })

  test('lotSettled settles placed readings and leaves the lot pending only for hidden or held', () => {
    const settled = after({ kind: 'lotSettled', lotId: 'lot1', hidden: [], held: false })
    assert.deepEqual(statusOf(settled, 'v2#0'), { kind: 'settled', lotId: 'lot1' })
    assert.deepEqual(settled.pending, [])
    // The settled lot keeps its stated identity.
    assert.deepEqual(settled.identityPublished, TODAY.identityPublished)

    const hidden = after({ kind: 'lotSettled', lotId: 'lot1', hidden: ['v2#0'], held: false })
    assert.deepEqual(statusOf(hidden, 'v2#0'), { kind: 'placed', lotId: 'lot1' })
    assert.deepEqual(hidden.pending, ['lot1'])

    const held = after({ kind: 'lotSettled', lotId: 'lot1', hidden: [], held: true })
    assert.deepEqual(statusOf(held, 'v2#0'), { kind: 'settled', lotId: 'lot1' })
    assert.deepEqual(held.pending, ['lot1'])
  })

  test('lotDropped settles the lot in full and clears its identity, proposal, estimate and selection', () => {
    const state = after({ kind: 'lotDropped', lotId: 'lot1' })
    assert.deepEqual(statusOf(state, 'v2#0'), { kind: 'settled', lotId: 'lot1' })
    assert.deepEqual(state.pending, [])
    assert.deepEqual(state.identityPublished, [])
    assert.deepEqual(state.proposalLots, {})
    assert.deepEqual(state.estimateSent, {})
    assert.deepEqual(state.selectedFrom, {})
  })

  test('identityForgotten and estimateWithdrawn each clear one thing', () => {
    const forgotten = after({ kind: 'identityForgotten', lotId: 'lot1' })
    assert.deepEqual(forgotten.identityPublished, [])
    assert.deepEqual(forgotten.estimateSent, TODAY.estimateSent)
    const withdrawn = after({ kind: 'estimateWithdrawn', lotId: 'lot1' })
    assert.deepEqual(withdrawn.estimateSent, {})
    assert.deepEqual(withdrawn.identityPublished, TODAY.identityPublished)
  })

  test('proposalOwned maps only the lot current proposal, and a missing id only unmaps', () => {
    assert.deepEqual(
      after({ kind: 'proposalOwned', lotId: 'lot1', proposalId: 'p2' }).proposalLots,
      {
        p2: 'lot1',
      },
    )
    assert.deepEqual(after({ kind: 'proposalOwned', lotId: 'lot1' }).proposalLots, {})
  })

  test('identityStated replaces the lot key and selection and settles nothing', () => {
    const state = after({
      kind: 'identityStated',
      lotId: 'lot1',
      key: 'lot1@3@o1,o2@n1:abc',
      selectedFrom: 'o1,o2',
    })
    assert.deepEqual(state.identityPublished, ['lot1@3@o1,o2@n1:abc'])
    assert.strictEqual(state.selectedFrom.lot1, 'o1,o2')
    assert.deepEqual(statusOf(state, 'v2#0'), { kind: 'placed', lotId: 'lot1' })
    assert.deepEqual(state.pending, ['lot1'])
  })

  test('identityPublished owns the proposal, replaces the key and selection, and settles the lot', () => {
    const state = after({
      kind: 'identityPublished',
      lotId: 'lot1',
      proposalId: 'p2',
      key: 'lot1@3@o1,o2@n1:abc',
      selectedFrom: 'o1,o2',
      hidden: [],
    })
    assert.deepEqual(state.proposalLots, { p2: 'lot1' })
    assert.deepEqual(state.identityPublished, ['lot1@3@o1,o2@n1:abc'])
    assert.strictEqual(state.selectedFrom.lot1, 'o1,o2')
    assert.deepEqual(statusOf(state, 'v2#0'), { kind: 'settled', lotId: 'lot1' })
    assert.deepEqual(state.pending, [])
  })

  test('estimateSent records the reading and key of the lot estimate', () => {
    assert.deepEqual(
      after({ kind: 'estimateSent', lotId: 'lot1', from: 'o2', key: 'lot1@3@o2@n1:abc' })
        .estimateSent,
      { lot1: { from: 'o2', key: 'lot1@3@o2@n1:abc' } },
    )
  })

  test('each event is saved at once or with the next save, as the lead saves it today', () => {
    const later = ['revisionSeen', 'lotForgotten', 'lotRequeued', 'proposalStale', 'proposalOwned']
    const kinds: LeadEvent['kind'][] = [
      'revisionSeen',
      'itemsRead',
      'observationRefused',
      'observationRecorded',
      'operatorEditSeen',
      'groupPlaced',
      'groupUnformed',
      'lotForgotten',
      'photosExamined',
      'lotRequeued',
      'proposalStale',
      'noticesApplied',
      'lotSettled',
      'lotDropped',
      'identityForgotten',
      'estimateWithdrawn',
      'proposalOwned',
      'identityStated',
      'identityPublished',
      'estimateSent',
    ]
    for (const kind of kinds) {
      assert.strictEqual(savedAtOnce(kind), !later.includes(kind) && kind !== 'estimateSent', kind)
    }
  })

  async function withCwd(run: (cwd: string) => Promise<void>) {
    const cwd = await mkdtemp(join(tmpdir(), 'synthetic-lead-state-'))
    try {
      await run(cwd)
    } finally {
      await rm(cwd, { recursive: true, force: true })
    }
  }

  test('the store writes once per apply that holds an event saved at once, and only then', async () => {
    await withCwd(async (cwd) => {
      const path = join(cwd, 'synthetic-lead.json')
      await writeFile(path, JSON.stringify(TODAY))
      const store = await LeadCheckpoint.load(path, OPENING)
      await store.apply({ kind: 'revisionSeen', revision: '12' })
      assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), TODAY)

      await store.apply(
        { kind: 'identityForgotten', lotId: 'lot1' },
        { kind: 'estimateWithdrawn', lotId: 'lot1' },
      )
      const saved = JSON.parse(await readFile(path, 'utf8')) as typeof TODAY
      assert.strictEqual(saved.revision, '12')
      assert.deepEqual(saved.identityPublished, [])
      assert.deepEqual<Record<string, { from: string; key: string }>>(saved.estimateSent, {})
      // Written beside and renamed over, so no partial file is left.
      assert.deepEqual(await readdir(cwd), ['synthetic-lead.json'])
    })
  })

  test('the store starts afresh only when the checkpoint is missing', async () => {
    await withCwd(async (cwd) => {
      const fresh = await LeadCheckpoint.load(join(cwd, 'synthetic-lead.json'), OPENING)
      assert.deepEqual(fresh.state.examined, [])
      await writeFile(join(cwd, 'unreadable.json'), '{')
      await expect(LeadCheckpoint.load(join(cwd, 'unreadable.json'), OPENING)).rejects.toThrow(
        SyntaxError,
      )
    })
  })
})
