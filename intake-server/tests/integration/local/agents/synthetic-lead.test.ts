import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { SessionInputDto } from '@invimport/contracts'
import { executedTuples, runs, sha256Hex } from '@invimport/test-kit'
import { scopeMediaInputs, BATCH_MEDIA_SCOPE } from '#/media/inputs.ts'
import { syntheticLeadTurn } from '#/agents/session/synthetic-lead.ts'

const batchId = randomUUID()
const evidenceId = randomUUID()
const versionId = randomUUID()
const lotId = randomUUID()

interface Photo {
  evidenceId: string
  versionId: string
  note: string
}

const PHOTO: Photo = { evidenceId, versionId, note: 'LED 0603 red ×5' }

/**
 * An Examine lead input sealing `photos`, each with a note listing its items: `/7` unless `/6` is
 * asked for, which differs here only in its schema version.
 */
// A sealed note keeps its id while its text is unchanged, as each attempt seals it again.
const noteIds = new Map<string, string>()
const noteIdOf = (photo: Photo) => {
  const key = `${photo.evidenceId}:${photo.note}`
  if (!noteIds.has(key)) {
    noteIds.set(key, randomUUID())
  }
  return noteIds.get(key)!
}

// Ids that fix the manifest's photo order, so lots form and reads are taken in a known order.
const pinned = (digit: string, note: string): Photo => ({
  evidenceId: `${digit.repeat(8)}-${digit.repeat(4)}-4${digit.repeat(3)}-8${digit.repeat(3)}-${digit.repeat(11)}1`,
  versionId: `${digit.repeat(8)}-${digit.repeat(4)}-4${digit.repeat(3)}-8${digit.repeat(3)}-${digit.repeat(11)}2`,
  note,
})

function leadInput(photos: Photo[] = [PHOTO], version: 6 | 7 = 7): SessionInputDto {
  const media = scopeMediaInputs(
    {
      batch_id: batchId,
      revision: '1',
      groups: [],
      derivations: [],
      attachments: [],
      evidence: photos.map((photo, index) => ({
        id: photo.evidenceId,
        label: `Photo ${index + 1}`,
        group_id: null,
        linked_subject_ids: [],
        // An empty note is a photo the operator left unannotated.
        note: photo.note
          ? {
              id: noteIdOf(photo),
              version: '1',
              text: photo.note,
              actor_id: randomUUID(),
              created_at: '2026-12-04T00:00:00.000Z',
            }
          : null,
        versions: [
          {
            id: photo.versionId,
            evidence_id: photo.evidenceId,
            kind: 'original',
            digest: 'a'.repeat(64),
            byte_size: '10',
            media_type: 'image/png',
            state: 'ready',
            decoder_build: 'test',
            recipe: null,
            pages: [],
          },
        ],
      })),
    } as unknown as Parameters<typeof scopeMediaInputs>[0],
    BATCH_MEDIA_SCOPE,
  )
  return {
    schema_version: `bench-intake-input/${version}`,
    capture_revision: '1',
    media: { manifest: media.bytes.toString('utf8'), sha256: media.digest.toString('hex') },
  } as unknown as SessionInputDto
}

type Reply = Record<string, unknown>

/** The batch once the lot has formed: one lot at observation set 1. */
/** What the scripted server holds: each lot's members, and each observation's revision. */
interface ServerState {
  members: Map<string, string[]>
  observations: Map<string, string>
  /** Each photo's note as `fetch_evidence` last served it, by evidence id. */
  notes: Map<string, string>
}

/**
 * A scripted read, completed as the server would: a lot entry that lists no members of its own
 * gets the members accepted propose_lot calls placed, and a brief page that lists no observations
 * gets every recorded one at its revision, as does a batch view that lists none. An `exact`
 * page is answered as scripted.
 */
function asServer(reply: Reply, state: ServerState): Reply {
  if (reply.exact) {
    const { exact: _exact, ...scripted } = reply
    return scripted
  }
  const lotIdOf = (lot: Record<string, unknown>) => String(lot.lot_id ?? lot.id)

  const fill = (lot: Record<string, unknown>) => {
    if (lot.kind === 'observation' || 'observation_ids' in lot) {
      return lot
    }
    return { ...lot, observation_ids: [...(state.members.get(lotIdOf(lot)) ?? [])] }
  }

  const brief = reply.brief as { entries: Record<string, unknown>[] } | undefined
  const batch = reply.batch as { lots: Record<string, unknown>[] } | undefined
  if (brief) {
    const listed = brief.entries.some((entry) => entry.kind === 'observation')
    const observations = listed
      ? []
      : [...state.observations].map(([id, revision]) => ({
          kind: 'observation',
          observation: { id, revision, operator_edited: false },
        }))
    // Each photo's current note, under the id a sealed note with that text has, unless listed.
    const noted = new Set(
      brief.entries.filter((entry) => entry.kind === 'note').map((entry) => entry.evidence_id),
    )
    const notes = [...state.notes]
      .filter(([evidenceId]) => !noted.has(evidenceId))
      .map(([evidenceId, text]) => ({
        kind: 'note',
        note_id: noteIdOf({ evidenceId, versionId: '', note: text }),
        evidence_id: evidenceId,
        text_sha256: createHash('sha256').update(text).digest('hex'),
      }))
    return {
      ...reply,
      brief: { ...brief, entries: [...brief.entries.map(fill), ...observations, ...notes] },
    }
  }
  if (batch) {
    const observations =
      (batch as { observations?: unknown[] }).observations ??
      [...state.observations.keys()].map((id) => ({ id, operator_edited: false }))
    return { ...reply, batch: { ...batch, lots: batch.lots.map(fill), observations } }
  }
  return reply
}

const LOT_PAGE: Reply = {
  ok: true,
  brief: {
    revision: '3',
    entries: [{ kind: 'lot', lot_id: lotId, observation_set_version: '1' }],
    next_page_token: null,
  },
}

/** A `/6` batch view: empty, then holding the lot at a set version. */
const batchView = (version?: string): Reply => ({
  ok: true,
  batch: {
    revision: '3',
    lots: version ? [{ id: lotId, observation_set_version: version }] : [],
  },
})

const EMPTY_BATCH: Reply = {
  ok: true,
  brief: { revision: '1', entries: [], next_page_token: null },
}
const TOOL_FAILED: Reply = { ok: false, error: 'tool_failed' }

/**
 * Answers the lead's tools, and its `read_batch` calls in the order given: those before the lot
 * forms from `openingReads`, the rest from `laterBatchReads`. A read beyond either list fails the
 * test, so a retry budget is pinned. `propose` answers from `proposeReplies`, then accepts;
 * `record_observation` likewise from `recordReplies`, where an empty slot accepts. A photo's note
 * comes from `notes` by version, else the default photo's; a version in `labels` has only a label.
 */
function scripted(
  laterBatchReads: Reply[],
  openingReads: Reply[] = [EMPTY_BATCH],
  proposeReplies: Reply[] = [],
  {
    recordReplies = [],
    fetchReplies = [],
    lotReplies = [],
    notes = {},
    labels = {},
  }: {
    recordReplies?: (Reply | undefined)[]
    fetchReplies?: Reply[]
    lotReplies?: Reply[]
    notes?: Record<string, string>
    labels?: Record<string, string>
  } = {},
) {
  const proposals: Record<string, unknown>[] = []
  const batchReads: Record<string, unknown>[] = []
  const tools: string[] = []
  const markings: string[] = []
  const versions: string[] = []
  const lotCalls: Record<string, unknown>[] = []
  const server: ServerState = { members: new Map(), observations: new Map(), notes: new Map() }
  let formed = false
  const call = async (name: string, args: Record<string, unknown>): Promise<Reply> => {
    tools.push(name)
    switch (name) {
      case 'read_batch': {
        batchReads.push(args)
        const reply = formed ? laterBatchReads.shift() : openingReads.shift()
        if (!reply) {
          throw new Error('unexpected read_batch')
        }
        return asServer(reply, server)
      }
      case 'fetch_evidence':
        if (fetchReplies.length) {
          return fetchReplies.shift()!
        }
        if (String(args.version_id) in labels) {
          return {
            ok: true,
            pages: [{ page: 1, width: 100, height: 100 }],
            evidence_label: labels[String(args.version_id)],
          }
        }
        const text = notes[String(args.version_id)] ?? PHOTO.note
        server.notes.set(String(args.evidence_id), text)
        return {
          ok: true,
          pages: [{ page: 1, width: 100, height: 100 }],
          evidence_note: text.trim(),
        }
      case 'record_observation': {
        markings.push(...((args.readings as { markings: string[] }).markings ?? []))
        versions.push(String(args.evidence_version_id))
        const recorded = recordReplies.shift() ?? { ok: true, id: randomUUID(), revision: '2' }
        if (recorded.ok) {
          server.observations.set(String(recorded.id), String(recorded.revision))
        }
        return recorded
      }
      case 'propose_lot': {
        formed = true
        lotCalls.push(args)
        const reply = lotReplies.shift() ?? { ok: true, id: lotId, revision: '3' }
        if (reply.ok && !reply.suggested) {
          const placed = server.members.get(String(reply.id)) ?? []
          server.members.set(String(reply.id), [...placed, ...(args.observation_ids as string[])])
        }
        return reply
      }
      case 'propose': {
        const reply = proposeReplies.shift() ?? { ok: true }
        if (reply.ok) {
          proposals.push(args.proposal as Record<string, unknown>)
        }
        return reply
      }
      default:
        throw new Error(`unexpected tool ${name}`)
    }
  }
  return { call, proposals, batchReads, tools, markings, versions, lotCalls, server }
}

async function withCwd(run: (cwd: string) => Promise<void>) {
  const cwd = await mkdtemp(join(tmpdir(), 'synthetic-lead-'))
  try {
    await run(cwd)
  } finally {
    await rm(cwd, { recursive: true, force: true })
  }
}

test('a batch read the server failed is tried again, so the identity cites its observation set', async () => {
  await withCwd(async (cwd) => {
    const { call, proposals } = scripted([TOOL_FAILED, LOT_PAGE])
    await syntheticLeadTurn(call, leadInput(), cwd, [])
    assert.equal(proposals.length, 1)
    const reliesOn = proposals[0].relies_on as { sources: Record<string, unknown>[] }
    assert.ok(
      reliesOn.sources.some(
        (source) =>
          source.kind === 'observation_set' && source.lot_id === lotId && source.version === '1',
      ),
    )
  })
})

test('a batch read that keeps failing is tried three times, then fails the turn unpublished', async () => {
  await withCwd(async (cwd) => {
    const { call, proposals, batchReads } = scripted([TOOL_FAILED, TOOL_FAILED, TOOL_FAILED])
    await assert.rejects(
      syntheticLeadTurn(call, leadInput(), cwd, []),
      /synthetic_batch_read_failed/,
    )
    // The turn's opening read, then three tries after the lot forms.
    assert.equal(batchReads.length, 4)
    assert.equal(proposals.length, 0)
  })
})

test('an opening batch read that keeps failing fails the turn before examining anything', async () => {
  await withCwd(async (cwd) => {
    const { call, proposals, batchReads } = scripted([], [TOOL_FAILED, TOOL_FAILED, TOOL_FAILED])
    await assert.rejects(
      syntheticLeadTurn(call, leadInput(), cwd, []),
      /synthetic_batch_read_failed/,
    )
    assert.equal(batchReads.length, 3)
    assert.equal(proposals.length, 0)
  })
})

test('a turn that fails after forming its lot leaves it to the next turn, which publishes once', async () => {
  await withCwd(async (cwd) => {
    // Three failed reads end the first turn; the next two turns each open on the formed lot.
    const { call, proposals, tools } = scripted([
      TOOL_FAILED,
      TOOL_FAILED,
      TOOL_FAILED,
      LOT_PAGE,
      LOT_PAGE,
      LOT_PAGE,
    ])
    const writes = () =>
      tools.filter((tool) => tool === 'record_observation' || tool === 'propose_lot').length
    await assert.rejects(
      syntheticLeadTurn(call, leadInput(), cwd, []),
      /synthetic_batch_read_failed/,
    )
    const formed = writes()
    assert.ok(formed > 0)

    await syntheticLeadTurn(call, leadInput(), cwd, [])
    await syntheticLeadTurn(call, leadInput(), cwd, [])

    // The restarted turn examined nothing again and published the identity exactly once.
    assert.equal(writes(), formed)
    assert.equal(proposals.length, 1)
  })
})

test('a notice redelivered after a failed turn is not examined again', async () => {
  await withCwd(async (cwd) => {
    const delivered = randomUUID()
    // A delivered photo's note was not sealed, so its item is read from its label to be cited.
    const { call, proposals, tools } = scripted(
      [LOT_PAGE, LOT_PAGE, TOOL_FAILED, TOOL_FAILED, TOOL_FAILED, LOT_PAGE, LOT_PAGE],
      [EMPTY_BATCH],
      [],
      { labels: { [delivered]: `Photo 2: ${PHOTO.note}` } },
    )
    const writes = () => tools.filter((tool) => tool === 'record_observation').length
    const notice = {
      id: randomUUID(),
      seq: '1',
      kind: 'evidence',
      payload: { evidence_id: randomUUID(), version_id: delivered },
    }
    await syntheticLeadTurn(call, leadInput(), cwd, [])
    await assert.rejects(
      syntheticLeadTurn(call, leadInput(), cwd, [notice]),
      /synthetic_batch_read_failed/,
    )
    const recorded = writes()

    await syntheticLeadTurn(call, leadInput(), cwd, [notice])

    assert.equal(writes(), recorded)
    assert.equal(proposals.length, 2)
  })
})

test('an identity carried from a failed turn is dropped once its lot has gone', async () => {
  await withCwd(async (cwd) => {
    const gone: Reply = { ok: true, brief: { revision: '4', entries: [], next_page_token: null } }
    const { call, proposals, batchReads } = scripted([
      TOOL_FAILED,
      TOOL_FAILED,
      TOOL_FAILED,
      gone,
      gone,
      gone,
    ])
    await assert.rejects(
      syntheticLeadTurn(call, leadInput(), cwd, []),
      /synthetic_batch_read_failed/,
    )

    // The lot was retired meanwhile: the next turn drops its identity, and the one after has none.
    await syntheticLeadTurn(call, leadInput(), cwd, [])
    await syntheticLeadTurn(call, leadInput(), cwd, [])

    assert.equal(proposals.length, 0)
    assert.equal(batchReads.length, 7)
  })
})

test('a notice examined by a failed opening turn is not examined again on retry', async () => {
  await withCwd(async (cwd) => {
    const { call, proposals, tools } = scripted([
      TOOL_FAILED,
      TOOL_FAILED,
      TOOL_FAILED,
      LOT_PAGE,
      LOT_PAGE,
    ])
    const recorded = () => tools.filter((tool) => tool === 'record_observation').length
    // A photo added after the input was sealed.
    const notice = {
      id: randomUUID(),
      seq: '1',
      kind: 'evidence',
      payload: { evidence_id: randomUUID(), version_id: randomUUID() },
    }
    await assert.rejects(
      syntheticLeadTurn(call, leadInput(), cwd, [notice]),
      /synthetic_batch_read_failed/,
    )
    const opening = recorded()

    await syntheticLeadTurn(call, leadInput(), cwd, [notice])

    assert.equal(opening, 2)
    assert.equal(recorded(), opening)
    assert.equal(proposals.length, 1)
  })
})

test('a carried identity the server failed to take stays pending for a later turn', async () => {
  await withCwd(async (cwd) => {
    const { call, proposals } = scripted(
      [TOOL_FAILED, TOOL_FAILED, TOOL_FAILED, LOT_PAGE, LOT_PAGE, LOT_PAGE, LOT_PAGE],
      [EMPTY_BATCH],
      [TOOL_FAILED],
    )
    await assert.rejects(
      syntheticLeadTurn(call, leadInput(), cwd, []),
      /synthetic_batch_read_failed/,
    )
    // The resumed turn's publication fails on the server, which may pass, so the turn fails.
    await assert.rejects(
      syntheticLeadTurn(call, leadInput(), cwd, []),
      /synthetic_identity_refused/,
    )

    await syntheticLeadTurn(call, leadInput(), cwd, [])

    assert.equal(proposals.length, 1)
  })
})

test('a photo sealed after a failed turn is examined when the attempt is replaced', async () => {
  await withCwd(async (cwd) => {
    const later: Photo = { evidenceId: randomUUID(), versionId: randomUUID(), note: 'LED 0603 red' }
    const { call, proposals, tools } = scripted([
      TOOL_FAILED,
      TOOL_FAILED,
      TOOL_FAILED,
      LOT_PAGE,
      LOT_PAGE,
    ])
    const recorded = () => tools.filter((tool) => tool === 'record_observation').length
    await assert.rejects(
      syntheticLeadTurn(call, leadInput(), cwd, []),
      /synthetic_batch_read_failed/,
    )

    // Start fresh seals every ready photo, including one that has had no notice.
    await syntheticLeadTurn(call, leadInput([PHOTO, later]), cwd, [])

    assert.equal(recorded(), 2)
    assert.equal(proposals.length, 1)
  })
})

test('an item whose recording failed is recorded on a later turn, and no other twice', async () => {
  await withCwd(async (cwd) => {
    const notice = (version: string) => ({
      id: randomUUID(),
      seq: '1',
      kind: 'evidence',
      payload: { evidence_id: randomUUID(), version_id: version },
    })
    const [first, second] = [notice(randomUUID()), notice(randomUUID())]
    const { call, proposals, tools } = scripted(
      [LOT_PAGE, LOT_PAGE, TOOL_FAILED, TOOL_FAILED, TOOL_FAILED, LOT_PAGE, LOT_PAGE],
      [EMPTY_BATCH],
      [],
      // The opening photo records; the first notice's item fails on the server. Delivered photos
      // are read from their labels, since their notes were not sealed.
      {
        recordReplies: [undefined, TOOL_FAILED],
        labels: Object.fromEntries(
          [first, second].map((item) => [item.payload.version_id, `Photo: ${PHOTO.note}`]),
        ),
      },
    )
    const recorded = () => tools.filter((tool) => tool === 'record_observation').length
    await syntheticLeadTurn(call, leadInput(), cwd, [])
    await assert.rejects(
      syntheticLeadTurn(call, leadInput(), cwd, [first, second]),
      /synthetic_batch_read_failed/,
    )
    const before = recorded()

    await syntheticLeadTurn(call, leadInput(), cwd, [first, second])

    // Only the failed item is recorded again. The new identity replaces the first, so it cites
    // the opening photo's item and both notices'.
    assert.equal(recorded(), before + 1)
    assert.equal(proposals.length, 2)
    const markings = proposals[1].markings as unknown[]
    assert.equal(markings.length, 3)
  })
})

test('a later photo without a count keeps the count a failed turn left unpublished', async () => {
  await withCwd(async (cwd) => {
    const counted: Photo = { evidenceId, versionId, note: 'LED 0603 red ×500' }
    const plain = { evidenceId: randomUUID(), versionId: randomUUID() }
    const { call, proposals } = scripted(
      [TOOL_FAILED, TOOL_FAILED, TOOL_FAILED, LOT_PAGE, LOT_PAGE],
      [EMPTY_BATCH],
      [],
      { notes: { [versionId]: counted.note, [plain.versionId]: 'LED 0603 red' } },
    )
    await assert.rejects(
      syntheticLeadTurn(call, leadInput([counted]), cwd, []),
      /synthetic_batch_read_failed/,
    )

    await syntheticLeadTurn(call, leadInput([counted]), cwd, [
      {
        id: randomUUID(),
        seq: '1',
        kind: 'evidence',
        payload: { evidence_id: plain.evidenceId, version_id: plain.versionId },
      },
    ])

    assert.equal(proposals.length, 1)
    assert.deepEqual((proposals[0].quantity as { value: string }).value, '500')
  })
})

test('a notice whose photo the server failed to fetch fails the turn, so it comes again', async () => {
  await withCwd(async (cwd) => {
    const notice = {
      id: randomUUID(),
      seq: '1',
      kind: 'evidence',
      payload: { evidence_id: randomUUID(), version_id: randomUUID() },
    }
    // The opening photo fetches; the notice's photo fails on the server once.
    const opening = {
      ok: true,
      pages: [{ page: 1, width: 100, height: 100 }],
      evidence_note: PHOTO.note,
    }
    const { call, tools } = scripted([LOT_PAGE, LOT_PAGE, LOT_PAGE, LOT_PAGE], [EMPTY_BATCH], [], {
      fetchReplies: [opening, TOOL_FAILED],
    })
    const recorded = () => tools.filter((tool) => tool === 'record_observation').length
    await syntheticLeadTurn(call, leadInput(), cwd, [])
    await assert.rejects(
      syntheticLeadTurn(call, leadInput(), cwd, [notice]),
      /synthetic_examination_incomplete/,
    )
    const before = recorded()

    await syntheticLeadTurn(call, leadInput(), cwd, [notice])

    assert.equal(recorded(), before + 1)
  })
})

test('an item list is kept as first read, so a note edited before a retry cannot shift it', async () => {
  await withCwd(async (cwd) => {
    const photo = { evidenceId: randomUUID(), versionId: randomUUID() }
    const notice = {
      id: randomUUID(),
      seq: '1',
      kind: 'evidence',
      payload: { evidence_id: photo.evidenceId, version_id: photo.versionId },
    }
    const notes: Record<string, string> = { [photo.versionId]: 'LED 0603 red; 16 MHz crystal' }
    const { call, markings } = scripted(
      [LOT_PAGE, LOT_PAGE, LOT_PAGE, LOT_PAGE, LOT_PAGE],
      [EMPTY_BATCH],
      [],
      // The opening photo records, then the notice's first item; its second fails on the server.
      { recordReplies: [undefined, undefined, TOOL_FAILED], notes },
    )
    await syntheticLeadTurn(call, leadInput(), cwd, [])
    await assert.rejects(
      syntheticLeadTurn(call, leadInput(), cwd, [notice]),
      /synthetic_examination_incomplete/,
    )
    notes[photo.versionId] = '16 MHz crystal; LED 0603 red'
    markings.length = 0

    await syntheticLeadTurn(call, leadInput(), cwd, [notice])

    assert.deepEqual(markings, ['16 MHz crystal'])
  })
})

for (const [moved, expected] of [
  [false, 2],
  [true, 3],
] as const) {
  test(`a /6 estimate retried ${moved ? 'after the lot moved on restates' : 'on the same set keeps'} its identity`, async () => {
    await withCwd(async (cwd) => {
      // The identity publishes and the estimate fails on the server; the retry sees the lot
      // unchanged, or with another observation in its set.
      const { call, proposals } = scripted(
        [
          batchView('1'),
          batchView('1'),
          batchView('1'),
          batchView(moved ? '2' : '1'),
          batchView(moved ? '2' : '1'),
        ],
        // The second read plans the counted lot.
        [batchView(), batchView()],
        [{ ok: true }, TOOL_FAILED],
      )
      await assert.rejects(
        syntheticLeadTurn(call, leadInput([PHOTO], 6), cwd, []),
        /synthetic_estimate_refused/,
      )

      await syntheticLeadTurn(call, leadInput([PHOTO], 6), cwd, [])

      assert.equal(proposals.length, expected)
      assert.equal(proposals.filter((proposal) => 'quantity' in proposal).length, 1)
    })
  })
}

test('a notice delivered to an opening turn whose first read failed is examined on retry', async () => {
  await withCwd(async (cwd) => {
    const version = randomUUID()
    const notice = {
      id: randomUUID(),
      seq: '1',
      kind: 'evidence',
      payload: { evidence_id: randomUUID(), version_id: version },
    }
    const { call, versions } = scripted(
      [LOT_PAGE],
      [TOOL_FAILED, TOOL_FAILED, TOOL_FAILED, EMPTY_BATCH],
    )
    await assert.rejects(
      syntheticLeadTurn(call, leadInput(), cwd, [notice]),
      /synthetic_batch_read_failed/,
    )

    await syntheticLeadTurn(call, leadInput(), cwd, [notice])

    assert.deepEqual(versions, [versionId, version])
  })
})

test('an unreadable checkpoint fails the turn instead of starting afresh', async () => {
  await withCwd(async (cwd) => {
    const { call, tools } = scripted([LOT_PAGE])
    await syntheticLeadTurn(call, leadInput(), cwd, [])
    await writeFile(join(cwd, 'synthetic-lead.json'), '{"revision":')
    const before = tools.length

    await assert.rejects(syntheticLeadTurn(call, leadInput(), cwd, []), SyntaxError)

    assert.equal(tools.length, before)
  })
})

/** The lead's checkpoint as it was last written. */
async function saved(cwd: string) {
  return JSON.parse(await readFile(join(cwd, 'synthetic-lead.json'), 'utf8')) as {
    examined: string[]
    pending: string[]
    identityPublished: string[]
  }
}

/**
 * A `stale` propose_lot reply, as the server gives it: with the row that changed since the base
 * revision (`capture/evidence-observations.ts` `proposeLot`, `conflictsFor`).
 */
const STALE: Reply = {
  ok: false,
  error: 'stale',
  revision: '5',
  conflicts: [
    {
      kind: 'observation',
      id: '00000000-0000-4000-8000-0000000000c5',
      reason: 'changed',
      revision: '5',
      lot_id: null,
      operator_edited: false,
    },
  ],
}

/** A brief page at `revision` listing `entries`. */
const page = (revision: string, entries: Record<string, unknown>[] = []): Reply => ({
  ok: true,
  brief: { revision, entries, next_page_token: null },
})

test('a stale lot proposal is planned again on a fresh read within the turn', async () => {
  await withCwd(async (cwd) => {
    const { call, proposals, lotCalls } = scripted([page('6'), LOT_PAGE], [EMPTY_BATCH], [], {
      lotReplies: [STALE],
    })

    await syntheticLeadTurn(call, leadInput(), cwd, [])

    assert.equal(lotCalls.length, 2)
    assert.equal(lotCalls[1].base_revision, '6')
    assert.equal(proposals.length, 1)
  })
})

test('a stale proposal to extend a lot Review retired forms a new lot instead', async () => {
  await withCwd(async (cwd) => {
    const later = { evidenceId: randomUUID(), versionId: randomUUID() }
    const retired = page('6', [
      { kind: 'lot', lot_id: lotId, observation_set_version: '1', retired: true },
    ])
    const replacement = randomUUID()
    const replaced = page('7', [
      { kind: 'lot', lot_id: lotId, observation_set_version: '1', retired: true },
      { kind: 'lot', lot_id: replacement, observation_set_version: '1' },
    ])
    const { call, lotCalls, proposals } = scripted(
      [LOT_PAGE, LOT_PAGE, retired, replaced],
      [EMPTY_BATCH],
      [],
      {
        lotReplies: [
          { ok: true, id: lotId, revision: '3' },
          STALE,
          { ok: true, id: replacement, revision: '7' },
        ],
        labels: { [later.versionId]: 'Photo 2: LED 0603 red' },
      },
    )
    await syntheticLeadTurn(call, leadInput(), cwd, [])

    await syntheticLeadTurn(call, leadInput(), cwd, [
      {
        id: randomUUID(),
        seq: '1',
        kind: 'evidence',
        payload: { evidence_id: later.evidenceId, version_id: later.versionId },
      },
    ])

    assert.equal(lotCalls[1].lot_id, lotId)
    assert.equal(lotCalls[2].lot_id, undefined)
    assert.equal(lotCalls[2].label, 'led 0603 red')
    assert.equal(proposals.length, 2)
    assert.equal(proposals[1].subject_id, replacement)
  })
})

test('a lot proposal still stale after the budget is left for a later turn', async () => {
  await withCwd(async (cwd) => {
    const { call, proposals, lotCalls, tools } = scripted(
      [EMPTY_BATCH, EMPTY_BATCH, EMPTY_BATCH, LOT_PAGE],
      [EMPTY_BATCH],
      [],
      { lotReplies: [STALE, STALE, STALE] },
    )
    const recorded = () => tools.filter((tool) => tool === 'record_observation').length
    await assert.rejects(
      syntheticLeadTurn(call, leadInput(), cwd, []),
      /synthetic_examination_incomplete/,
    )
    assert.equal(lotCalls.length, 3)
    assert.deepEqual((await saved(cwd)).examined, [])

    await syntheticLeadTurn(call, leadInput(), cwd, [])

    assert.equal(recorded(), 1)
    assert.deepEqual(lotCalls[3].observation_ids, lotCalls[0].observation_ids)
    assert.equal(proposals.length, 1)
  })
})

test('a lot proposal Review only took as a suggestion publishes no identity', async () => {
  await withCwd(async (cwd) => {
    const { call, proposals } = scripted([LOT_PAGE], [EMPTY_BATCH], [], {
      lotReplies: [{ ok: true, id: lotId, revision: '3', suggested: true }],
    })

    await syntheticLeadTurn(call, leadInput(), cwd, [])

    assert.equal(proposals.length, 0)
  })
})

test('an identity cites only the observations that joined the lot', async () => {
  await withCwd(async (cwd) => {
    const second: Photo = {
      evidenceId: randomUUID(),
      versionId: randomUUID(),
      note: 'LED 0603 red',
    }
    const [joined, onlySuggested] = [randomUUID(), randomUUID()]
    const read = page('3', [
      { kind: 'lot', lot_id: lotId, observation_set_version: '2', observation_ids: [joined] },
    ])
    const { call, proposals } = scripted([read], [EMPTY_BATCH], [], {
      recordReplies: [
        { ok: true, id: joined, revision: '2' },
        { ok: true, id: onlySuggested, revision: '2' },
      ],
      lotReplies: [{ ok: true, id: lotId, revision: '3', suggested: true }],
      notes: { [second.versionId]: second.note },
    })

    await syntheticLeadTurn(call, leadInput([PHOTO, second]), cwd, [])

    assert.equal(proposals.length, 1)
    const cited = (proposals[0].markings as { observation_id: string }[]).map(
      (marking) => marking.observation_id,
    )
    assert.deepEqual(cited, [joined])
    const relied = (
      proposals[0].relies_on as { sources: { kind: string; evidence_observation_id?: string }[] }
    ).sources
      .filter((source) => source.kind === 'evidence_observation')
      .map((source) => source.evidence_observation_id)
    assert.deepEqual(relied, [joined])
  })
})

test('a lot only suggested, with no set, settles without an identity or a failure', async () => {
  await withCwd(async (cwd) => {
    const unset = page('3', [{ kind: 'lot', lot_id: lotId, observation_set_version: null }])
    const { call, proposals } = scripted([unset], [EMPTY_BATCH], [], {
      lotReplies: [{ ok: true, id: lotId, revision: '3', suggested: true }],
    })

    await syntheticLeadTurn(call, leadInput(), cwd, [])

    assert.equal(proposals.length, 0)
    assert.deepEqual((await saved(cwd)).pending, [])
  })
})

test('a retired lot that keeps its members takes no identity', async () => {
  await withCwd(async (cwd) => {
    const retired = page('3', [
      { kind: 'lot', lot_id: lotId, observation_set_version: '1', retired: true },
    ])
    const { call, proposals } = scripted([retired])

    await syntheticLeadTurn(call, leadInput(), cwd, [])

    assert.equal(proposals.length, 0)
    assert.deepEqual((await saved(cwd)).pending, [])
  })
})

test('an observation Review changed after it was recorded is not cited at its old revision', async () => {
  await withCwd(async (cwd) => {
    const moved = randomUUID()
    const read = page('4', [
      { kind: 'lot', lot_id: lotId, observation_set_version: '2' },
      { kind: 'observation', observation: { id: moved, revision: '4', operator_edited: true } },
    ])
    const { call, proposals } = scripted([read], [EMPTY_BATCH], [], {
      recordReplies: [{ ok: true, id: moved, revision: '2' }],
    })

    await syntheticLeadTurn(call, leadInput(), cwd, [])

    assert.equal(proposals.length, 0)
  })
})

test('a /6 lot retried after the operator edited its counted observation is given no count', async () => {
  await withCwd(async (cwd) => {
    const counted = randomUUID()
    const edited: Reply = {
      ok: true,
      batch: { revision: '6', lots: [], observations: [{ id: counted, operator_edited: true }] },
    }
    const { call, lotCalls } = scripted(
      [edited, batchView('1'), batchView('1')],
      [batchView(), batchView()],
      [],
      {
        recordReplies: [{ ok: true, id: counted, revision: '2' }],
        lotReplies: [STALE],
      },
    )

    await syntheticLeadTurn(call, leadInput([PHOTO], 6), cwd, [])

    assert.equal(lotCalls[0].estimated_quantity, '5')
    assert.equal(lotCalls[1].estimated_quantity, undefined)
  })
})

test('a /6 replacement attempt that opens after the operator edited the count gives none', async () => {
  await withCwd(async (cwd) => {
    const counted = randomUUID()
    const edited: Reply = {
      ok: true,
      batch: { revision: '6', lots: [], observations: [{ id: counted, operator_edited: true }] },
    }
    const { call, lotCalls } = scripted(
      [edited, edited, batchView('1'), batchView('1')],
      [batchView(), batchView()],
      [],
      {
        recordReplies: [{ ok: true, id: counted, revision: '2' }],
        lotReplies: [TOOL_FAILED],
      },
    )
    await assert.rejects(
      syntheticLeadTurn(call, leadInput([PHOTO], 6), cwd, []),
      /synthetic_examination_incomplete/,
    )

    await syntheticLeadTurn(call, leadInput([PHOTO], 6), cwd, [])

    assert.equal(lotCalls[1].estimated_quantity, undefined)
  })
})

test('a /6 estimate left pending is not published once the operator corrected its count', async () => {
  await withCwd(async (cwd) => {
    const counted = randomUUID()
    const corrected: Reply = {
      ok: true,
      batch: {
        revision: '6',
        lots: [{ id: lotId, observation_set_version: '1' }],
        observations: [{ id: counted, operator_edited: true }],
      },
    }
    const { call, proposals } = scripted(
      [batchView('1'), batchView('1'), corrected, corrected],
      [batchView(), batchView()],
      [{ ok: true }, TOOL_FAILED],
      { recordReplies: [{ ok: true, id: counted, revision: '2' }] },
    )
    await assert.rejects(
      syntheticLeadTurn(call, leadInput([PHOTO], 6), cwd, []),
      /synthetic_estimate_refused/,
    )

    await syntheticLeadTurn(call, leadInput([PHOTO], 6), cwd, [])

    assert.equal(proposals.length, 1)
    assert.equal('quantity' in proposals[0], false)
    // The lot settles; the identity it stated is kept, so a later call that changes nothing
    // states nothing.
    const checkpoint = await saved(cwd)
    assert.deepEqual(checkpoint.pending, [])
    assert.equal(checkpoint.identityPublished.length, 1)
  })
})

test('a /7 identity cites an observation listed on an earlier page than its lot', async () => {
  await withCwd(async (cwd) => {
    const observed = randomUUID()
    const first: Reply = {
      exact: true,
      ok: true,
      brief: {
        revision: '3',
        entries: [
          { kind: 'observation', observation: { id: observed, revision: '2' } },
          {
            kind: 'note',
            note_id: noteIdOf(PHOTO),
            evidence_id: PHOTO.evidenceId,
            text_sha256: createHash('sha256').update(PHOTO.note).digest('hex'),
          },
        ],
        next_page_token: 'next',
      },
    }
    const second: Reply = {
      exact: true,
      ok: true,
      brief: {
        revision: '3',
        entries: [
          { kind: 'lot', lot_id: lotId, observation_set_version: '1', observation_ids: [observed] },
        ],
        next_page_token: null,
      },
    }
    const { call, proposals } = scripted([first, second], [EMPTY_BATCH], [], {
      recordReplies: [{ ok: true, id: observed, revision: '2' }],
    })

    await syntheticLeadTurn(call, leadInput(), cwd, [])

    assert.equal(proposals.length, 1)
    const relied = (
      proposals[0].relies_on as {
        sources: { kind: string; evidence_observation_id?: string; revision?: string }[]
      }
    ).sources.filter((source) => source.kind === 'evidence_observation')
    assert.deepEqual(relied, [
      { kind: 'evidence_observation', evidence_observation_id: observed, revision: '2' },
    ])
  })
})

test('revisions from a brief view that expired mid-read are not used', async () => {
  await withCwd(async (cwd) => {
    const observed = randomUUID()
    const lot = {
      kind: 'lot',
      lot_id: lotId,
      observation_set_version: '1',
      observation_ids: [observed],
    }
    const abandoned: Reply = {
      exact: true,
      ok: true,
      brief: {
        revision: '3',
        entries: [{ kind: 'observation', observation: { id: observed, revision: '2' } }],
        next_page_token: 'gone',
      },
    }
    const expired: Reply = { ok: false, error: 'brief_revision_unavailable' }
    // The fresh view lists the lot and the photo's note but not the observation, so its revision
    // is unknown.
    const fresh: Reply = {
      exact: true,
      ok: true,
      brief: {
        revision: '4',
        entries: [
          lot,
          {
            kind: 'note',
            note_id: noteIdOf(PHOTO),
            evidence_id: PHOTO.evidenceId,
            text_sha256: sha256Hex(PHOTO.note),
          },
        ],
        next_page_token: null,
      },
    }
    const { call, proposals } = scripted([abandoned, expired, fresh], [EMPTY_BATCH], [], {
      recordReplies: [{ ok: true, id: observed, revision: '2' }],
    })

    await syntheticLeadTurn(call, leadInput(), cwd, [])

    assert.equal(proposals.length, 0)
  })
})

test('a /6 count corrected between two recordings is not given to the new lot', async () => {
  await withCwd(async (cwd) => {
    const first = pinned('0', PHOTO.note)
    const second = pinned('f', 'LED 0603 red')
    const [counted, plain] = [randomUUID(), randomUUID()]
    // The operator corrected the first count after the second recording.
    const corrected: Reply = {
      ok: true,
      batch: {
        revision: '6',
        lots: [],
        observations: [{ id: counted, operator_edited: true }, { id: plain }],
      },
    }
    const { call, lotCalls } = scripted(
      [batchView('1'), batchView('1')],
      [batchView(), corrected],
      [],
      {
        recordReplies: [
          { ok: true, id: counted, revision: '2' },
          { ok: true, id: plain, revision: '4' },
        ],
        notes: { [first.versionId]: first.note, [second.versionId]: second.note },
      },
    )

    await syntheticLeadTurn(call, leadInput([first, second], 6), cwd, [])

    assert.equal(lotCalls[0].estimated_quantity, undefined)
    assert.equal(lotCalls[0].base_revision, '6')
  })
})

test('a stale publication keeps a carried lot pending for a replacement attempt', async () => {
  await withCwd(async (cwd) => {
    const observed = randomUUID()
    // Review regrouped the lot before the replacement attempt read it.
    const regrouped = page('5', [{ kind: 'lot', lot_id: lotId, observation_set_version: '2' }])
    const { call, proposals } = scripted(
      [LOT_PAGE, LOT_PAGE, LOT_PAGE, LOT_PAGE, regrouped],
      [EMPTY_BATCH],
      [TOOL_FAILED, STALE],
      { recordReplies: [{ ok: true, id: observed, revision: '2' }] },
    )
    await assert.rejects(
      syntheticLeadTurn(call, leadInput(), cwd, []),
      /synthetic_identity_refused/,
    )
    // Carried now, the lot's identity is refused as stale, which is not final.
    await assert.rejects(
      syntheticLeadTurn(call, leadInput(), cwd, []),
      /synthetic_identity_refused/,
    )
    assert.deepEqual((await saved(cwd)).pending, [lotId])

    await syntheticLeadTurn(call, leadInput(), cwd, [])

    assert.equal(proposals.length, 1)
    const sources = (proposals[0].relies_on as { sources: Record<string, unknown>[] }).sources
    assert.deepEqual(
      sources.filter((source) => source.kind !== 'note'),
      [
        { kind: 'observation_set', lot_id: lotId, version: '2' },
        { kind: 'evidence_observation', evidence_observation_id: observed, revision: '2' },
      ],
    )
  })
})

test('observations on a photo Review removed are not sent to form a lot', async () => {
  await withCwd(async (cwd) => {
    // The photo was removed after its item was recorded, so the read lists no observations.
    const removed: Reply = { ok: true, batch: { revision: '4', lots: [], observations: [] } }
    const { call, lotCalls } = scripted([batchView('1')], [batchView(), removed])

    await syntheticLeadTurn(call, leadInput([PHOTO], 6), cwd, [])

    assert.equal(lotCalls.length, 0)
  })
})

test('a lot is formed from the observations whose photos Review kept', async () => {
  await withCwd(async (cwd) => {
    const second: Photo = {
      evidenceId: randomUUID(),
      versionId: randomUUID(),
      note: 'LED 0603 red',
    }
    const [kept, removed] = [randomUUID(), randomUUID()]
    // The lot proposal is stale; the re-read no longer lists the removed photo's observation.
    const reread: Reply = {
      exact: true,
      ok: true,
      brief: {
        revision: '6',
        entries: [{ kind: 'observation', observation: { id: kept, revision: '2' } }],
        next_page_token: null,
      },
    }
    const { call, lotCalls } = scripted([reread, LOT_PAGE], [EMPTY_BATCH], [], {
      recordReplies: [
        { ok: true, id: kept, revision: '2' },
        { ok: true, id: removed, revision: '2' },
      ],
      lotReplies: [STALE],
      notes: { [second.versionId]: second.note },
    })

    await syntheticLeadTurn(call, leadInput([PHOTO, second]), cwd, [])

    assert.deepEqual(lotCalls[0].observation_ids, [kept, removed])
    assert.deepEqual(lotCalls[1].observation_ids, [kept])
  })
})

test('a carried identity refused for a removed photo is published from the photo kept, in the same turn', async () => {
  await withCwd(async (cwd) => {
    const second: Photo = {
      evidenceId: randomUUID(),
      versionId: randomUUID(),
      note: 'LED 0603 red',
    }
    const [kept, removed] = [randomUUID(), randomUUID()]
    // After the removal the lot keeps only the surviving photo's observation.
    const survived = page('5', [
      { kind: 'lot', lot_id: lotId, observation_set_version: '2', observation_ids: [kept] },
    ])
    const {
      call: scripts,
      proposals,
      server,
    } = scripted([], [EMPTY_BATCH], [TOOL_FAILED, { ok: false, error: 'media_evidence_removed' }], {
      recordReplies: [
        { ok: true, id: kept, revision: '2' },
        { ok: true, id: removed, revision: '2' },
      ],
      notes: { [second.versionId]: second.note },
    })
    let removedYet = false
    const call = viewing(
      async (tool, args) => {
        const reply = await scripts(tool, args)
        removedYet ||= reply.error === 'media_evidence_removed'
        return reply
      },
      server,
      () => (removedYet ? survived : LOT_PAGE),
    )
    await assert.rejects(
      syntheticLeadTurn(call, leadInput([PHOTO, second]), cwd, []),
      /synthetic_identity_refused/,
    )

    // The retry is refused as Review removes the photo, and is planned again in the same turn.
    await syntheticLeadTurn(call, leadInput([PHOTO, second]), cwd, [])

    assert.equal(proposals.length, 1)
    const cited = (proposals[0].markings as { observation_id: string }[]).map(
      (marking) => marking.observation_id,
    )
    assert.deepEqual(cited, [kept])
  })
})

test('a /6 identity is stated again when a removed photo changes what it cites', async () => {
  await withCwd(async (cwd) => {
    const second: Photo = { evidenceId: randomUUID(), versionId: randomUUID(), note: PHOTO.note }
    const [kept, removed] = [randomUUID(), randomUUID()]
    // The removal hides one observation but leaves the set version as it was.
    const afterRemoval: Reply = {
      ok: true,
      batch: {
        revision: '6',
        lots: [{ id: lotId, observation_set_version: '1', observation_ids: [kept] }],
      },
    }
    const { call, proposals } = scripted(
      [batchView('1'), batchView('1'), batchView('1'), afterRemoval, afterRemoval],
      [batchView(), batchView()],
      [{ ok: true }, TOOL_FAILED],
      {
        recordReplies: [
          { ok: true, id: kept, revision: '2' },
          { ok: true, id: removed, revision: '2' },
        ],
        notes: { [second.versionId]: second.note },
      },
    )
    await assert.rejects(
      syntheticLeadTurn(call, leadInput([PHOTO, second], 6), cwd, []),
      /synthetic_estimate_refused/,
    )

    await syntheticLeadTurn(call, leadInput([PHOTO, second], 6), cwd, [])

    assert.equal(proposals.length, 3)
    assert.equal('quantity' in proposals[1], false)
    assert.equal('quantity' in proposals[2], true)
  })
})

test('a reading whose note was edited before a replacement attempt is not cited', async () => {
  await withCwd(async (cwd) => {
    const { call, proposals } = scripted(
      [LOT_PAGE, LOT_PAGE, LOT_PAGE],
      [EMPTY_BATCH],
      [TOOL_FAILED],
    )
    await assert.rejects(
      syntheticLeadTurn(call, leadInput(), cwd, []),
      /synthetic_identity_refused/,
    )

    // The replacement attempt seals the corrected note.
    await syntheticLeadTurn(call, leadInput([{ ...PHOTO, note: 'LED 0603 green ×5' }]), cwd, [])

    assert.equal(proposals.length, 0)
    assert.deepEqual((await saved(cwd)).pending, [])
  })
})

test('an observation whose photo was removed before placement joins a lot after Undo', async () => {
  await withCwd(async (cwd) => {
    const removedView: Reply = {
      exact: true,
      ok: true,
      brief: { revision: '6', entries: [], next_page_token: null },
    }
    const { call, lotCalls, proposals, tools } = scripted(
      [removedView, page('7'), LOT_PAGE],
      [EMPTY_BATCH],
      [],
      { lotReplies: [STALE] },
    )
    const recorded = () => tools.filter((tool) => tool === 'record_observation').length
    await syntheticLeadTurn(call, leadInput(), cwd, [])
    assert.equal(lotCalls.length, 1)

    // Undo restored the photo, so the next read lists its observation again.
    await syntheticLeadTurn(call, leadInput(), cwd, [])

    assert.equal(recorded(), 1)
    assert.deepEqual(lotCalls[1].observation_ids, lotCalls[0].observation_ids)
    assert.equal(proposals.length, 1)
  })
})

test('an identity relies on the sealed note of every photo it cites', async () => {
  await withCwd(async (cwd) => {
    const second: Photo = {
      evidenceId: randomUUID(),
      versionId: randomUUID(),
      note: 'LED 0603 red',
    }
    const other: Photo = {
      evidenceId: randomUUID(),
      versionId: randomUUID(),
      note: 'Crystal 16 MHz',
    }
    const otherLot = randomUUID()
    const both = page('5', [
      { kind: 'lot', lot_id: otherLot, observation_set_version: '1' },
      { kind: 'lot', lot_id: lotId, observation_set_version: '1' },
    ])
    const { call, proposals } = scripted([both], [EMPTY_BATCH], [], {
      lotReplies: [{ ok: true, id: otherLot, revision: '3' }],
      notes: { [second.versionId]: second.note, [other.versionId]: other.note },
    })

    await syntheticLeadTurn(call, leadInput([other, PHOTO, second]), cwd, [])

    const expected = [PHOTO, second]
      .map((photo) => ({
        kind: 'note',
        note_id: noteIdOf(photo),
        text_sha256: createHash('sha256').update(photo.note).digest('hex'),
      }))
      .sort((a, b) => a.note_id.localeCompare(b.note_id))
    const notesOf = (sources: { kind: string; note_id: string }[]) =>
      sources
        .filter((source) => source.kind === 'note')
        .sort((a, b) => a.note_id.localeCompare(b.note_id))
    const identity = proposals.find((proposal) =>
      String(proposal.summary).includes('led 0603 red'),
    )!
    assert.deepEqual(notesOf(identity.sources as never), expected)
    assert.deepEqual(notesOf((identity.relies_on as { sources: never }).sources), expected)
  })
})

test('a /6 count read under a note corrected since is not given to the lot', async () => {
  await withCwd(async (cwd) => {
    const { call, lotCalls } = scripted(
      [batchView(), batchView(), batchView(), batchView('1')],
      [batchView(), batchView()],
      [],
      { lotReplies: [STALE, STALE, STALE] },
    )
    await assert.rejects(
      syntheticLeadTurn(call, leadInput([PHOTO], 6), cwd, []),
      /synthetic_examination_incomplete/,
    )

    // The replacement attempt seals the corrected note.
    await syntheticLeadTurn(call, leadInput([{ ...PHOTO, note: 'LED 0603 red ×9' }], 6), cwd, [])

    assert.equal(lotCalls.length, 4)
    assert.equal(lotCalls[3].estimated_quantity, undefined)
  })
})

test('a sealed note with surrounding whitespace still vouches for its trimmed reading', async () => {
  await withCwd(async (cwd) => {
    const padded = { ...PHOTO, note: `  ${PHOTO.note}\n` }
    // The server stores the note as written and fetch_evidence serves it trimmed.
    const { call, proposals } = scripted([LOT_PAGE], [EMPTY_BATCH], [], {
      notes: { [PHOTO.versionId]: padded.note },
    })

    await syntheticLeadTurn(call, leadInput([padded]), cwd, [])

    assert.equal(proposals.length, 1)
  })
})

test('a checkpoint from before readings kept their note restates a pending /6 identity once', async () => {
  await withCwd(async (cwd) => {
    const { call, proposals } = scripted(
      [batchView('1'), batchView('1'), batchView('1'), batchView('1'), batchView('1')],
      [batchView(), batchView()],
      [{ ok: true }, TOOL_FAILED],
    )
    await assert.rejects(
      syntheticLeadTurn(call, leadInput([PHOTO], 6), cwd, []),
      /synthetic_estimate_refused/,
    )
    // Rewritten as the previous release wrote it: identities keyed by lot and set version only,
    // and no note text on readings.
    const path = join(cwd, 'synthetic-lead.json')
    const legacy = JSON.parse(await readFile(path, 'utf8')) as {
      identityPublished: string[]
      itemTexts?: unknown
      observations: Record<string, { readFrom?: string } | null>
    }
    legacy.identityPublished = [`${lotId}@1`]
    delete legacy.itemTexts
    Object.values(legacy.observations).forEach((observation) => delete observation?.readFrom)
    await writeFile(path, JSON.stringify(legacy))

    await syntheticLeadTurn(call, leadInput([PHOTO], 6), cwd, [])

    // The identity is stated again before the estimate, which a repeat leaves harmless.
    assert.equal(proposals.length, 3)
    assert.equal('quantity' in proposals[1], false)
    assert.equal('quantity' in proposals[2], true)
  })
})

test('a /6 identity is stated again when its note changes but its set does not', async () => {
  await withCwd(async (cwd) => {
    const { call, proposals } = scripted(
      [batchView('1'), batchView('1'), batchView('1'), batchView('1'), batchView('1')],
      [batchView(), batchView()],
      [{ ok: true }, TOOL_FAILED],
    )
    await assert.rejects(
      syntheticLeadTurn(call, leadInput([PHOTO], 6), cwd, []),
      /synthetic_estimate_refused/,
    )
    // A reading from the previous release carries no note text, so the corrected note still
    // vouches for it; only the identity's note source has changed.
    const path = join(cwd, 'synthetic-lead.json')
    const legacy = JSON.parse(await readFile(path, 'utf8')) as {
      observations: Record<string, { readFrom?: string } | null>
    }
    Object.values(legacy.observations).forEach((observation) => delete observation?.readFrom)
    await writeFile(path, JSON.stringify(legacy))

    await syntheticLeadTurn(call, leadInput([{ ...PHOTO, note: 'LED 0603 red ×5 ' }], 6), cwd, [])

    assert.equal(proposals.length, 3)
    assert.equal('quantity' in proposals[1], false)
    assert.equal('quantity' in proposals[2], true)
  })
})

test('a /6 count whose note is corrected before its lot is proposed is not given', async () => {
  await withCwd(async (cwd) => {
    const notes: Record<string, string> = {}
    const {
      call: scripts,
      lotCalls,
      proposals,
    } = scripted([batchView('1')], [batchView(), batchView()], [], {
      notes,
    })
    // Review corrects the note once the observation is recorded.
    const call: typeof scripts = async (tool, args) => {
      const reply = await scripts(tool, args)
      if (tool === 'record_observation') {
        notes[PHOTO.versionId] = 'LED 0603 red ×9'
      }
      return reply
    }

    await syntheticLeadTurn(call, leadInput([PHOTO], 6), cwd, [])

    assert.equal(lotCalls.length, 1)
    assert.equal(lotCalls[0].estimated_quantity, undefined)
    assert.equal(proposals.length, 0)
    assert.deepEqual((await saved(cwd)).pending, [])
  })
})

test('a photo refused as removed when fetched is read after Undo restores it', async () => {
  await withCwd(async (cwd) => {
    const { call, lotCalls, tools } = scripted([LOT_PAGE], [EMPTY_BATCH, EMPTY_BATCH], [], {
      fetchReplies: [{ ok: false, error: 'media_evidence_removed' }],
    })
    await syntheticLeadTurn(call, leadInput(), cwd, [])
    assert.equal(lotCalls.length, 0)
    assert.equal((await saved(cwd)).examined.includes(PHOTO.versionId), false)

    await syntheticLeadTurn(call, leadInput(), cwd, [])

    assert.equal(tools.filter((tool) => tool === 'record_observation').length, 1)
    assert.equal(lotCalls.length, 1)
  })
})

test('a photo refused as removed mid-recording places none of its items until Undo', async () => {
  await withCwd(async (cwd) => {
    const photo: Photo = { ...PHOTO, note: 'LED 0603 red ×5; Crystal 16 MHz' }
    const crystalLot = randomUUID()
    const both = page('5', [
      { kind: 'lot', lot_id: lotId, observation_set_version: '1' },
      { kind: 'lot', lot_id: crystalLot, observation_set_version: '1' },
    ])
    const { call, lotCalls, proposals, tools } = scripted(
      [both],
      [EMPTY_BATCH, EMPTY_BATCH, EMPTY_BATCH],
      [],
      {
        recordReplies: [
          { ok: true, id: randomUUID(), revision: '2' },
          { ok: false, error: 'media_evidence_removed' },
        ],
        lotReplies: [
          { ok: true, id: lotId, revision: '3' },
          { ok: true, id: crystalLot, revision: '3' },
        ],
        notes: { [photo.versionId]: photo.note },
      },
    )
    await syntheticLeadTurn(call, leadInput([photo]), cwd, [])
    assert.equal(lotCalls.length, 0)

    await syntheticLeadTurn(call, leadInput([photo]), cwd, [])

    // The first item is not recorded again; the refused one is recorded once more.
    assert.equal(tools.filter((tool) => tool === 'record_observation').length, 3)
    assert.equal(lotCalls.length, 2)
    assert.equal(proposals.length, 2)
  })
})

test('a lot formed under no sealed note still fails the turn when the batch lacks it', async () => {
  await withCwd(async (cwd) => {
    // The fetched photo still reads as the default label.
    const { call } = scripted([EMPTY_BATCH])

    await assert.rejects(
      syntheticLeadTurn(call, leadInput([{ ...PHOTO, note: '' }]), cwd, []),
      /synthetic_lot_version_unread/,
    )
  })
})

const FETCHED: Reply = {
  ok: true,
  pages: [{ page: 1, width: 100, height: 100 }],
  evidence_note: PHOTO.note,
}

for (const error of ['tool_failed', 'outcome_uncertain']) {
  test(`a /6 note unread at publication (${error}) keeps the lot for a replacement`, async () => {
    await withCwd(async (cwd) => {
      const { call, proposals } = scripted(
        [batchView('1'), batchView('1'), batchView('1'), batchView('1')],
        [batchView(), batchView()],
        [],
        { fetchReplies: [FETCHED, FETCHED, { ok: false, error }] },
      )
      await assert.rejects(
        syntheticLeadTurn(call, leadInput([PHOTO], 6), cwd, []),
        /synthetic_note_unread/,
      )
      assert.deepEqual((await saved(cwd)).pending, [lotId])

      await syntheticLeadTurn(call, leadInput([PHOTO], 6), cwd, [])

      assert.equal(proposals.length, 2)
      assert.equal('quantity' in proposals[1], true)
    })
  })
}

test('a photo the /6 note check finds removed forms no lot until Undo', async () => {
  await withCwd(async (cwd) => {
    const { call, lotCalls, tools } = scripted(
      [batchView('1'), batchView('1')],
      [batchView(), batchView(), batchView(), batchView()],
      [],
      { fetchReplies: [FETCHED, { ok: false, error: 'media_evidence_removed' }] },
    )
    await syntheticLeadTurn(call, leadInput([PHOTO], 6), cwd, [])
    assert.equal(lotCalls.length, 0)

    await syntheticLeadTurn(call, leadInput([PHOTO], 6), cwd, [])

    assert.equal(tools.filter((tool) => tool === 'record_observation').length, 1)
    assert.equal(lotCalls.length, 1)
    assert.equal(lotCalls[0].estimated_quantity, '5')
  })
})

test('a /6 count is checked again after a stale reply, when its note may have changed', async () => {
  await withCwd(async (cwd) => {
    const notes: Record<string, string> = {}
    const {
      call: scripts,
      lotCalls,
      proposals,
    } = scripted([batchView(), batchView('1')], [batchView(), batchView()], [], {
      lotReplies: [STALE],
      notes,
    })
    // Review corrects the note while the first proposal is refused as stale.
    const call: typeof scripts = async (tool, args) => {
      const reply = await scripts(tool, args)
      if (tool === 'propose_lot') {
        notes[PHOTO.versionId] = 'LED 0603 red ×9'
      }
      return reply
    }

    await syntheticLeadTurn(call, leadInput([PHOTO], 6), cwd, [])

    assert.equal(lotCalls[0].estimated_quantity, '5')
    assert.equal(lotCalls[1].estimated_quantity, undefined)
    assert.equal(proposals.length, 0)
    assert.deepEqual((await saved(cwd)).pending, [])
  })
})

test("a /6 count read from an unannotated photo's label is given and published", async () => {
  await withCwd(async (cwd) => {
    const second: Photo = { evidenceId: randomUUID(), versionId: randomUUID(), note: '' }
    const crystalLot = randomUUID()
    const both: Reply = {
      ok: true,
      batch: {
        revision: '5',
        lots: [
          { id: lotId, observation_set_version: '1' },
          { id: crystalLot, observation_set_version: '1' },
        ],
      },
    }
    const { call, lotCalls, proposals } = scripted(
      [batchView(), both, both, both],
      [batchView(), batchView()],
      [],
      {
        lotReplies: [
          { ok: true, id: lotId, revision: '3' },
          { ok: true, id: crystalLot, revision: '3' },
        ],
        labels: { [second.versionId]: 'Photo 2: Crystal 16 MHz ×3' },
      },
    )

    await syntheticLeadTurn(call, leadInput([PHOTO, second], 6), cwd, [])

    const crystal = lotCalls.find((lot) => String(lot.label).includes('crystal'))
    assert.equal(crystal?.estimated_quantity, '3')
    assert.equal(proposals.length, 4)
  })
})

test('a /6 estimate is not sent when the note is corrected after the identity', async () => {
  await withCwd(async (cwd) => {
    const notes: Record<string, string> = {}
    const { call: scripts, proposals } = scripted(
      [batchView('1'), batchView('1')],
      [batchView(), batchView()],
      [],
      {
        notes,
      },
    )
    // Review corrects the note as the identity is accepted.
    const call: typeof scripts = async (tool, args) => {
      const reply = await scripts(tool, args)
      if (tool === 'propose') {
        notes[PHOTO.versionId] = 'LED 0603 red ×9'
      }
      return reply
    }

    await syntheticLeadTurn(call, leadInput([PHOTO], 6), cwd, [])

    assert.equal(proposals.length, 1)
    assert.equal('quantity' in proposals[0], false)
    assert.deepEqual((await saved(cwd)).pending, [])
  })
})

test('a /7 reading from a photo with no sealed note is not cited once its note changes', async () => {
  await withCwd(async (cwd) => {
    const delivered: Photo = { evidenceId: randomUUID(), versionId: randomUUID(), note: PHOTO.note }
    const [sealedReading, deliveredReading] = [randomUUID(), randomUUID()]
    const notes: Record<string, string> = {}
    const { call: scripts, proposals } = scripted([LOT_PAGE], [EMPTY_BATCH], [], {
      recordReplies: [
        { ok: true, id: sealedReading, revision: '2' },
        { ok: true, id: deliveredReading, revision: '2' },
      ],
      notes,
    })
    // Review corrects the delivered photo's note once it is recorded.
    const call: typeof scripts = async (tool, args) => {
      const reply = await scripts(tool, args)
      if (tool === 'record_observation' && args.evidence_version_id === delivered.versionId) {
        notes[delivered.versionId] = 'LED 0603 red ×9'
      }
      return reply
    }
    const notice = {
      id: randomUUID(),
      seq: '1',
      kind: 'evidence',
      payload: { evidence_id: delivered.evidenceId, version_id: delivered.versionId },
    }

    await syntheticLeadTurn(call, leadInput([PHOTO]), cwd, [notice])

    const cited = (proposals[0].markings as { observation_id: string }[]).map(
      (marking) => marking.observation_id,
    )
    assert.deepEqual(cited, [sealedReading])
  })
})

test('a label-only lot cites a sealed note whose photo is still there', async () => {
  await withCwd(async (cwd) => {
    // Ids that sort the removed photo first, so its note is the batch's first.
    const removed: Photo = {
      evidenceId: '00000000-0000-4000-8000-000000000001',
      versionId: '00000000-0000-4000-8000-000000000002',
      note: 'Resistor 10k',
    }
    const kept: Photo = {
      evidenceId: 'ffffffff-ffff-4fff-bfff-fffffffffff1',
      versionId: 'ffffffff-ffff-4fff-bfff-fffffffffff2',
      note: 'Diode 1N4148',
    }
    const labelled: Photo = { evidenceId: randomUUID(), versionId: randomUUID(), note: '' }
    const otherLot = randomUUID()
    const both = page('5', [
      { kind: 'lot', lot_id: lotId, observation_set_version: '1' },
      { kind: 'lot', lot_id: otherLot, observation_set_version: '1' },
    ])
    const { call: scripts, proposals } = scripted([both], [EMPTY_BATCH], [], {
      lotReplies: [
        { ok: true, id: lotId, revision: '3' },
        { ok: true, id: otherLot, revision: '3' },
      ],
      notes: { [kept.versionId]: kept.note },
      labels: { [labelled.versionId]: 'Photo 3: Crystal 16 MHz' },
    })
    // Review has removed the first photo, whose note the batch cites first.
    const call: typeof scripts = async (tool, args) =>
      tool === 'fetch_evidence' && args.version_id === removed.versionId
        ? { ok: false, error: 'media_evidence_removed' }
        : scripts(tool, args)

    await syntheticLeadTurn(call, leadInput([removed, kept, labelled]), cwd, [])

    const crystal = proposals.find((proposal) => String(proposal.summary).includes('crystal'))!
    const notes = (crystal.sources as { note_id: string }[]).map((source) => source.note_id)
    assert.deepEqual(notes, [noteIdOf(kept)])
  })
})

test('a photo whose first fetch is uncertain is read on the replacement attempt', async () => {
  await withCwd(async (cwd) => {
    const { call, lotCalls, tools } = scripted([LOT_PAGE], [EMPTY_BATCH, EMPTY_BATCH], [], {
      fetchReplies: [{ ok: false, error: 'outcome_uncertain' }],
    })
    await assert.rejects(
      syntheticLeadTurn(call, leadInput(), cwd, []),
      /synthetic_examination_incomplete/,
    )
    assert.equal((await saved(cwd)).examined.includes(PHOTO.versionId), false)

    await syntheticLeadTurn(call, leadInput(), cwd, [])

    assert.equal(tools.filter((tool) => tool === 'record_observation').length, 1)
    assert.equal(lotCalls.length, 1)
  })
})

test('a label-only lot passes over a sealed note Review has changed since', async () => {
  await withCwd(async (cwd) => {
    const edited = pinned('0', 'Diode 1N4148')
    const kept = pinned('f', 'Diode 1N4148')
    const labelled = pinned('8', '')
    const crystalLot = randomUUID()
    const both = page('5', [
      { kind: 'lot', lot_id: lotId, observation_set_version: '1' },
      { kind: 'lot', lot_id: crystalLot, observation_set_version: '1' },
    ])
    const { call: scripts, proposals } = scripted([both], [EMPTY_BATCH], [], {
      lotReplies: [
        { ok: true, id: lotId, revision: '3' },
        { ok: true, id: crystalLot, revision: '3' },
      ],
      notes: { [edited.versionId]: edited.note, [kept.versionId]: kept.note },
      labels: { [labelled.versionId]: 'Photo 2: Crystal 16 MHz' },
    })
    // After its photo is read, the first note is corrected.
    let reads = 0
    const call: typeof scripts = async (tool, args) => {
      if (tool === 'fetch_evidence' && args.version_id === edited.versionId && reads++ > 0) {
        return { ...(await scripts(tool, args)), evidence_note: 'Diode 1N4007' }
      }
      return scripts(tool, args)
    }

    await syntheticLeadTurn(call, leadInput([edited, kept, labelled]), cwd, [])

    const crystal = proposals.find((proposal) => String(proposal.summary).includes('crystal'))!
    const notes = (crystal.sources as { note_id: string }[]).map((source) => source.note_id)
    assert.deepEqual(notes, [noteIdOf(kept)])
  })
})

test('a /6 estimate is not sent on a fallback note corrected after the identity', async () => {
  await withCwd(async (cwd) => {
    const first = pinned('0', 'Diode 1N4148')
    const last = pinned('f', 'Diode 1N4148')
    const labelled = pinned('8', '')
    const crystalLot = randomUUID()
    const both: Reply = {
      ok: true,
      batch: {
        revision: '5',
        lots: [
          { id: lotId, observation_set_version: '1' },
          { id: crystalLot, observation_set_version: '1' },
        ],
      },
    }
    const { call: scripts, proposals } = scripted(
      [batchView(), both, both, both],
      [batchView()],
      [],
      {
        lotReplies: [
          { ok: true, id: lotId, revision: '3' },
          { ok: true, id: crystalLot, revision: '3' },
        ],
        notes: { [first.versionId]: first.note, [last.versionId]: last.note },
        labels: { [labelled.versionId]: 'Photo 2: Crystal 16 MHz ×3' },
      },
    )
    // The first note, the crystal lot's fallback, is corrected as its identity is accepted.
    let corrected = false
    const call: typeof scripts = async (tool, args) => {
      if (tool === 'fetch_evidence' && args.version_id === first.versionId && corrected) {
        return { ...(await scripts(tool, args)), evidence_note: 'Diode 1N4007' }
      }
      const reply = await scripts(tool, args)
      if (
        tool === 'propose' &&
        String((args.proposal as { summary: string }).summary).includes('crystal')
      ) {
        corrected = true
      }
      return reply
    }

    await syntheticLeadTurn(call, leadInput([first, last, labelled], 6), cwd, [])

    const estimate = proposals.find((proposal) => 'quantity' in proposal)!
    const notes = (estimate.sources as { note_id: string }[]).map((source) => source.note_id)
    assert.deepEqual(notes, [noteIdOf(last)])
  })
})

test('each label-only lot checks its fallback note when it publishes', async () => {
  await withCwd(async (cwd) => {
    const first = pinned('0', 'Diode 1N4148')
    const last = pinned('f', 'Diode 1N4148')
    const crystal = pinned('8', '')
    const resistor = pinned('9', '')
    const [crystalLot, resistorLot] = [randomUUID(), randomUUID()]
    const lots = page('5', [
      { kind: 'lot', lot_id: lotId, observation_set_version: '1' },
      { kind: 'lot', lot_id: crystalLot, observation_set_version: '1' },
      { kind: 'lot', lot_id: resistorLot, observation_set_version: '1' },
    ])
    const { call: scripts, proposals } = scripted([lots], [EMPTY_BATCH], [], {
      lotReplies: [
        { ok: true, id: lotId, revision: '3' },
        { ok: true, id: crystalLot, revision: '3' },
        { ok: true, id: resistorLot, revision: '3' },
      ],
      notes: { [first.versionId]: first.note, [last.versionId]: last.note },
      labels: {
        [crystal.versionId]: 'Photo 3: Crystal 16 MHz',
        [resistor.versionId]: 'Photo 4: Resistor 10k',
      },
    })
    // The first note is corrected once the crystal lot's identity cites it.
    let corrected = false
    const call: typeof scripts = async (tool, args) => {
      if (tool === 'fetch_evidence' && args.version_id === first.versionId && corrected) {
        return { ...(await scripts(tool, args)), evidence_note: 'Diode 1N4007' }
      }
      const reply = await scripts(tool, args)
      const summary = String((args.proposal as { summary?: string } | undefined)?.summary)
      corrected ||= tool === 'propose' && summary.includes('crystal')
      return reply
    }

    await syntheticLeadTurn(call, leadInput([first, last, crystal, resistor]), cwd, [])

    const notesOf = (marking: string) =>
      (
        proposals.find((proposal) => String(proposal.summary).includes(marking))!.sources as {
          note_id: string
        }[]
      ).map((source) => source.note_id)
    assert.deepEqual(notesOf('crystal'), [noteIdOf(first)])
    assert.deepEqual(notesOf('resistor'), [noteIdOf(last)])
  })
})

test('a /7 reading is not cited once the brief lists its note as replaced', async () => {
  await withCwd(async (cwd) => {
    const first = pinned('0', PHOTO.note)
    const second = pinned('f', PHOTO.note)
    const [replaced, kept] = [randomUUID(), randomUUID()]
    const read = page('5', [
      { kind: 'lot', lot_id: lotId, observation_set_version: '1' },
      {
        kind: 'note',
        note_id: randomUUID(),
        evidence_id: first.evidenceId,
        text_sha256: 'b'.repeat(64),
      },
    ])
    const { call, proposals } = scripted([read], [EMPTY_BATCH], [], {
      recordReplies: [
        { ok: true, id: replaced, revision: '2' },
        { ok: true, id: kept, revision: '2' },
      ],
      notes: { [first.versionId]: first.note, [second.versionId]: second.note },
    })

    await syntheticLeadTurn(call, leadInput([first, second]), cwd, [])

    const cited = (proposals[0].markings as { observation_id: string }[]).map(
      (marking) => marking.observation_id,
    )
    assert.deepEqual(cited, [kept])
  })
})

test('a /6 estimate is not sent once the operator edits its observation after the identity', async () => {
  await withCwd(async (cwd) => {
    const counted = randomUUID()
    const edited: Reply = {
      ok: true,
      batch: {
        revision: '6',
        lots: [{ id: lotId, observation_set_version: '1', observation_ids: [counted] }],
        observations: [{ id: counted, operator_edited: true }],
      },
    }
    const { call, proposals } = scripted([batchView('1'), edited], [batchView(), batchView()], [], {
      recordReplies: [{ ok: true, id: counted, revision: '2' }],
    })

    await syntheticLeadTurn(call, leadInput([PHOTO], 6), cwd, [])

    assert.equal(proposals.length, 1)
    assert.equal('quantity' in proposals[0], false)
    assert.deepEqual((await saved(cwd)).pending, [])
  })
})

test('a photo whose note was cleared to blank is read from its label and identified', async () => {
  await withCwd(async (cwd) => {
    const noted = pinned('0', 'Diode 1N4148')
    const blank = pinned('8', '   ')
    const crystalLot = randomUUID()
    const both = page('5', [
      { kind: 'lot', lot_id: lotId, observation_set_version: '1' },
      { kind: 'lot', lot_id: crystalLot, observation_set_version: '1' },
    ])
    const { call, proposals } = scripted([both], [EMPTY_BATCH], [], {
      lotReplies: [
        { ok: true, id: lotId, revision: '3' },
        { ok: true, id: crystalLot, revision: '3' },
      ],
      notes: { [noted.versionId]: noted.note },
      labels: { [blank.versionId]: 'Photo 2: Crystal 16 MHz' },
    })

    await syntheticLeadTurn(call, leadInput([noted, blank]), cwd, [])

    const crystal = proposals.find((proposal) => String(proposal.summary).includes('crystal'))!
    const notes = (crystal.sources as { note_id: string }[]).map((source) => source.note_id)
    assert.deepEqual(notes, [noteIdOf(noted)])
  })
})

test('a /7 fallback passes over a note saved again with the same text', async () => {
  await withCwd(async (cwd) => {
    const resaved = pinned('0', 'Diode 1N4148')
    const kept = pinned('f', 'Diode 1N4148')
    const labelled = pinned('8', '')
    const crystalLot = randomUUID()
    // Saving the same text again gave the first photo's note a new id.
    const read = page('5', [
      { kind: 'lot', lot_id: lotId, observation_set_version: '1' },
      { kind: 'lot', lot_id: crystalLot, observation_set_version: '1' },
      {
        kind: 'note',
        note_id: randomUUID(),
        evidence_id: resaved.evidenceId,
        text_sha256: sha256Hex(resaved.note),
      },
    ])
    const { call, proposals } = scripted([read], [EMPTY_BATCH], [], {
      lotReplies: [
        { ok: true, id: lotId, revision: '3' },
        { ok: true, id: crystalLot, revision: '3' },
      ],
      notes: { [resaved.versionId]: resaved.note, [kept.versionId]: kept.note },
      labels: { [labelled.versionId]: 'Photo 2: Crystal 16 MHz' },
    })

    await syntheticLeadTurn(call, leadInput([resaved, kept, labelled]), cwd, [])

    const crystal = proposals.find((proposal) => String(proposal.summary).includes('crystal'))!
    const notes = (crystal.sources as { note_id: string }[]).map((source) => source.note_id)
    assert.deepEqual(notes, [noteIdOf(kept)])
  })
})

test('a /7 reading is not cited once its note is cleared before publication', async () => {
  await withCwd(async (cwd) => {
    const cleared = pinned('0', PHOTO.note)
    const kept = pinned('f', PHOTO.note)
    const [clearedReading, keptReading] = [randomUUID(), randomUUID()]
    // The brief lists no note for the first photo once its note is cleared.
    const read: Reply = {
      exact: true,
      ok: true,
      brief: {
        revision: '5',
        entries: [
          {
            kind: 'lot',
            lot_id: lotId,
            observation_set_version: '1',
            observation_ids: [clearedReading, keptReading],
          },
          { kind: 'observation', observation: { id: clearedReading, revision: '2' } },
          { kind: 'observation', observation: { id: keptReading, revision: '2' } },
          {
            kind: 'note',
            note_id: noteIdOf(kept),
            evidence_id: kept.evidenceId,
            text_sha256: sha256Hex(kept.note),
          },
        ],
        next_page_token: null,
      },
    }
    const { call, proposals } = scripted([read], [EMPTY_BATCH], [], {
      recordReplies: [
        { ok: true, id: clearedReading, revision: '2' },
        { ok: true, id: keptReading, revision: '2' },
      ],
      notes: { [cleared.versionId]: cleared.note, [kept.versionId]: kept.note },
    })

    await syntheticLeadTurn(call, leadInput([cleared, kept]), cwd, [])

    const cited = (proposals[0].markings as { observation_id: string }[]).map(
      (marking) => marking.observation_id,
    )
    assert.deepEqual(cited, [keptReading])
  })
})

test('a refused batch read fails the turn at once', async () => {
  await withCwd(async (cwd) => {
    const { call, proposals } = scripted([{ ok: false, error: 'tool_not_allowed' }, LOT_PAGE])
    await assert.rejects(
      syntheticLeadTurn(call, leadInput(), cwd, []),
      /synthetic_batch_read_failed/,
    )
    assert.equal(proposals.length, 0)
  })
})

test('a formed lot missing from the batch read fails the turn by name', async () => {
  await withCwd(async (cwd) => {
    const { call, proposals } = scripted([
      { ok: true, brief: { revision: '3', entries: [], next_page_token: null } },
    ])
    await assert.rejects(
      syntheticLeadTurn(call, leadInput(), cwd, []),
      /synthetic_lot_version_unread/,
    )
    assert.equal(proposals.length, 0)
  })
})

test('a page token for a view no longer kept starts the batch read over', async () => {
  await withCwd(async (cwd) => {
    // The first page's lot version is from the view that is gone, so it must not be kept.
    const stalePage = {
      ok: true,
      brief: {
        revision: '2',
        entries: [{ kind: 'lot', lot_id: lotId, observation_set_version: '9' }],
        next_page_token: 'next',
      },
    }
    const { call, proposals, batchReads } = scripted([
      stalePage,
      { ok: false, error: 'brief_revision_unavailable' },
      LOT_PAGE,
    ])
    await syntheticLeadTurn(call, leadInput(), cwd, [])
    // The turn's opening read, then the first page, the expired token and a fresh start.
    assert.deepEqual(batchReads, [{}, {}, { page_token: 'next' }, {}])
    assert.equal(proposals.length, 1)
    const reliesOn = proposals[0].relies_on as { sources: Record<string, unknown>[] }
    const sets = reliesOn.sources.filter((source) => source.kind === 'observation_set')
    assert.deepEqual(sets, [{ kind: 'observation_set', lot_id: lotId, version: '1' }])
  })
})

const citedIn = (proposal: Record<string, unknown>) =>
  (proposal.markings as { observation_id: string }[]).map((marking) => marking.observation_id)

/**
 * While `removed()` holds, refuses fetches of `versionId` as removed and leaves its observations
 * out of batch reads, as Review's Remove does: both check the same removal state
 * (agents/tools/handlers.ts, refuseRemovedVersions; capture/evidence-observations.ts,
 * leadBatchView; agents/tools/brief-read.ts, withoutRemovedMedia).
 */
function removing(
  scripts: (name: string, args: Record<string, unknown>) => Promise<Reply>,
  versionId: string,
  removed: () => boolean,
) {
  const onPhoto = new Set<string>()
  const live = (id: unknown) => !onPhoto.has(String(id))
  const withoutPhoto = (entry: Record<string, unknown>) => {
    const listed = entry.observation as { id: string } | undefined
    if (entry.kind === 'observation' && listed && !live(listed.id)) {
      return []
    }
    if ('operator_edited' in entry && !live(entry.id)) {
      return []
    }
    const ids = (key: string) =>
      Array.isArray(entry[key]) ? { [key]: (entry[key] as unknown[]).filter(live) } : {}
    return [{ ...entry, ...ids('observation_ids'), ...ids('suggested_observation_ids') }]
  }
  return async (name: string, args: Record<string, unknown>): Promise<Reply> => {
    if (removed() && name === 'fetch_evidence' && args.version_id === versionId) {
      return { ok: false, error: 'media_evidence_removed' }
    }
    const reply = await scripts(name, args)
    if (name === 'record_observation' && reply.ok && args.evidence_version_id === versionId) {
      onPhoto.add(String(reply.id))
    }
    if (name !== 'read_batch' || !removed() || !reply.ok) {
      return reply
    }
    const batch = reply.batch as Record<string, unknown[]> | undefined
    const brief = reply.brief as Record<string, unknown[]> | undefined
    const filtered = (list: unknown) =>
      Array.isArray(list) ? (list as Record<string, unknown>[]).flatMap(withoutPhoto) : list
    return {
      ...reply,
      ...(batch && {
        batch: { ...batch, lots: filtered(batch.lots), observations: filtered(batch.observations) },
      }),
      ...(brief && { brief: { ...brief, entries: filtered(brief.entries) } }),
    }
  }
}

test('a lot whose only photo is removed before its identity waits, and is published after Undo', async () => {
  await withCwd(async (cwd) => {
    // The photo is removed once its lot forms, so the publication read lists no observation.
    const removedView: Reply = {
      exact: true,
      ok: true,
      brief: {
        revision: '4',
        entries: [
          { kind: 'lot', lot_id: lotId, observation_set_version: '1', observation_ids: [] },
        ],
        next_page_token: null,
      },
    }
    const { call: scripts, proposals, tools } = scripted([removedView, LOT_PAGE, LOT_PAGE])
    const recorded = () => tools.filter((tool) => tool === 'record_observation').length
    let removed = false
    const call = removing(
      async (tool, args) => {
        const reply = await scripts(tool, args)
        removed ||= tool === 'propose_lot'
        return reply
      },
      PHOTO.versionId,
      () => removed,
    )

    await syntheticLeadTurn(call, leadInput(), cwd, [])
    assert.equal(proposals.length, 0)
    assert.deepEqual((await saved(cwd)).pending, [lotId])

    // Undo restored the photo, so the next read lists its observation in the lot again.
    removed = false
    await syntheticLeadTurn(call, leadInput(), cwd, [])

    assert.equal(recorded(), 1)
    assert.equal(proposals.length, 1)
    assert.deepEqual((await saved(cwd)).pending, [])
  })
})

test('a lot with one photo removed publishes the rest, then all of it after Undo', async () => {
  await withCwd(async (cwd) => {
    // Only the kept photo gives a count.
    const [first, second] = [pinned('1', 'LED 0603 red ×7'), pinned('2', 'LED 0603 red')]
    const [kept, hidden] = [randomUUID(), randomUUID()]
    // The second photo is removed before publication: neither the lot nor the brief lists its
    // observation.
    const partial = page('5', [
      { kind: 'lot', lot_id: lotId, observation_set_version: '1', observation_ids: [kept] },
      { kind: 'observation', observation: { id: kept, revision: '2' } },
    ])
    const { call: scripts, proposals } = scripted(
      [partial, LOT_PAGE, LOT_PAGE],
      [EMPTY_BATCH],
      [],
      {
        recordReplies: [
          { ok: true, id: kept, revision: '2' },
          { ok: true, id: hidden, revision: '2' },
        ],
        notes: { [first.versionId]: first.note, [second.versionId]: second.note },
      },
    )
    let removed = false
    const call = removing(
      async (tool, args) => {
        const reply = await scripts(tool, args)
        removed ||= tool === 'propose_lot'
        return reply
      },
      second.versionId,
      () => removed,
    )

    await syntheticLeadTurn(call, leadInput([first, second]), cwd, [])
    assert.deepEqual(citedIn(proposals[0]), [kept])
    assert.deepEqual((await saved(cwd)).pending, [lotId])

    removed = false
    await syntheticLeadTurn(call, leadInput([first, second]), cwd, [])

    // The new identity replaces the first, so it keeps the kept photo's reading, note and count.
    assert.equal(proposals.length, 2)
    assert.deepEqual(citedIn(proposals[1]).sort(), [kept, hidden].sort())
    const notes = (proposals[1].sources as { note_id: string }[]).map((source) => source.note_id)
    assert.deepEqual(notes.sort(), [noteIdOf(first), noteIdOf(second)].sort())
    assert.deepEqual(proposals[1].quantity, { value: '7', basis: 'label · same item in 2 photos' })
    assert.deepEqual((await saved(cwd)).pending, [])
  })
})

/** A notice delivering a photo after the input was sealed. */
const deliveredNotice = (photo: { evidenceId: string; versionId: string }) => ({
  id: randomUUID(),
  seq: '1',
  kind: 'evidence',
  payload: { evidence_id: photo.evidenceId, version_id: photo.versionId },
})

test('a reading from the note of a photo delivered after sealing is not cited', async () => {
  await withCwd(async (cwd) => {
    const delivered = { evidenceId: randomUUID(), versionId: randomUUID() }
    const [sealedReading, deliveredReading] = [randomUUID(), randomUUID()]
    const { call, proposals } = scripted([LOT_PAGE], [EMPTY_BATCH], [], {
      recordReplies: [
        { ok: true, id: sealedReading, revision: '2' },
        { ok: true, id: deliveredReading, revision: '2' },
      ],
    })

    await syntheticLeadTurn(call, leadInput([PHOTO]), cwd, [deliveredNotice(delivered)])

    assert.deepEqual(citedIn(proposals[0]), [sealedReading])
  })
})

test('a reading from the label of a photo delivered after sealing is still cited', async () => {
  await withCwd(async (cwd) => {
    const delivered = { evidenceId: randomUUID(), versionId: randomUUID() }
    const [sealedReading, deliveredReading] = [randomUUID(), randomUUID()]
    const { call, proposals } = scripted([LOT_PAGE], [EMPTY_BATCH], [], {
      recordReplies: [
        { ok: true, id: sealedReading, revision: '2' },
        { ok: true, id: deliveredReading, revision: '2' },
      ],
      labels: { [delivered.versionId]: `Photo 2: ${PHOTO.note}` },
    })

    await syntheticLeadTurn(call, leadInput([PHOTO]), cwd, [deliveredNotice(delivered)])

    assert.deepEqual(citedIn(proposals[0]).sort(), [sealedReading, deliveredReading].sort())
  })
})

test('a reading from a checkpoint that does not say where it was read from is cited as before', async () => {
  await withCwd(async (cwd) => {
    const delivered = { evidenceId: randomUUID(), versionId: randomUUID() }
    const [sealedReading, deliveredReading] = [randomUUID(), randomUUID()]
    const { call, proposals } = scripted(
      [TOOL_FAILED, TOOL_FAILED, TOOL_FAILED, LOT_PAGE, LOT_PAGE],
      [EMPTY_BATCH],
      [],
      {
        recordReplies: [
          { ok: true, id: sealedReading, revision: '2' },
          { ok: true, id: deliveredReading, revision: '2' },
        ],
      },
    )
    const notice = deliveredNotice(delivered)
    await assert.rejects(
      syntheticLeadTurn(call, leadInput([PHOTO]), cwd, [notice]),
      /synthetic_batch_read_failed/,
    )
    // Rewritten as the previous release wrote it, with no reading source.
    const path = join(cwd, 'synthetic-lead.json')
    const legacy = JSON.parse(await readFile(path, 'utf8')) as {
      itemFromNote?: unknown
      observations: Record<string, { fromNote?: boolean } | null>
    }
    delete legacy.itemFromNote
    Object.values(legacy.observations).forEach((observation) => delete observation?.fromNote)
    await writeFile(path, JSON.stringify(legacy))

    await syntheticLeadTurn(call, leadInput([PHOTO]), cwd, [notice])

    assert.deepEqual(citedIn(proposals[0]).sort(), [sealedReading, deliveredReading].sort())
  })
})

test('a /6 reading whose photo the note check finds removed waits for Undo', async () => {
  await withCwd(async (cwd) => {
    // No count, so the lot is proposed without a read just before it.
    const photo: Photo = { ...PHOTO, note: 'LED 0603 red' }
    const { call: scripts, proposals } = scripted(
      [batchView('1'), batchView('1'), batchView('1')],
      [batchView()],
      [],
      { notes: { [photo.versionId]: photo.note } },
    )
    // The read still lists the observation, but its photo is removed before the note check.
    let fetches = 0
    const call: typeof scripts = async (tool, args) => {
      if (tool === 'fetch_evidence' && ++fetches === 2) {
        return { ok: false, error: 'media_evidence_removed' }
      }
      return scripts(tool, args)
    }

    await syntheticLeadTurn(call, leadInput([photo], 6), cwd, [])
    assert.equal(proposals.length, 0)
    assert.deepEqual((await saved(cwd)).pending, [lotId])

    await syntheticLeadTurn(call, leadInput([photo], 6), cwd, [])

    assert.equal(proposals.length, 1)
    assert.deepEqual((await saved(cwd)).pending, [])
  })
})

test('a /6 identity whose photo is removed before its estimate is stated again after Undo', async () => {
  await withCwd(async (cwd) => {
    // The photo is removed after the identity, so the estimate's re-read lists no observation.
    const removed: Reply = {
      exact: true,
      ok: true,
      batch: {
        revision: '4',
        lots: [{ id: lotId, observation_set_version: '1', observation_ids: [] }],
        observations: [],
      },
    }
    const { call, proposals } = scripted(
      [batchView('1'), removed, batchView('1'), batchView('1'), batchView('1')],
      [batchView(), batchView()],
    )

    await syntheticLeadTurn(call, leadInput([PHOTO], 6), cwd, [])
    assert.equal(proposals.length, 1)
    assert.deepEqual((await saved(cwd)).pending, [lotId])

    await syntheticLeadTurn(call, leadInput([PHOTO], 6), cwd, [])

    // The removal made the first identity stale, so it is stated again before the estimate.
    assert.equal(proposals.length, 3)
    assert.equal('quantity' in proposals[1], false)
    assert.equal('quantity' in proposals[2], true)
  })
})

test('a retired lot whose photo was removed settles without waiting for Undo', async () => {
  await withCwd(async (cwd) => {
    const retired: Reply = {
      exact: true,
      ok: true,
      brief: {
        revision: '4',
        entries: [
          {
            kind: 'lot',
            lot_id: lotId,
            observation_set_version: '1',
            observation_ids: [],
            retired: true,
          },
        ],
        next_page_token: null,
      },
    }
    const { call, proposals } = scripted([retired])

    await syntheticLeadTurn(call, leadInput(), cwd, [])

    assert.equal(proposals.length, 0)
    assert.deepEqual((await saved(cwd)).pending, [])
  })
})

test('an identity is stated again on a set an uncitable reading extended', async () => {
  await withCwd(async (cwd) => {
    const delivered = { evidenceId: randomUUID(), versionId: randomUUID() }
    const [sealedReading, deliveredReading] = [randomUUID(), randomUUID()]
    const extended = page('5', [{ kind: 'lot', lot_id: lotId, observation_set_version: '2' }])
    const { call, proposals } = scripted([LOT_PAGE, LOT_PAGE, extended], [EMPTY_BATCH], [], {
      recordReplies: [
        { ok: true, id: sealedReading, revision: '2' },
        { ok: true, id: deliveredReading, revision: '2' },
      ],
    })
    await syntheticLeadTurn(call, leadInput([PHOTO]), cwd, [])

    // The delivered photo's note was not sealed, but its reading joins the lot and moves the set.
    await syntheticLeadTurn(call, leadInput([PHOTO]), cwd, [deliveredNotice(delivered)])

    assert.equal(proposals.length, 2)
    assert.deepEqual(citedIn(proposals[1]), [sealedReading])
    const set = (
      proposals[1].relies_on as { sources: { kind: string; version?: string }[] }
    ).sources.find((source) => source.kind === 'observation_set')
    assert.equal(set?.version, '2')
  })
})

test('a published reading removed when its lot is extended is cited again after Undo', async () => {
  await withCwd(async (cwd) => {
    const first = pinned('1', 'LED 0603 red ×5')
    const other = pinned('3', 'Resistor 10k')
    const labelled = { evidenceId: randomUUID(), versionId: randomUUID() }
    const otherLot = randomUUID()
    const [published, added, resistor] = [randomUUID(), randomUUID(), randomUUID()]
    const both = (version: string) =>
      page('5', [
        { kind: 'lot', lot_id: lotId, observation_set_version: version },
        { kind: 'lot', lot_id: otherLot, observation_set_version: '1' },
      ])
    // The first photo is removed once the labelled photo extends its lot.
    const removed = page('6', [
      {
        kind: 'lot',
        lot_id: lotId,
        observation_set_version: '2',
        observation_ids: [added],
      },
      { kind: 'lot', lot_id: otherLot, observation_set_version: '1' },
      { kind: 'observation', observation: { id: added, revision: '2' } },
      { kind: 'observation', observation: { id: resistor, revision: '2' } },
    ])
    const { call: scripts, proposals } = scripted(
      [both('1'), both('1'), removed, both('2'), both('2')],
      [EMPTY_BATCH],
      [],
      {
        recordReplies: [
          { ok: true, id: published, revision: '2' },
          { ok: true, id: resistor, revision: '2' },
          { ok: true, id: added, revision: '2' },
        ],
        lotReplies: [
          { ok: true, id: lotId, revision: '3' },
          { ok: true, id: otherLot, revision: '3' },
        ],
        notes: { [first.versionId]: first.note, [other.versionId]: other.note },
        labels: { [labelled.versionId]: 'Photo 3: LED 0603 red ×5' },
      },
    )
    let firstRemoved = false
    const call: typeof scripts = async (tool, args) =>
      firstRemoved && tool === 'fetch_evidence' && args.version_id === first.versionId
        ? { ok: false, error: 'media_evidence_removed' }
        : scripts(tool, args)
    await syntheticLeadTurn(call, leadInput([first, other]), cwd, [])
    assert.equal(proposals.length, 2)

    firstRemoved = true
    await syntheticLeadTurn(call, leadInput([first, other]), cwd, [deliveredNotice(labelled)])
    assert.deepEqual(citedIn(proposals[2]), [added])
    assert.deepEqual((await saved(cwd)).pending, [lotId])

    // Undo restores the first photo.
    firstRemoved = false
    await syntheticLeadTurn(call, leadInput([first, other]), cwd, [])

    assert.equal(proposals.length, 4)
    assert.deepEqual(citedIn(proposals[3]).sort(), [published, added].sort())
    assert.deepEqual((await saved(cwd)).pending, [])
  })
})

test('a removal a fallback check finds keeps a later lot from citing the photo', async () => {
  await withCwd(async (cwd) => {
    const labelled = pinned('1', '')
    const removed = pinned('2', 'Resistor 10k')
    const kept = pinned('3', 'Diode 1N4148')
    const [crystalLot, resistorLot, diodeLot] = [randomUUID(), randomUUID(), randomUUID()]
    const [, resistor] = [randomUUID(), randomUUID()]
    const lots = page(
      '5',
      [crystalLot, resistorLot, diodeLot].map((id) => ({
        kind: 'lot',
        lot_id: id,
        observation_set_version: '1',
      })),
    )
    const { call: scripts, proposals } = scripted([lots], [EMPTY_BATCH], [], {
      recordReplies: [undefined, { ok: true, id: resistor, revision: '2' }],
      lotReplies: [crystalLot, resistorLot, diodeLot].map((id) => ({
        ok: true,
        id,
        revision: '3',
      })),
      notes: { [removed.versionId]: removed.note, [kept.versionId]: kept.note },
      labels: { [labelled.versionId]: 'Photo 1: Crystal 16 MHz' },
    })
    // The resistor's photo is removed after it is read: later fetches are refused, and the
    // server refuses an identity that cites it.
    let resistorFetches = 0
    const call: typeof scripts = async (tool, args) => {
      if (tool === 'fetch_evidence' && args.version_id === removed.versionId) {
        if (++resistorFetches > 1) {
          return { ok: false, error: 'media_evidence_removed' }
        }
      }
      if (
        tool === 'propose' &&
        citedIn(args.proposal as Record<string, unknown>).includes(resistor)
      ) {
        return { ok: false, error: 'media_evidence_removed' }
      }
      return scripts(tool, args)
    }

    await syntheticLeadTurn(call, leadInput([labelled, removed, kept]), cwd, [])

    assert.deepEqual(
      proposals.map((proposal) => proposal.subject_id),
      [crystalLot, diodeLot],
    )
    assert.deepEqual((await saved(cwd)).pending, [resistorLot])
  })
})

test('a /6 lot waiting for Undo does not fetch notes for an identity already stated', async () => {
  await withCwd(async (cwd) => {
    const [first, second] = [pinned('1', 'LED 0603 red'), pinned('2', 'LED 0603 red')]
    const [kept, hidden] = [randomUUID(), randomUUID()]
    // The second photo was removed before publication, and stays removed.
    const partial: Reply = {
      exact: true,
      ok: true,
      batch: {
        revision: '4',
        lots: [{ id: lotId, observation_set_version: '1', observation_ids: [kept] }],
        observations: [{ id: kept, operator_edited: false }],
      },
    }
    const { call: scripts, proposals } = scripted([partial, partial, partial], [batchView()], [], {
      recordReplies: [
        { ok: true, id: kept, revision: '2' },
        { ok: true, id: hidden, revision: '2' },
      ],
      notes: { [first.versionId]: first.note, [second.versionId]: second.note },
    })
    let fetchFails = false
    const call: typeof scripts = async (tool, args) =>
      fetchFails && tool === 'fetch_evidence' ? TOOL_FAILED : scripts(tool, args)
    await syntheticLeadTurn(call, leadInput([first, second], 6), cwd, [])
    assert.equal(proposals.length, 1)

    fetchFails = true
    await syntheticLeadTurn(call, leadInput([first, second], 6), cwd, [])

    assert.equal(proposals.length, 1)
    assert.deepEqual((await saved(cwd)).pending, [lotId])
  })
})

test('a /6 lot whose older readings change one at a time still publishes its new count', async () => {
  await withCwd(async (cwd) => {
    const older = ['1', '2', '3'].map((digit) => pinned(digit, ''))
    const sealed = pinned('9', 'Resistor 10k')
    const added = { evidenceId: randomUUID(), versionId: randomUUID() }
    const otherLot = randomUUID()
    const view = (version: string): Reply => ({
      ok: true,
      batch: {
        revision: '3',
        lots: [
          { id: lotId, observation_set_version: version },
          { id: otherLot, observation_set_version: '1' },
        ],
      },
    })
    const labels: Record<string, string> = Object.fromEntries(
      older.map((photo, index) => [photo.versionId, `Photo ${index + 1}: LED 0603 red`]),
    )
    labels[added.versionId] = 'Photo 5: LED 0603 red ×5'
    const { call: scripts, proposals } = scripted(
      [view('1'), ...Array.from({ length: 6 }, () => view('2'))],
      [batchView()],
      [],
      {
        lotReplies: [
          { ok: true, id: lotId, revision: '3' },
          { ok: true, id: otherLot, revision: '3' },
        ],
        notes: { [sealed.versionId]: sealed.note },
        labels,
      },
    )
    // On the second turn, each identity is followed by Review correcting one older label.
    let changing = false
    let changed = 0
    const call: typeof scripts = async (tool, args) => {
      const reply = await scripts(tool, args)
      const proposal = args.proposal as Record<string, unknown> | undefined
      if (changing && tool === 'propose' && proposal?.subject_id === lotId && changed < 3) {
        labels[older[changed].versionId] = `Photo ${changed + 1}: LED 0805 green`
        changed += 1
      }
      return reply
    }
    await syntheticLeadTurn(call, leadInput([...older, sealed], 6), cwd, [])

    changing = true
    await syntheticLeadTurn(call, leadInput([...older, sealed], 6), cwd, [deliveredNotice(added)])

    const estimate = proposals.at(-1)!
    assert.deepEqual(estimate.quantity, { value: '5', status: 'estimated' })
  })
})

test('a reading only suggested for a settled lot states its identity again no more', async () => {
  await withCwd(async (cwd) => {
    const later = { evidenceId: randomUUID(), versionId: randomUUID() }
    const { call, proposals } = scripted([LOT_PAGE, LOT_PAGE, LOT_PAGE], [EMPTY_BATCH], [], {
      // Review edited the lot, so the later reading is only suggested for it.
      lotReplies: [
        { ok: true, id: lotId, revision: '3' },
        { ok: true, id: lotId, revision: '4', suggested: true },
      ],
      labels: { [later.versionId]: `Photo 2: ${PHOTO.note}` },
    })
    await syntheticLeadTurn(call, leadInput(), cwd, [])

    await syntheticLeadTurn(call, leadInput(), cwd, [deliveredNotice(later)])

    assert.equal(proposals.length, 1)
    assert.deepEqual((await saved(cwd)).pending, [])
  })
})

test('a /6 identity whose photo a retried note check finds removed is stated again after Undo', async () => {
  await withCwd(async (cwd) => {
    const { call: scripts, proposals } = scripted(
      [
        batchView('1'),
        batchView('1'),
        batchView('1'),
        batchView('1'),
        batchView('1'),
        batchView('1'),
        batchView('1'),
      ],
      [batchView(), batchView()],
      [{ ok: true }, TOOL_FAILED],
    )
    // On the retry the read still lists the photo, but its note check finds it removed.
    let removed = false
    const call: typeof scripts = async (tool, args) =>
      removed && tool === 'fetch_evidence'
        ? { ok: false, error: 'media_evidence_removed' }
        : scripts(tool, args)
    await assert.rejects(
      syntheticLeadTurn(call, leadInput([PHOTO], 6), cwd, []),
      /synthetic_estimate_refused/,
    )

    removed = true
    await syntheticLeadTurn(call, leadInput([PHOTO], 6), cwd, [])
    assert.equal(proposals.length, 1)

    // Undo restores the photo; the removal made the identity stale, so it is stated again.
    removed = false
    await syntheticLeadTurn(call, leadInput([PHOTO], 6), cwd, [])

    assert.equal(proposals.length, 3)
    assert.equal('quantity' in proposals[1], false)
    assert.equal('quantity' in proposals[2], true)
  })
})

test('a /6 photo found removed on its second reading leaves its first uncited', async () => {
  await withCwd(async (cwd) => {
    const photo: Photo = { ...PHOTO, note: 'LED 0603 red; LED 0603 red' }
    const { call: scripts, proposals } = scripted([batchView('1')], [batchView()], [], {
      notes: { [photo.versionId]: photo.note },
    })
    // The first note check succeeds; the photo is removed before the second. The server refuses
    // an identity that cites it.
    let fetches = 0
    let removed = false
    const call: typeof scripts = async (tool, args) => {
      if (tool === 'fetch_evidence' && ++fetches === 3) {
        removed = true
      }
      if (removed && (tool === 'fetch_evidence' || tool === 'propose')) {
        return { ok: false, error: 'media_evidence_removed' }
      }
      return scripts(tool, args)
    }

    await syntheticLeadTurn(call, leadInput([photo], 6), cwd, [])

    assert.equal(proposals.length, 0)
    assert.deepEqual((await saved(cwd)).pending, [lotId])
  })
})

test('a /7 identity extended by a newer count states that count, and keeps it after', async () => {
  await withCwd(async (cwd) => {
    const later = { evidenceId: randomUUID(), versionId: randomUUID() }
    const last = { evidenceId: randomUUID(), versionId: randomUUID() }
    const set = (version: string) =>
      page('5', [{ kind: 'lot', lot_id: lotId, observation_set_version: version }])
    const { call, proposals } = scripted(
      [LOT_PAGE, LOT_PAGE, set('2'), set('2'), set('3')],
      [EMPTY_BATCH],
      [],
      {
        labels: {
          [later.versionId]: 'Photo 2: LED 0603 red ×7',
          [last.versionId]: 'Photo 3: LED 0603 red',
        },
      },
    )
    const counted = (index: number) => (proposals[index].quantity as { value: string }).value
    await syntheticLeadTurn(call, leadInput(), cwd, [])
    assert.equal(counted(0), '5')

    await syntheticLeadTurn(call, leadInput(), cwd, [deliveredNotice(later)])
    assert.equal(counted(1), '7')

    // A photo with no count replaces the identity, which keeps the count it last stated.
    await syntheticLeadTurn(call, leadInput(), cwd, [deliveredNotice(last)])

    assert.equal(proposals.length, 3)
    assert.equal(counted(2), '7')
  })
})

test('a /6 lot extended without a count states its identity but no estimate again', async () => {
  await withCwd(async (cwd) => {
    const later = { evidenceId: randomUUID(), versionId: randomUUID() }
    const { call, proposals } = scripted(
      [batchView('1'), batchView('1'), batchView('2'), batchView('2')],
      [batchView(), batchView()],
      [],
      { labels: { [later.versionId]: 'Photo 2: LED 0603 red' } },
    )
    await syntheticLeadTurn(call, leadInput([PHOTO], 6), cwd, [])
    assert.equal(proposals.length, 2)

    await syntheticLeadTurn(call, leadInput([PHOTO], 6), cwd, [deliveredNotice(later)])

    assert.equal(proposals.length, 3)
    assert.equal('quantity' in proposals[2], false)
  })
})

const LONG_MARKING = `LED 0603 red ${'x'.repeat(226)}`

/**
 * Photos with sealed notes holding `markings`, as many to a note as its 8192 characters take, one
 * photo per digit of `digits`.
 */
function notedPhotos(markings: string[], digits: string): Photo[] {
  const notes: string[][] = [[]]
  for (const marking of markings) {
    if ([...notes.at(-1)!, marking].join('; ').length > 8192) {
      notes.push([])
    }
    notes.at(-1)!.push(marking)
  }
  assert.ok(notes.length <= digits.length)
  return notes.map((items, index) => pinned(digits[index], items.join('; ')))
}

const notesOf = (photos: Photo[]) =>
  Object.fromEntries(photos.map((photo) => [photo.versionId, photo.note]))

/** Takes a removed photo's reading out of what the server lists. */
function withdraw(server: ServerState, id: string) {
  server.observations.delete(id)
  for (const [lot, members] of server.members) {
    server.members.set(
      lot,
      members.filter((member) => member !== id),
    )
  }
}

test('a lot too large for one identity cites its readings within the envelope limit', async () => {
  await withCwd(async (cwd) => {
    // A hundred long markings, each its own reading in one lot, from sealed notes.
    const photos = notedPhotos(
      Array.from({ length: 100 }, () => LONG_MARKING),
      'abcd',
    )
    const {
      call: scripts,
      proposals,
      server,
    } = scripted([], [EMPTY_BATCH], [], {
      notes: notesOf(photos),
    })
    const call = viewing(scripts, server, () => LOT_PAGE)

    await syntheticLeadTurn(call, leadInput(photos), cwd, [])

    const large = proposals[0]
    const cited = citedIn(large)
    assert.ok(cited.length > 0 && cited.length < 100)
    // The proposal leaves room for the sealed envelope around it.
    assert.ok(Buffer.byteLength(JSON.stringify(large)) < 30 * 1024)
  })
})

test('a /7 member the brief withholds is left uncited without waiting for Undo', async () => {
  await withCwd(async (cwd) => {
    const reading = randomUUID()
    // The lot still lists the observation, but the brief withholds its entry.
    const withheld: Reply = {
      exact: true,
      ok: true,
      brief: {
        revision: '4',
        entries: [
          {
            kind: 'lot',
            lot_id: lotId,
            observation_set_version: '1',
            observation_ids: [reading],
          },
        ],
        next_page_token: null,
      },
    }
    const { call, proposals } = scripted([withheld], [EMPTY_BATCH], [], {
      recordReplies: [{ ok: true, id: reading, revision: '2' }],
    })

    await syntheticLeadTurn(call, leadInput(), cwd, [])

    assert.equal(proposals.length, 0)
    assert.deepEqual((await saved(cwd)).pending, [])
  })
})

test('a capped /6 lot waiting for Undo states nothing and fetches nothing on an unchanged turn', async () => {
  await withCwd(async (cwd) => {
    const photos = notedPhotos(
      Array.from({ length: 99 }, () => LONG_MARKING),
      'abcd',
    )
    const second = pinned('2', '')
    // The second photo's one reading is removed before publication, and stays removed. `/6`
    // fetches each cited note, so a turn that selected differently would fetch.
    let removed = false
    let fetchFails = false
    let removedReading = ''
    const {
      call: scripts,
      proposals,
      server,
    } = scripted([], [batchView(), batchView()], [], {
      notes: notesOf(photos),
      labels: { [second.versionId]: `Photo 2: ${LONG_MARKING}` },
    })
    const call = removing(
      viewing(
        async (tool, args) => {
          if (fetchFails && tool === 'fetch_evidence') {
            return TOOL_FAILED
          }
          const reply = await scripts(tool, args)
          if (tool === 'record_observation' && args.evidence_version_id === second.versionId) {
            removedReading = String(reply.id)
          }
          removed ||= tool === 'propose_lot'
          return reply
        },
        server,
        () => {
          if (removed) {
            withdraw(server, removedReading)
          }
          return batchView('1')
        },
      ),
      second.versionId,
      () => removed && !fetchFails,
    )
    await syntheticLeadTurn(call, leadInput([...photos, second], 6), cwd, [])
    const stated = proposals.length
    assert.equal(stated, 1)
    assert.deepEqual((await saved(cwd)).pending, [lotId])

    fetchFails = true
    await syntheticLeadTurn(call, leadInput([...photos, second], 6), cwd, [])

    assert.equal(proposals.length, stated)
    assert.deepEqual((await saved(cwd)).pending, [lotId])
  })
})

test('a /7 brief that changes while it is paged is read again from the start', async () => {
  await withCwd(async (cwd) => {
    const reading = randomUUID()
    // Paged as Review removed and restored a photo: the lot lost the member this page lists.
    const mixed: Reply = {
      exact: true,
      ok: true,
      brief: {
        revision: '4',
        entries: [
          { kind: 'lot', lot_id: lotId, observation_set_version: '1', observation_ids: [] },
          { kind: 'observation', observation: { id: reading, revision: '2' } },
        ],
        next_page_token: null,
        newer: { revision: '5' },
      },
    }
    const { call, proposals, batchReads } = scripted([mixed, LOT_PAGE], [EMPTY_BATCH], [], {
      recordReplies: [{ ok: true, id: reading, revision: '2' }],
    })

    await syntheticLeadTurn(call, leadInput(), cwd, [])

    assert.equal(batchReads.length, 3)
    assert.deepEqual(citedIn(proposals[0]), [reading])
  })
})

test('a /7 reading only suggested for its lot is not kept waiting for Undo', async () => {
  await withCwd(async (cwd) => {
    const reading = randomUUID()
    const suggested: Reply = {
      exact: true,
      ok: true,
      brief: {
        revision: '4',
        entries: [
          {
            kind: 'lot',
            lot_id: lotId,
            observation_set_version: '1',
            observation_ids: [],
            suggested_observation_ids: [reading],
          },
        ],
        next_page_token: null,
      },
    }
    const { call, proposals } = scripted([suggested], [EMPTY_BATCH], [], {
      recordReplies: [{ ok: true, id: reading, revision: '2' }],
    })

    await syntheticLeadTurn(call, leadInput(), cwd, [])

    assert.equal(proposals.length, 0)
    assert.deepEqual((await saved(cwd)).pending, [])
  })
})

test('a label-only lot whose only fallback note is removed waits, and publishes after Undo', async () => {
  await withCwd(async (cwd) => {
    const labelled = pinned('1', '')
    const sealed = pinned('2', 'Resistor 10k')
    const otherLot = randomUUID()
    const [crystal, resistor] = [randomUUID(), randomUUID()]
    // The sealed photo is removed after it is read: the brief lists neither its note nor its
    // observation.
    const removedView: Reply = {
      exact: true,
      ok: true,
      brief: {
        revision: '4',
        entries: [
          { kind: 'lot', lot_id: lotId, observation_set_version: '1', observation_ids: [crystal] },
          { kind: 'lot', lot_id: otherLot, observation_set_version: '1', observation_ids: [] },
          { kind: 'observation', observation: { id: crystal, revision: '2' } },
        ],
        next_page_token: null,
      },
    }
    const both = page('5', [
      { kind: 'lot', lot_id: lotId, observation_set_version: '1' },
      { kind: 'lot', lot_id: otherLot, observation_set_version: '1' },
    ])
    const { call: scripts, proposals } = scripted([removedView, both, both], [EMPTY_BATCH], [], {
      recordReplies: [
        { ok: true, id: crystal, revision: '2' },
        { ok: true, id: resistor, revision: '2' },
      ],
      lotReplies: [
        { ok: true, id: lotId, revision: '3' },
        { ok: true, id: otherLot, revision: '3' },
      ],
      notes: { [sealed.versionId]: sealed.note },
      labels: { [labelled.versionId]: 'Photo 1: Crystal 16 MHz' },
    })
    let removed = false
    const call: typeof scripts = async (tool, args) =>
      removed && tool === 'fetch_evidence' && args.version_id === sealed.versionId
        ? { ok: false, error: 'media_evidence_removed' }
        : scripts(tool, args)
    // The sealed photo is removed once both lots have formed.
    let formed = 0
    const examine: typeof scripts = async (tool, args) => {
      const reply = await call(tool, args)
      if (tool === 'propose_lot' && ++formed === 2) {
        removed = true
      }
      return reply
    }

    await syntheticLeadTurn(examine, leadInput([labelled, sealed]), cwd, [])
    assert.equal(proposals.length, 0)
    assert.deepEqual((await saved(cwd)).pending.sort(), [lotId, otherLot].sort())

    removed = false
    await syntheticLeadTurn(call, leadInput([labelled, sealed]), cwd, [])

    const identity = proposals.find((proposal) => proposal.subject_id === lotId)!
    assert.deepEqual(citedIn(identity), [crystal])
    const notes = (identity.sources as { note_id: string }[]).map((source) => source.note_id)
    assert.deepEqual(notes, [noteIdOf(sealed)])
  })
})

test('a settled lot whose photo is removed and restored states its identity again', async () => {
  await withCwd(async (cwd) => {
    const identityId = randomUUID()
    const removedView: Reply = {
      exact: true,
      ok: true,
      brief: {
        revision: '4',
        entries: [
          { kind: 'lot', lot_id: lotId, observation_set_version: '1', observation_ids: [] },
        ],
        next_page_token: null,
      },
    }
    const { call: scripts, proposals } = scripted(
      [LOT_PAGE, EMPTY_BATCH, removedView, LOT_PAGE, LOT_PAGE],
      [EMPTY_BATCH],
      [{ ok: true, id: identityId }],
    )
    let removed = false
    const call = removing(scripts, PHOTO.versionId, () => removed)
    await syntheticLeadTurn(call, leadInput(), cwd, [])
    assert.deepEqual((await saved(cwd)).pending, [])

    // Review removes the photo: the lead is told, and its identity is stale.
    const removal = {
      id: randomUUID(),
      seq: '2',
      kind: 'revision',
      payload: {
        schema_version: 'bench-intake-revision/2',
        fields: ['identity'],
        reason: 'The operator deleted evidence from this batch.',
        changes: [
          { kind: 'evidence', evidence_id: PHOTO.evidenceId, removed: true },
          {
            kind: 'proposal',
            proposal_id: identityId,
            proposal_kind: 'examine-identity/1',
            state: 'stale',
            reason: 'evidence_removed',
          },
        ],
      },
    }
    removed = true
    await syntheticLeadTurn(call, leadInput(), cwd, [removal])
    assert.equal(proposals.length, 1)
    assert.deepEqual((await saved(cwd)).pending, [lotId])
    removed = false

    // Undo restores it.
    await syntheticLeadTurn(call, leadInput(), cwd, [])

    assert.equal(proposals.length, 2)
    assert.deepEqual((await saved(cwd)).pending, [])
  })
})

test('a new reading counted zero keeps the count a /7 identity last stated', async () => {
  await withCwd(async (cwd) => {
    const later = { evidenceId: randomUUID(), versionId: randomUUID() }
    const extended = page('5', [{ kind: 'lot', lot_id: lotId, observation_set_version: '2' }])
    const { call, proposals } = scripted([LOT_PAGE, LOT_PAGE, extended], [EMPTY_BATCH], [], {
      labels: { [later.versionId]: 'Photo 2: LED 0603 red ×0' },
    })
    await syntheticLeadTurn(call, leadInput(), cwd, [])

    await syntheticLeadTurn(call, leadInput(), cwd, [deliveredNotice(later)])

    assert.equal(proposals.length, 2)
    assert.equal((proposals[1].quantity as { value: string }).value, '5')
  })
})

type Call = (name: string, args: Record<string, unknown>) => Promise<Reply>

/** Serves each read after a lot forms from `view()`, so a test need not count reads. */
function viewing(scripts: Call, server: ServerState, view: () => Reply): Call {
  let formed = false
  return async (tool, args) => {
    formed ||= tool === 'propose_lot'
    return tool === 'read_batch' && formed ? asServer(view(), server) : scripts(tool, args)
  }
}

/** Gives each accepted proposal an id, kept by the lot it is for. */
function identified(scripts: Call, ids: Map<string, string>): Call {
  return async (tool, args) => {
    const reply = await scripts(tool, args)
    if (tool !== 'propose' || !reply.ok) {
      return reply
    }
    const id = randomUUID()
    ids.set(String((args.proposal as { subject_id: string }).subject_id), id)
    return { ...reply, id }
  }
}

const removalNotice = (evidenceId: string, staleIds: string[]) => ({
  id: randomUUID(),
  seq: '2',
  kind: 'revision',
  payload: {
    schema_version: 'bench-intake-revision/2',
    fields: ['identity'],
    reason: 'The operator deleted evidence from this batch.',
    changes: [
      { kind: 'evidence', evidence_id: evidenceId, removed: true },
      ...staleIds.map((proposalId) => ({
        kind: 'proposal',
        proposal_id: proposalId,
        proposal_kind: 'examine-identity/1',
        state: 'stale',
        reason: 'evidence_removed',
      })),
    ],
  },
})

test('a published label-only lot whose fallback note is removed waits, and states it after Undo', async () => {
  await withCwd(async (cwd) => {
    const labelled = pinned('1', '')
    const sealed = pinned('2', 'Resistor 10k')
    const otherLot = randomUUID()
    const crystal = randomUUID()
    const both = page('5', [
      { kind: 'lot', lot_id: lotId, observation_set_version: '1' },
      { kind: 'lot', lot_id: otherLot, observation_set_version: '1' },
    ])
    // With the sealed photo removed, the brief lists neither its note nor its observation.
    const removedView: Reply = {
      exact: true,
      ok: true,
      brief: {
        revision: '6',
        entries: [
          { kind: 'lot', lot_id: lotId, observation_set_version: '1', observation_ids: [crystal] },
          { kind: 'lot', lot_id: otherLot, observation_set_version: '1', observation_ids: [] },
          { kind: 'observation', observation: { id: crystal, revision: '2' } },
        ],
        next_page_token: null,
      },
    }
    const {
      call: scripts,
      proposals,
      server,
    } = scripted([], [EMPTY_BATCH], [], {
      recordReplies: [{ ok: true, id: crystal, revision: '2' }],
      lotReplies: [
        { ok: true, id: lotId, revision: '3' },
        { ok: true, id: otherLot, revision: '3' },
      ],
      notes: { [sealed.versionId]: sealed.note },
      labels: { [labelled.versionId]: 'Photo 1: Crystal 16 MHz' },
    })
    let removed = false
    const ids = new Map<string, string>()
    const call = identified(
      viewing(
        async (tool, args) =>
          removed && tool === 'fetch_evidence' && args.version_id === sealed.versionId
            ? { ok: false, error: 'media_evidence_removed' }
            : scripts(tool, args),
        server,
        () => (removed ? removedView : both),
      ),
      ids,
    )
    await syntheticLeadTurn(call, leadInput([labelled, sealed]), cwd, [])
    const stated = proposals.filter((proposal) => proposal.subject_id === lotId).length
    assert.equal(stated, 1)

    removed = true
    await syntheticLeadTurn(call, leadInput([labelled, sealed]), cwd, [
      removalNotice(sealed.evidenceId, [ids.get(lotId)!, ids.get(otherLot)!]),
    ])
    assert.equal(proposals.filter((proposal) => proposal.subject_id === lotId).length, stated)
    assert.ok((await saved(cwd)).pending.includes(lotId))

    removed = false
    await syntheticLeadTurn(call, leadInput([labelled, sealed]), cwd, [])

    assert.equal(proposals.filter((proposal) => proposal.subject_id === lotId).length, stated + 1)
  })
})

test('a stale notice about an identity since replaced states nothing again', async () => {
  await withCwd(async (cwd) => {
    const later = { evidenceId: randomUUID(), versionId: randomUUID() }
    let version = '1'
    const {
      call: scripts,
      proposals,
      server,
    } = scripted([], [EMPTY_BATCH], [], {
      labels: { [later.versionId]: 'Photo 2: LED 0603 red ×7' },
    })
    const ids = new Map<string, string>()
    const call = identified(
      viewing(scripts, server, () =>
        page('5', [{ kind: 'lot', lot_id: lotId, observation_set_version: version }]),
      ),
      ids,
    )
    await syntheticLeadTurn(call, leadInput(), cwd, [])
    const replaced = ids.get(lotId)!
    version = '2'
    await syntheticLeadTurn(call, leadInput(), cwd, [deliveredNotice(later)])
    assert.equal(proposals.length, 2)

    // The notice about the first identity arrives again, after the second replaced it.
    const notice = removalNotice(randomUUID(), [replaced])
    await syntheticLeadTurn(call, leadInput(), cwd, [notice])

    assert.equal(proposals.length, 2)
  })
})

test('a settled /6 lot whose photo is removed waits on the revision notice, and states it after Undo', async () => {
  await withCwd(async (cwd) => {
    let removed = false
    const { call: scripts, proposals, server } = scripted([], [batchView(), batchView()])
    const removedView: Reply = {
      ok: true,
      batch: {
        revision: '6',
        lots: [{ id: lotId, observation_set_version: '1', observation_ids: [] }],
        observations: [],
      },
    }
    const call = viewing(scripts, server, () => (removed ? removedView : batchView('1')))
    await syntheticLeadTurn(call, leadInput([PHOTO], 6), cwd, [])
    const stated = proposals.length
    assert.deepEqual((await saved(cwd)).pending, [])

    // A `/6` notice names no change.
    removed = true
    const notice = {
      id: randomUUID(),
      seq: '2',
      kind: 'revision',
      payload: { fields: ['identity'], reason: 'The operator deleted evidence from this batch.' },
    }
    await syntheticLeadTurn(call, leadInput([PHOTO], 6), cwd, [notice])
    assert.equal(proposals.length, stated)
    assert.deepEqual((await saved(cwd)).pending, [lotId])

    removed = false
    await syntheticLeadTurn(call, leadInput([PHOTO], 6), cwd, [])

    // The identity and the estimate the removal made stale are both sent again.
    const restated = proposals.slice(stated)
    assert.equal(restated.length, 2)
    assert.deepEqual(restated[1].quantity, { value: '5', status: 'estimated' })
    assert.deepEqual((await saved(cwd)).pending, [])
  })
})

test('a /7 identity accepted by a turn that then stopped takes the newer count next', async () => {
  await withCwd(async (cwd) => {
    const later = { evidenceId: randomUUID(), versionId: randomUUID() }
    let version = '1'
    const {
      call: scripts,
      proposals,
      server,
    } = scripted([], [EMPTY_BATCH], [], {
      labels: { [later.versionId]: 'Photo 2: LED 0603 red ×7' },
    })
    let stopped = false
    const call = viewing(
      async (tool, args) => {
        const reply = await scripts(tool, args)
        if (tool === 'propose' && !stopped) {
          stopped = true
          throw new Error('stopped')
        }
        return reply
      },
      server,
      () => page('5', [{ kind: 'lot', lot_id: lotId, observation_set_version: version }]),
    )
    await assert.rejects(syntheticLeadTurn(call, leadInput(), cwd, []), /stopped/)
    assert.equal((proposals[0].quantity as { value: string }).value, '5')

    version = '2'
    await syntheticLeadTurn(call, leadInput(), cwd, [deliveredNotice(later)])

    assert.equal((proposals.at(-1)!.quantity as { value: string }).value, '7')
  })
})

test('a /6 lot read with a count the contract refuses is proposed without one', async () => {
  await withCwd(async (cwd) => {
    const counted = pinned('3', 'Quartz 16 MHz ×0; Diode 1N4148 ×007')
    const diodeLot = randomUUID()
    const {
      call: scripts,
      lotCalls,
      server,
    } = scripted([], [batchView(), batchView()], [], {
      notes: { [counted.versionId]: counted.note },
      lotReplies: [
        { ok: true, id: lotId, revision: '3' },
        { ok: true, id: diodeLot, revision: '3' },
      ],
    })
    const call = viewing(scripts, server, () => ({
      ok: true,
      batch: {
        revision: '3',
        lots: [
          { id: lotId, observation_set_version: '1' },
          { id: diodeLot, observation_set_version: '1' },
        ],
      },
    }))

    await syntheticLeadTurn(call, leadInput([counted], 6), cwd, [])

    assert.equal(lotCalls.length, 2)
    assert.ok(lotCalls.every((args) => !('estimated_quantity' in args)))
  })
})

test('a /7 reading moved to another lot and withheld is not kept waiting for Undo', async () => {
  await withCwd(async (cwd) => {
    const reading = randomUUID()
    const moved: Reply = {
      exact: true,
      ok: true,
      brief: {
        revision: '4',
        entries: [
          { kind: 'lot', lot_id: lotId, observation_set_version: '2', observation_ids: [] },
          {
            kind: 'lot',
            lot_id: randomUUID(),
            observation_set_version: '1',
            observation_ids: [reading],
          },
        ],
        next_page_token: null,
      },
    }
    const { call, proposals } = scripted([moved], [EMPTY_BATCH], [], {
      recordReplies: [{ ok: true, id: reading, revision: '2' }],
    })

    await syntheticLeadTurn(call, leadInput(), cwd, [])

    assert.equal(proposals.length, 0)
    assert.deepEqual((await saved(cwd)).pending, [])
  })
})

test('a capped /7 lot whose only count is on its newest reading states that count', async () => {
  await withCwd(async (cwd) => {
    const photos = notedPhotos(
      Array.from({ length: 99 }, () => LONG_MARKING),
      'abcd',
    )
    const counted = pinned('e', '')
    const {
      call: scripts,
      proposals,
      server,
    } = scripted([], [EMPTY_BATCH], [], {
      notes: notesOf(photos),
      labels: { [counted.versionId]: `Photo 5: ${LONG_MARKING} ×9` },
    })
    const call = viewing(scripts, server, () => LOT_PAGE)

    await syntheticLeadTurn(call, leadInput([...photos, counted]), cwd, [])

    const identity = proposals[0]
    assert.ok(citedIn(identity).length < 100)
    assert.equal((identity.quantity as { value: string }).value, '9')
  })
})

test('a /6 estimate stopped by a removed fallback note is sent with its identity after Undo', async () => {
  await withCwd(async (cwd) => {
    const labelled = pinned('1', '')
    const sealed = pinned('2', 'Resistor 10k')
    const later = { evidenceId: randomUUID(), versionId: randomUUID() }
    const otherLot = randomUUID()
    let version = '1'
    const {
      call: scripts,
      proposals,
      server,
    } = scripted([], [batchView(), batchView(), batchView()], [], {
      lotReplies: [
        { ok: true, id: lotId, revision: '3' },
        { ok: true, id: otherLot, revision: '3' },
      ],
      notes: { [sealed.versionId]: sealed.note },
      labels: {
        [labelled.versionId]: 'Photo 1: Crystal 16 MHz',
        [later.versionId]: 'Photo 3: Crystal 16 MHz ×4',
      },
    })
    let extending = false
    let removed = false
    const call = viewing(
      async (tool, args) => {
        if (removed && tool === 'fetch_evidence' && args.version_id === sealed.versionId) {
          return { ok: false, error: 'media_evidence_removed' }
        }
        const reply = await scripts(tool, args)
        // Review removes the fallback note's photo once the extended identity is accepted.
        const proposal = args.proposal as { subject_id?: string } | undefined
        if (extending && tool === 'propose' && proposal?.subject_id === lotId) {
          removed = true
        }
        return reply
      },
      server,
      () => ({
        ok: true,
        batch: {
          revision: '3',
          lots: [
            { id: lotId, observation_set_version: version },
            { id: otherLot, observation_set_version: '1' },
          ],
        },
      }),
    )
    await syntheticLeadTurn(call, leadInput([labelled, sealed], 6), cwd, [])

    extending = true
    version = '2'
    await syntheticLeadTurn(call, leadInput([labelled, sealed], 6), cwd, [deliveredNotice(later)])
    assert.ok((await saved(cwd)).pending.includes(lotId))
    const before = proposals.length

    extending = false
    removed = false
    await syntheticLeadTurn(call, leadInput([labelled, sealed], 6), cwd, [])

    const after = proposals.slice(before).filter((proposal) => proposal.subject_id === lotId)
    assert.equal(after.length, 2)
    assert.equal((after[1].quantity as { value: string }).value, '4')
  })
})

test('a write refused for a removal is planned again from the readings as they are now', async () => {
  await withCwd(async (cwd) => {
    const second: Photo = {
      evidenceId: randomUUID(),
      versionId: randomUUID(),
      note: 'LED 0603 red',
    }
    const [kept, removed] = [randomUUID(), randomUUID()]
    // Review removes the second photo and corrects the kept reading before the replan reads.
    const survived = page('5', [
      { kind: 'lot', lot_id: lotId, observation_set_version: '2', observation_ids: [kept] },
      { kind: 'observation', observation: { id: kept, revision: '3' } },
    ])
    const {
      call: scripts,
      proposals,
      server,
    } = scripted([], [EMPTY_BATCH], [{ ok: false, error: 'media_evidence_removed' }], {
      recordReplies: [
        { ok: true, id: kept, revision: '2' },
        { ok: true, id: removed, revision: '2' },
      ],
      notes: { [second.versionId]: second.note },
    })
    let removedYet = false
    const call = viewing(
      async (tool, args) => {
        const reply = await scripts(tool, args)
        removedYet ||= reply.error === 'media_evidence_removed'
        return reply
      },
      server,
      () => (removedYet ? survived : LOT_PAGE),
    )

    await syntheticLeadTurn(call, leadInput([PHOTO, second]), cwd, [])

    // The corrected reading is the operator's now, so nothing is left to cite.
    assert.equal(proposals.length, 0)
  })
})

test('a /7 reading in no lot whose photo is still there is not kept waiting for Undo', async () => {
  await withCwd(async (cwd) => {
    const reading = randomUUID()
    // Review moved the reading out of every lot, and the brief withholds it for its text.
    const withheld: Reply = {
      exact: true,
      ok: true,
      brief: {
        revision: '4',
        entries: [
          { kind: 'lot', lot_id: lotId, observation_set_version: '2', observation_ids: [] },
        ],
        next_page_token: null,
      },
    }
    const { call, proposals } = scripted([withheld], [EMPTY_BATCH], [], {
      recordReplies: [{ ok: true, id: reading, revision: '2' }],
    })

    await syntheticLeadTurn(call, leadInput(), cwd, [])

    assert.equal(proposals.length, 0)
    assert.deepEqual((await saved(cwd)).pending, [])
  })
})

test('a count the quantity contract refuses, kept by an earlier release, is not stated', async () => {
  await withCwd(async (cwd) => {
    const { call: scripts, proposals, server } = scripted([], [EMPTY_BATCH], [TOOL_FAILED])
    const call = viewing(scripts, server, () => LOT_PAGE)
    await assert.rejects(
      syntheticLeadTurn(call, leadInput(), cwd, []),
      /synthetic_identity_refused/,
    )
    // The earlier release's checkpoint kept a leading-zero count.
    const memory = (await saved(cwd)) as unknown as {
      observations: Record<string, { quantity?: string }>
    }
    for (const observation of Object.values(memory.observations)) {
      observation.quantity = '05'
    }
    await writeFile(join(cwd, 'synthetic-lead.json'), JSON.stringify(memory))

    await syntheticLeadTurn(call, leadInput(), cwd, [])

    assert.equal(proposals.length, 1)
    assert.equal('quantity' in proposals[0], false)
  })
})

const legacyNotice = () => ({
  id: randomUUID(),
  seq: '2',
  kind: 'revision',
  payload: { fields: ['identity'], reason: 'The operator deleted evidence from this batch.' },
})

test('a /6 estimate made stale by removing its counted photo is sent again after Undo', async () => {
  await withCwd(async (cwd) => {
    const second: Photo = {
      evidenceId: randomUUID(),
      versionId: randomUUID(),
      note: 'LED 0603 red',
    }
    const [counted, survivor] = [randomUUID(), randomUUID()]
    let removed = false
    const {
      call: scripts,
      proposals,
      server,
    } = scripted([], [batchView(), batchView()], [], {
      recordReplies: [
        { ok: true, id: counted, revision: '2' },
        { ok: true, id: survivor, revision: '2' },
      ],
      notes: { [second.versionId]: second.note },
    })
    const call = removing(
      viewing(scripts, server, () =>
        removed
          ? {
              ok: true,
              batch: {
                revision: '6',
                lots: [{ id: lotId, observation_set_version: '2', observation_ids: [survivor] }],
                observations: [{ id: survivor, operator_edited: false }],
              },
            }
          : batchView('1'),
      ),
      PHOTO.versionId,
      () => removed,
    )
    await syntheticLeadTurn(call, leadInput([PHOTO, second], 6), cwd, [])
    assert.ok(proposals.some((proposal) => 'quantity' in proposal))

    removed = true
    await syntheticLeadTurn(call, leadInput([PHOTO, second], 6), cwd, [legacyNotice()])
    assert.deepEqual((await saved(cwd)).pending, [lotId])
    const before = proposals.length

    removed = false
    await syntheticLeadTurn(call, leadInput([PHOTO, second], 6), cwd, [])

    const restated = proposals.slice(before)
    assert.equal(restated.length, 2)
    assert.deepEqual(restated[1].quantity, { value: '5', status: 'estimated' })
    assert.deepEqual((await saved(cwd)).pending, [])
  })
})

test('a /6 estimate that fails after Undo restores its identity is retried on the next turn', async () => {
  await withCwd(async (cwd) => {
    let removed = false
    const {
      call: scripts,
      proposals,
      server,
    } = scripted(
      [],
      [batchView(), batchView()],
      [{ ok: true }, { ok: true }, { ok: true }, TOOL_FAILED],
    )
    const call = removing(
      viewing(scripts, server, () =>
        removed
          ? {
              ok: true,
              batch: {
                revision: '6',
                lots: [{ id: lotId, observation_set_version: '1', observation_ids: [] }],
                observations: [],
              },
            }
          : batchView('1'),
      ),
      PHOTO.versionId,
      () => removed,
    )
    await syntheticLeadTurn(call, leadInput([PHOTO], 6), cwd, [])
    removed = true
    await syntheticLeadTurn(call, leadInput([PHOTO], 6), cwd, [legacyNotice()])
    removed = false
    await assert.rejects(
      syntheticLeadTurn(call, leadInput([PHOTO], 6), cwd, []),
      /synthetic_estimate_refused/,
    )
    const before = proposals.length

    await syntheticLeadTurn(call, leadInput([PHOTO], 6), cwd, [])

    const retried = proposals.slice(before)
    assert.equal(retried.length, 1)
    assert.deepEqual(retried[0].quantity, { value: '5', status: 'estimated' })
    assert.deepEqual((await saved(cwd)).pending, [])
  })
})

test('a /6 estimate refused for a removal states the identity again, though Undo came first', async () => {
  await withCwd(async (cwd) => {
    const {
      call: scripts,
      proposals,
      server,
    } = scripted(
      [],
      [batchView(), batchView()],
      [{ ok: true }, { ok: false, error: 'media_evidence_removed' }],
    )
    // Undo lands before the lead reads again, so the read shows the photo back.
    const call = viewing(scripts, server, () => batchView('1'))

    await syntheticLeadTurn(call, leadInput([PHOTO], 6), cwd, [])

    assert.equal(proposals.length, 3)
    assert.equal('quantity' in proposals[1], false)
    assert.deepEqual(proposals[2].quantity, { value: '5', status: 'estimated' })
    assert.deepEqual((await saved(cwd)).pending, [])
  })
})

test('a /6 count due after a removal is sent after Undo, though another photo gave one meanwhile', async () => {
  await withCwd(async (cwd) => {
    // Photos are read in version order, so the second gives the first estimate; it is removed.
    const fewer = pinned('4', 'LED 0603 red ×5')
    const more = pinned('5', 'LED 0603 red ×10')
    const [survivor, removedReading] = [randomUUID(), randomUUID()]
    let removed = false
    const {
      call: scripts,
      proposals,
      server,
    } = scripted([], [batchView(), batchView()], [], {
      recordReplies: [
        { ok: true, id: survivor, revision: '2' },
        { ok: true, id: removedReading, revision: '2' },
      ],
      notes: { [fewer.versionId]: fewer.note, [more.versionId]: more.note },
    })
    const call = removing(
      viewing(scripts, server, () =>
        removed
          ? {
              ok: true,
              batch: {
                revision: '6',
                lots: [{ id: lotId, observation_set_version: '2', observation_ids: [survivor] }],
                observations: [{ id: survivor, operator_edited: false }],
              },
            }
          : batchView('1'),
      ),
      more.versionId,
      () => removed,
    )
    const quantities = () =>
      proposals.flatMap((proposal) =>
        'quantity' in proposal ? [(proposal.quantity as { value: string }).value] : [],
      )
    await syntheticLeadTurn(call, leadInput([fewer, more], 6), cwd, [])
    assert.deepEqual(quantities(), ['10'])

    removed = true
    await syntheticLeadTurn(call, leadInput([fewer, more], 6), cwd, [legacyNotice()])
    // The surviving photo's count stands in meanwhile.
    assert.deepEqual(quantities(), ['10', '5'])

    removed = false
    await syntheticLeadTurn(call, leadInput([fewer, more], 6), cwd, [])

    assert.equal(quantities().at(-1), '10')
    assert.deepEqual((await saved(cwd)).pending, [])
  })
})

test('a capped lot waiting for Undo keeps what it cites on an unchanged turn', async () => {
  await withCwd(async (cwd) => {
    // Spacing makes a reading long without changing the marking that groups it.
    const long = `LED${' '.repeat(3000)}0603 red`
    const [first, second] = [pinned('1', ''), pinned('2', '')]
    const sealed = pinned('3', 'Resistor 10k')
    const longPhotos = notedPhotos(
      Array.from({ length: 10 }, () => long),
      '56789',
    )
    const photos = [first, second, sealed, ...longPhotos]
    const otherLot = randomUUID()
    let unreadable = true
    let removed = false
    let removedReading = ''
    let version = '1'
    const {
      call: scripts,
      proposals,
      server,
    } = scripted([], [EMPTY_BATCH], [], {
      lotReplies: [
        { ok: true, id: lotId, revision: '3' },
        { ok: true, id: otherLot, revision: '3' },
      ],
      notes: { [sealed.versionId]: sealed.note, ...notesOf(longPhotos) },
      labels: {
        [first.versionId]: 'Photo 1: LED 0603 red',
        [second.versionId]: 'Photo 2: LED 0603 red',
      },
    })
    const call = removing(
      viewing(
        async (tool, args) => {
          // The long photos cannot be read at first, so their readings are new on a later turn.
          const isLong = longPhotos.some((photo) => photo.versionId === args.version_id)
          if (unreadable && tool === 'fetch_evidence' && isLong) {
            return TOOL_FAILED
          }
          const reply = await scripts(tool, args)
          if (tool === 'record_observation' && args.evidence_version_id === second.versionId) {
            removedReading = String(reply.id)
          }
          return reply
        },
        server,
        () => {
          if (removed) {
            withdraw(server, removedReading)
          }
          return page('5', [
            { kind: 'lot', lot_id: lotId, observation_set_version: version },
            { kind: 'lot', lot_id: otherLot, observation_set_version: '1' },
          ])
        },
      ),
      second.versionId,
      () => removed,
    )
    await assert.rejects(syntheticLeadTurn(call, leadInput(photos), cwd, []))
    assert.equal(proposals.filter((proposal) => proposal.subject_id === lotId).length, 1)

    // The long readings extend the lot past the citation budget as the second photo is removed.
    unreadable = false
    removed = true
    version = '2'
    await syntheticLeadTurn(call, leadInput(photos), cwd, [])
    assert.deepEqual((await saved(cwd)).pending, [lotId])
    const stated = proposals.length

    await syntheticLeadTurn(call, leadInput(photos), cwd, [])

    assert.equal(proposals.length, stated)
    assert.deepEqual((await saved(cwd)).pending, [lotId])
  })
})

test('a capped /6 lot sends its due estimate after Undo restores the counted photo', async () => {
  await withCwd(async (cwd) => {
    const photos = notedPhotos(
      Array.from({ length: 99 }, () => LONG_MARKING),
      'abcd',
    )
    const counted = pinned('e', '')
    let removed = false
    let countedReading = ''
    const {
      call: scripts,
      proposals,
      server,
    } = scripted([], [batchView(), batchView()], [], {
      notes: notesOf(photos),
      labels: { [counted.versionId]: `Photo 5: ${LONG_MARKING} ×7` },
    })
    const call = removing(
      viewing(
        async (tool, args) => {
          const reply = await scripts(tool, args)
          if (tool === 'record_observation' && args.evidence_version_id === counted.versionId) {
            countedReading = String(reply.id)
          }
          return reply
        },
        server,
        () => {
          if (!removed) {
            return batchView('1')
          }
          const ids = [...server.observations.keys()].filter((id) => id !== countedReading)
          return {
            ok: true,
            batch: {
              revision: '6',
              lots: [{ id: lotId, observation_set_version: '2', observation_ids: ids }],
              observations: ids.map((id) => ({ id, operator_edited: false })),
            },
          }
        },
      ),
      counted.versionId,
      () => removed,
    )
    const quantities = () =>
      proposals.flatMap((proposal) =>
        'quantity' in proposal ? [(proposal.quantity as { value: string }).value] : [],
      )
    await syntheticLeadTurn(call, leadInput([...photos, counted], 6), cwd, [])
    assert.deepEqual(quantities(), ['7'])

    removed = true
    await syntheticLeadTurn(call, leadInput([...photos, counted], 6), cwd, [legacyNotice()])
    assert.deepEqual((await saved(cwd)).pending, [lotId])

    removed = false
    await syntheticLeadTurn(call, leadInput([...photos, counted], 6), cwd, [])

    assert.deepEqual(quantities(), ['7', '7'])
    assert.deepEqual((await saved(cwd)).pending, [])
  })
})

test('a /6 note that cannot be read for a reading the limits leave out does not stop the lot', async () => {
  await withCwd(async (cwd) => {
    const photos = notedPhotos(
      Array.from({ length: 100 }, () => LONG_MARKING),
      'abcd',
    )
    const tail = photos.at(-1)!
    let formed = false
    const {
      call: scripts,
      proposals,
      server,
    } = scripted([], [batchView(), batchView()], [], {
      notes: notesOf(photos),
    })
    const call = viewing(
      async (tool, args) => {
        if (formed && tool === 'fetch_evidence' && args.version_id === tail.versionId) {
          return TOOL_FAILED
        }
        const reply = await scripts(tool, args)
        formed ||= tool === 'propose_lot'
        return reply
      },
      server,
      () => batchView('1'),
    )

    await syntheticLeadTurn(call, leadInput(photos, 6), cwd, [])

    assert.equal(proposals.length, 1)
    assert.deepEqual((await saved(cwd)).pending, [])
  })
})

test('a /6 note that cannot be read for a reading the identity would cite keeps the lot pending', async () => {
  await withCwd(async (cwd) => {
    const photos = notedPhotos(
      Array.from({ length: 100 }, () => LONG_MARKING),
      'abcd',
    )
    const head = photos[0]
    let formed = false
    const {
      call: scripts,
      proposals,
      server,
    } = scripted([], [batchView(), batchView()], [], {
      notes: notesOf(photos),
    })
    const call = viewing(
      async (tool, args) => {
        if (formed && tool === 'fetch_evidence' && args.version_id === head.versionId) {
          return TOOL_FAILED
        }
        const reply = await scripts(tool, args)
        formed ||= tool === 'propose_lot'
        return reply
      },
      server,
      () => batchView('1'),
    )

    await assert.rejects(
      syntheticLeadTurn(call, leadInput(photos, 6), cwd, []),
      /synthetic_note_unread/,
    )

    assert.equal(proposals.length, 0)
    assert.deepEqual((await saved(cwd)).pending, [lotId])
  })
})

test('a capped /6 label-only lot whose fallback note is removed sends its estimate after Undo', async () => {
  await withCwd(async (cwd) => {
    // Spacing makes a label long without changing the marking that groups it.
    const spaced = `LED${' '.repeat(230)}0603 red`
    const counted = pinned('1', '')
    const sealed = pinned('2', 'Resistor 10k')
    const later = Array.from({ length: 70 }, () => ({
      evidenceId: randomUUID(),
      versionId: randomUUID(),
    }))
    const otherLot = randomUUID()
    let removed = false
    let version = '1'
    const {
      call: scripts,
      proposals,
      server,
    } = scripted([], [batchView(), batchView()], [], {
      lotReplies: [
        { ok: true, id: lotId, revision: '3' },
        { ok: true, id: otherLot, revision: '3' },
      ],
      notes: { [sealed.versionId]: sealed.note },
      labels: {
        [counted.versionId]: 'Photo 1: LED 0603 red ×7',
        ...Object.fromEntries(
          later.map((photo, index) => [photo.versionId, `Photo ${index + 3}: ${spaced}`]),
        ),
      },
    })
    const call = removing(
      viewing(scripts, server, () => ({
        ok: true,
        batch: {
          revision: '3',
          lots: [
            { id: lotId, observation_set_version: version },
            { id: otherLot, observation_set_version: '1' },
          ],
        },
      })),
      sealed.versionId,
      () => removed,
    )
    const quantities = () =>
      proposals.flatMap((proposal) =>
        'quantity' in proposal ? [(proposal.quantity as { value: string }).value] : [],
      )
    await syntheticLeadTurn(call, leadInput([counted, sealed], 6), cwd, [])
    assert.deepEqual(quantities(), ['7'])

    // Seventy uncounted photos extend the lot past the citation budget as the fallback note's
    // photo is removed.
    removed = true
    version = '2'
    await syntheticLeadTurn(call, leadInput([counted, sealed], 6), cwd, later.map(deliveredNotice))
    assert.ok((await saved(cwd)).pending.includes(lotId))

    removed = false
    await syntheticLeadTurn(call, leadInput([counted, sealed], 6), cwd, [])

    assert.deepEqual(quantities(), ['7', '7'])
  })
})

test('a /6 estimate check that finds a photo removed replans, though another read of it failed', async () => {
  await withCwd(async (cwd) => {
    // Two readings of one photo: Review removes it after the identity, and one of the two
    // estimate-time fetches fails outright.
    const twice: Photo = { ...pinned('6', ''), note: 'LED 0603 red ×5; LED 0603 red' }
    let identified = false
    let fetched = 0
    const {
      call: scripts,
      proposals,
      server,
    } = scripted([], [batchView(), batchView()], [], {
      notes: { [twice.versionId]: twice.note },
    })
    const call = viewing(
      async (tool, args) => {
        if (identified && tool === 'fetch_evidence') {
          fetched += 1
          return fetched === 1 ? TOOL_FAILED : { ok: false, error: 'media_evidence_removed' }
        }
        const reply = await scripts(tool, args)
        identified ||= tool === 'propose'
        return reply
      },
      server,
      () => batchView('1'),
    )

    await syntheticLeadTurn(call, leadInput([twice], 6), cwd, [])

    assert.equal(proposals.length, 1)
    assert.equal('quantity' in proposals[0], false)
    assert.deepEqual((await saved(cwd)).pending, [lotId])
  })
})

test('a /6 stand-in estimate that fails while the counted photo is removed is retried alone', async () => {
  await withCwd(async (cwd) => {
    const fewer = pinned('4', 'LED 0603 red ×5')
    const more = pinned('5', 'LED 0603 red ×10')
    const [survivor, removedReading] = [randomUUID(), randomUUID()]
    let removed = false
    let failStandIn = true
    const {
      call: scripts,
      proposals,
      server,
    } = scripted([], [batchView(), batchView()], [], {
      recordReplies: [
        { ok: true, id: survivor, revision: '2' },
        { ok: true, id: removedReading, revision: '2' },
      ],
      notes: { [fewer.versionId]: fewer.note, [more.versionId]: more.note },
    })
    const call = removing(
      viewing(
        async (tool, args) => {
          const proposal = args.proposal as { quantity?: { value: string } } | undefined
          if (removed && failStandIn && tool === 'propose' && proposal?.quantity?.value === '5') {
            failStandIn = false
            return TOOL_FAILED
          }
          return scripts(tool, args)
        },
        server,
        () =>
          removed
            ? {
                ok: true,
                batch: {
                  revision: '6',
                  lots: [{ id: lotId, observation_set_version: '2', observation_ids: [survivor] }],
                  observations: [{ id: survivor, operator_edited: false }],
                },
              }
            : batchView('1'),
      ),
      more.versionId,
      () => removed,
    )
    await syntheticLeadTurn(call, leadInput([fewer, more], 6), cwd, [])

    removed = true
    await assert.rejects(
      syntheticLeadTurn(call, leadInput([fewer, more], 6), cwd, [legacyNotice()]),
      /synthetic_estimate_refused/,
    )
    const before = proposals.length

    await syntheticLeadTurn(call, leadInput([fewer, more], 6), cwd, [])

    const retried = proposals.slice(before)
    assert.equal(retried.length, 1)
    assert.deepEqual(retried[0].quantity, { value: '5', status: 'estimated' })
  })
})

test('a /6 lot whose counted reading Undo restores corrected sends no stand-in count on extension', async () => {
  await withCwd(async (cwd) => {
    const fewer = pinned('4', 'LED 0603 red ×5')
    const more = pinned('5', 'LED 0603 red ×10')
    const later = { evidenceId: randomUUID(), versionId: randomUUID() }
    const [survivor, removedReading] = [randomUUID(), randomUUID()]
    let stage: 'live' | 'removed' | 'corrected' = 'live'
    let version = '3'
    const {
      call: scripts,
      proposals,
      server,
    } = scripted([], [batchView(), batchView()], [], {
      recordReplies: [
        { ok: true, id: survivor, revision: '2' },
        { ok: true, id: removedReading, revision: '2' },
      ],
      notes: { [fewer.versionId]: fewer.note, [more.versionId]: more.note },
      labels: { [later.versionId]: 'Photo 9: LED 0603 red' },
    })
    const listing = (ids: string[], set: string): Reply => ({
      ok: true,
      batch: {
        revision: '6',
        lots: [{ id: lotId, observation_set_version: set, observation_ids: ids }],
        observations: ids.map((id) => ({ id, operator_edited: id === removedReading })),
      },
    })
    const call = removing(
      viewing(scripts, server, () => {
        if (stage === 'live') {
          return batchView('1')
        }
        if (stage === 'removed') {
          return listing([survivor], '2')
        }
        return listing([...server.observations.keys()], version)
      }),
      more.versionId,
      () => stage === 'removed',
    )
    const quantities = () =>
      proposals.flatMap((proposal) =>
        'quantity' in proposal ? [(proposal.quantity as { value: string }).value] : [],
      )
    await syntheticLeadTurn(call, leadInput([fewer, more], 6), cwd, [])
    stage = 'removed'
    await syntheticLeadTurn(call, leadInput([fewer, more], 6), cwd, [legacyNotice()])
    assert.deepEqual(quantities(), ['10', '5'])

    // Undo brings the counted photo back, but Review has corrected its reading.
    stage = 'corrected'
    await syntheticLeadTurn(call, leadInput([fewer, more], 6), cwd, [])
    const before = proposals.length

    version = '4'
    await syntheticLeadTurn(call, leadInput([fewer, more], 6), cwd, [deliveredNotice(later)])

    assert.ok(proposals.length > before)
    assert.deepEqual(quantities(), ['10', '5'])
  })
})

test('a /6 estimate check that finds the only reading removed does not fail on its fallback note', async () => {
  await withCwd(async (cwd) => {
    // The sealed photo is read first, so its lot forms and is published before the labelled one.
    const sealed = pinned('1', 'Resistor 10k')
    const labelled = pinned('2', '')
    const otherLot = randomUUID()
    const {
      call: scripts,
      proposals,
      server,
    } = scripted([], [batchView(), batchView(), batchView()], [], {
      lotReplies: [
        { ok: true, id: otherLot, revision: '3' },
        { ok: true, id: lotId, revision: '3' },
      ],
      notes: { [sealed.versionId]: sealed.note },
      labels: { [labelled.versionId]: 'Photo 1: Crystal 16 MHz ×4' },
    })
    // Review removes the labelled photo once its identity is accepted; the fallback's fetch fails.
    let removed = false
    const call = viewing(
      async (tool, args) => {
        if (removed && tool === 'fetch_evidence' && args.version_id === labelled.versionId) {
          return { ok: false, error: 'media_evidence_removed' }
        }
        if (removed && tool === 'fetch_evidence') {
          return TOOL_FAILED
        }
        const reply = await scripts(tool, args)
        const proposal = args.proposal as { subject_id?: string } | undefined
        removed ||= tool === 'propose' && proposal?.subject_id === lotId
        return reply
      },
      server,
      () => ({
        ok: true,
        batch: {
          revision: '3',
          lots: [
            { id: lotId, observation_set_version: '1' },
            { id: otherLot, observation_set_version: '1' },
          ],
        },
      }),
    )

    await syntheticLeadTurn(call, leadInput([sealed, labelled], 6), cwd, [])

    const ours = proposals.filter((proposal) => proposal.subject_id === lotId)
    assert.equal(ours.length, 1)
    assert.equal('quantity' in ours[0], false)
    assert.ok((await saved(cwd)).pending.includes(lotId))
  })
})

test('a capped /6 lot whose other photo a note check finds removed keeps its estimate', async () => {
  await withCwd(async (cwd) => {
    const counted = pinned('1', 'LED 0603 red ×7')
    const other = pinned('2', 'LED 0603 red')
    // Spacing makes a label long without changing the marking that groups it.
    const spaced = `LED${' '.repeat(230)}0603 red`
    const later = Array.from({ length: 90 }, () => ({
      evidenceId: randomUUID(),
      versionId: randomUUID(),
    }))
    let version = '1'
    let removed = false
    const {
      call: scripts,
      proposals,
      server,
    } = scripted([], [batchView(), batchView()], [], {
      notes: { [counted.versionId]: counted.note, [other.versionId]: other.note },
      labels: Object.fromEntries(
        later.map((photo, index) => [photo.versionId, `Photo ${index + 3}: ${spaced}`]),
      ),
    })
    // Review removes the other photo after the lead reads the batch, so only its note check
    // finds out.
    const call = removing(
      viewing(scripts, server, () => batchView(version)),
      other.versionId,
      () => removed,
    )
    const quantities = () =>
      proposals.flatMap((proposal) =>
        'quantity' in proposal ? [(proposal.quantity as { value: string }).value] : [],
      )
    await syntheticLeadTurn(call, leadInput([counted, other], 6), cwd, [])
    assert.deepEqual(quantities(), ['7'])

    version = '2'
    removed = true
    await syntheticLeadTurn(call, leadInput([counted, other], 6), cwd, later.map(deliveredNotice))

    assert.deepEqual(quantities(), ['7', '7'])
  })
})

test('a /6 estimate left pending is not replaced by an older count once its reading is corrected', async () => {
  await withCwd(async (cwd) => {
    const fewer = pinned('4', 'LED 0603 red ×5')
    const later = { evidenceId: randomUUID(), versionId: randomUUID() }
    let laterReading = ''
    let stage: 'first' | 'extended' | 'corrected' = 'first'
    const {
      call: scripts,
      proposals,
      server,
    } = scripted([], [batchView(), batchView()], [], {
      notes: { [fewer.versionId]: fewer.note },
      labels: { [later.versionId]: 'Photo 9: LED 0603 red ×10' },
    })
    const call = viewing(
      async (tool, args) => {
        const proposal = args.proposal as { quantity?: { value: string } } | undefined
        if (stage === 'extended' && tool === 'propose' && proposal?.quantity?.value === '10') {
          return TOOL_FAILED
        }
        const reply = await scripts(tool, args)
        if (tool === 'record_observation' && args.evidence_version_id === later.versionId) {
          laterReading = String(reply.id)
        }
        return reply
      },
      server,
      () => {
        if (stage !== 'corrected') {
          return batchView(stage === 'first' ? '1' : '2')
        }
        // Review corrects the later reading's count.
        const ids = [...server.observations.keys()]
        return {
          ok: true,
          batch: {
            revision: '6',
            lots: [{ id: lotId, observation_set_version: '3', observation_ids: ids }],
            observations: ids.map((id) => ({ id, operator_edited: id === laterReading })),
          },
        }
      },
    )
    const quantities = () =>
      proposals.flatMap((proposal) =>
        'quantity' in proposal ? [(proposal.quantity as { value: string }).value] : [],
      )
    await syntheticLeadTurn(call, leadInput([fewer], 6), cwd, [])
    assert.deepEqual(quantities(), ['5'])

    stage = 'extended'
    await assert.rejects(
      syntheticLeadTurn(call, leadInput([fewer], 6), cwd, [deliveredNotice(later)]),
      /synthetic_estimate_refused/,
    )

    stage = 'corrected'
    await syntheticLeadTurn(call, leadInput([fewer], 6), cwd, [])

    assert.deepEqual(quantities(), ['5'])
  })
})

test('a /6 fallback note on a photo a reading check found removed is not fetched again', async () => {
  await withCwd(async (cwd) => {
    const labelled = pinned('1', '')
    const sealed = pinned('2', 'Crystal 16 MHz')
    let removed = false
    let refused = false
    const {
      call: scripts,
      proposals,
      server,
    } = scripted([], [batchView(), batchView()], [], {
      notes: { [sealed.versionId]: sealed.note },
      labels: { [labelled.versionId]: 'Photo 1: Crystal 16 MHz' },
    })
    // Review removes the sealed photo after the lead reads the batch; a second fetch of it fails.
    const call = viewing(
      async (tool, args) => {
        if (removed && tool === 'fetch_evidence' && args.version_id === sealed.versionId) {
          if (refused) {
            return TOOL_FAILED
          }
          refused = true
          return { ok: false, error: 'media_evidence_removed' }
        }
        return scripts(tool, args)
      },
      server,
      () => batchView(removed ? '2' : '1'),
    )
    await syntheticLeadTurn(call, leadInput([labelled, sealed], 6), cwd, [])
    const stated = proposals.length

    removed = true
    await syntheticLeadTurn(call, leadInput([labelled, sealed], 6), cwd, [legacyNotice()])

    assert.equal(proposals.length, stated)
    assert.deepEqual((await saved(cwd)).pending, [lotId])
  })
})

test('a /6 Undo mark on a reading whose note Review then changed sends no stand-in count again', async () => {
  await withCwd(async (cwd) => {
    const fewer = pinned('4', 'LED 0603 red ×5')
    const more = pinned('5', 'LED 0603 red ×10')
    const later = { evidenceId: randomUUID(), versionId: randomUUID() }
    const [survivor, removedReading] = [randomUUID(), randomUUID()]
    let stage: 'live' | 'removed' | 'restored' = 'live'
    let version = '3'
    const notes: Record<string, string> = {
      [fewer.versionId]: fewer.note,
      [more.versionId]: more.note,
    }
    const {
      call: scripts,
      proposals,
      server,
    } = scripted([], [batchView(), batchView()], [], {
      recordReplies: [
        { ok: true, id: survivor, revision: '2' },
        { ok: true, id: removedReading, revision: '2' },
      ],
      notes,
      labels: { [later.versionId]: 'Photo 9: LED 0603 red' },
    })
    const listing = (ids: string[], set: string): Reply => ({
      ok: true,
      batch: {
        revision: '6',
        lots: [{ id: lotId, observation_set_version: set, observation_ids: ids }],
        observations: ids.map((id) => ({ id, operator_edited: false })),
      },
    })
    const call = removing(
      viewing(scripts, server, () => {
        if (stage === 'live') {
          return batchView('1')
        }
        return stage === 'removed'
          ? listing([survivor], '2')
          : listing([...server.observations.keys()], version)
      }),
      more.versionId,
      () => stage === 'removed',
    )
    const quantities = () =>
      proposals.flatMap((proposal) =>
        'quantity' in proposal ? [(proposal.quantity as { value: string }).value] : [],
      )
    await syntheticLeadTurn(call, leadInput([fewer, more], 6), cwd, [])
    stage = 'removed'
    await syntheticLeadTurn(call, leadInput([fewer, more], 6), cwd, [legacyNotice()])
    assert.deepEqual(quantities(), ['10', '5'])

    // Undo brings the counted photo back, and Review edits its note before the lead runs.
    stage = 'restored'
    notes[more.versionId] = 'LED 0603 red'
    await syntheticLeadTurn(call, leadInput([fewer, more], 6), cwd, [])

    version = '4'
    await syntheticLeadTurn(call, leadInput([fewer, more], 6), cwd, [deliveredNotice(later)])

    assert.deepEqual(quantities(), ['10', '5'])
  })
})

test('a /6 estimate refused for a removal is not sent again over a later operator edit', async () => {
  await withCwd(async (cwd) => {
    const counted = pinned('1', 'LED 0603 red ×5')
    const plain = pinned('2', 'LED 0603 red')
    const later = { evidenceId: randomUUID(), versionId: randomUUID() }
    const [countedReading, plainReading] = [randomUUID(), randomUUID()]
    let laterReading = ''
    let stage: 'first' | 'extended' | 'removed' | 'restored' = 'first'
    const {
      call: scripts,
      proposals,
      server,
    } = scripted([], [batchView(), batchView()], [], {
      recordReplies: [
        { ok: true, id: countedReading, revision: '2' },
        { ok: true, id: plainReading, revision: '2' },
      ],
      notes: { [counted.versionId]: counted.note, [plain.versionId]: plain.note },
      labels: { [later.versionId]: 'Photo 3: LED 0603 red ×10' },
    })
    // Review removes the counted photo just before the new estimate, and corrects the later
    // reading before the lead reads again.
    const view = (): Reply => {
      if (stage === 'first' || stage === 'extended') {
        return batchView(stage === 'first' ? '1' : '2')
      }
      const ids = [...server.observations.keys()].filter(
        (id) => stage === 'restored' || id !== countedReading,
      )
      return {
        ok: true,
        batch: {
          revision: '6',
          lots: [
            {
              id: lotId,
              observation_set_version: stage === 'removed' ? '3' : '4',
              observation_ids: ids,
            },
          ],
          observations: ids.map((id) => ({ id, operator_edited: id === laterReading })),
        },
      }
    }
    const call = removing(
      viewing(
        async (tool, args) => {
          const proposal = args.proposal as { quantity?: { value: string } } | undefined
          if (stage === 'extended' && tool === 'propose' && proposal?.quantity?.value === '10') {
            stage = 'removed'
            return { ok: false, error: 'media_evidence_removed' }
          }
          const reply = await scripts(tool, args)
          if (tool === 'record_observation' && args.evidence_version_id === later.versionId) {
            laterReading = String(reply.id)
          }
          return reply
        },
        server,
        view,
      ),
      counted.versionId,
      () => stage === 'removed',
    )
    const quantities = () =>
      proposals.flatMap((proposal) =>
        'quantity' in proposal ? [(proposal.quantity as { value: string }).value] : [],
      )
    await syntheticLeadTurn(call, leadInput([counted, plain], 6), cwd, [])
    assert.deepEqual(quantities(), ['5'])

    stage = 'extended'
    await syntheticLeadTurn(call, leadInput([counted, plain], 6), cwd, [deliveredNotice(later)])
    assert.deepEqual(quantities(), ['5'])
    assert.deepEqual((await saved(cwd)).pending, [lotId])

    stage = 'restored'
    await syntheticLeadTurn(call, leadInput([counted, plain], 6), cwd, [])

    // The operator edited the newest count, so the lot's count is theirs.
    assert.deepEqual(quantities(), ['5'])
    assert.deepEqual((await saved(cwd)).pending, [])
  })
})

test('a retired /6 lot keeps nothing held for it in the checkpoint', async () => {
  await withCwd(async (cwd) => {
    let retired = false
    const { call: scripts, server } = scripted([], [batchView(), batchView()])
    const call = viewing(scripts, server, () => ({
      ok: true,
      batch: {
        revision: '3',
        lots: [{ id: lotId, observation_set_version: '1', ...(retired ? { retired: true } : {}) }],
      },
    }))
    await syntheticLeadTurn(call, leadInput([PHOTO], 6), cwd, [])
    const held = async () => {
      const memory = (await saved(cwd)) as unknown as Record<string, Record<string, string>>
      return ['estimateFrom', 'estimateDue', 'estimatePending', 'selectedFrom', 'proposalLots']
        .flatMap((field) => Object.entries(memory[field] ?? {}))
        .filter(([key, value]) => key === lotId || value === lotId)
    }
    assert.ok((await held()).length > 0)

    retired = true
    await syntheticLeadTurn(call, leadInput([PHOTO], 6), cwd, [legacyNotice()])

    assert.deepEqual(await held(), [])
  })
})

/** A seeded generator, so a failing sequence can be replayed from its seed. */
function seeded(seed: number) {
  let state = seed >>> 0
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  const pick = <T>(items: T[]): T => items[Math.floor(next() * items.length)]
  return { next, pick }
}

type Injection = 'fetch' | 'identity' | 'estimate' | 'race'

interface WorldPhoto {
  evidenceId: string
  /** The note or label as it is now. */
  text: string
  label: boolean
  removed: boolean
  /** The note sealed with the input, for a sealed photo. */
  sealed?: string
}

interface WorldProposal {
  id: string
  lot: string
  kind: 'identity' | 'estimate'
  cited: string[]
  notes: string[]
  value?: string
  stale: boolean
  // Made stale by a removal Review undid before the lead looked again, which `/6` cannot see (#393).
  raced?: string
}

/**
 * A batch Review changes, served as `/6` or `/7` reads, that checks each proposal the lead makes
 * against what it may cite at that moment. It keeps every accepted proposal, marking one stale as
 * the server does: on removing a photo it cites or relies on the note of and, under `/7`, on
 * editing that note or a reading it cites, which the next notice reports.
 */
function reviewWorld(rng: ReturnType<typeof seeded>, log: string[], mode: 6 | 7) {
  const photos = new Map<string, WorldPhoto>()
  const readings = new Map<
    string,
    {
      versionId: string
      text: string
      count?: string
      edited: boolean
      // A batch read has listed the edit; one on a photo removed first is not seen (#394).
      editSeen?: boolean
      revision: string
    }
  >()
  const lots = new Map<string, string[]>()
  const lotOfKey = new Map<string, string>()
  const versions = new Map<string, string>()
  const proposals: WorldProposal[] = []
  const violations: string[] = []
  const writes: string[] = []
  const staleChanges: Record<string, unknown>[] = []
  let revision = 3
  let injection: Injection | undefined
  // A Review event that lands between a `/6` identity and its estimate.
  let midway: (() => void) | undefined
  // The revision of the lead's last batch read.
  let readAt = 0
  // Lots touched by an edit the server neither announces nor stales, until the lead next writes
  // for them: their proposals stay current as they are, so only the identity's staleness is checked.
  const quiet = new Set<string>()
  const markQuiet = () => [...lots.keys()].forEach((lot) => quiet.add(lot))
  // Photos removed when the current turn started.
  let removedAtStart = new Set<string>()
  let fired = false

  const short = (versionId: string) => versionId.slice(0, 1)
  const photoOf = (id: string) => short(readings.get(id)!.versionId)
  const live = (id: string) => !photos.get(readings.get(id)!.versionId)!.removed
  const citableIf = (id: string, ignoreEdit: boolean) => {
    const reading = readings.get(id)
    return (
      reading !== undefined &&
      live(id) &&
      (ignoreEdit || !reading.edited) &&
      photos.get(reading.versionId)!.text === reading.text
    )
  }
  const citable = (id: string) => citableIf(id, false)
  // A live sealed photo's note as it is now: saving a changed note gives it a new id.
  const noteNow = (versionId: string) => {
    const photo = photos.get(versionId)!
    return photo.sealed !== undefined && !photo.removed && photo.text.trim()
      ? {
          id: noteIdOf({ evidenceId: photo.evidenceId, versionId, note: photo.text }),
          digest: sha256Hex(photo.text),
        }
      : undefined
  }

  // The reading a lot's count should come from: its newest citable one with a count, recorded
  // after any the operator has edited, whose count is then theirs.
  const expected = (lot: string) => {
    const order = [...readings.keys()].filter((id) => lots.get(lot)!.includes(id))
    const lastEdit = order.findLastIndex((id) => readings.get(id)!.edited)
    return order
      .slice(lastEdit + 1)
      .findLast((id) => citable(id) && readings.get(id)!.count !== undefined)
  }

  const makeStale = (affected: (proposal: WorldProposal) => boolean, raced?: string) => {
    for (const proposal of proposals.filter((each) => !each.stale && affected(each))) {
      proposal.stale = true
      proposal.raced = raced
      staleChanges.push({
        kind: 'proposal',
        proposal_id: proposal.id,
        proposal_kind: mode === 7 ? 'examine-identity/1' : 'bench-intake-proposal/5',
        state: 'stale',
        reason: 'evidence_changed',
      })
    }
  }
  const onPhoto = (versionId: string) => (proposal: WorldProposal) =>
    proposal.cited.some((id) => readings.get(id)?.versionId === versionId) ||
    proposal.notes.includes(noteNow(versionId)?.id ?? '')

  // A removal stales every current proposal citing the photo, a reading on it or its note, and
  // sends a revision notice (processing/currentness.ts, evidenceRemoved).
  const remove = (versionId: string, raced = false) => {
    makeStale(onPhoto(versionId), raced ? versionId : undefined)
    photos.get(versionId)!.removed = true
    staleChanges.push({
      kind: 'evidence',
      evidence_id: photos.get(versionId)!.evidenceId,
      removed: true,
    })
    revision += 1
  }
  const restore = (versionId: string) => {
    photos.get(versionId)!.removed = false
    revision += 1
  }
  // Under `/7` an edit makes what relies on the note or reading stale; `/6` is not told why.
  // A note edit stales nothing and sends no notice (media/edit.ts, evidence_note); a `/7`
  // proposal citing the replaced note is refused instead (agents/tools/handlers.ts).
  const editNote = (versionId: string, text: string) => {
    markQuiet()
    const photo = photos.get(versionId)!
    if (photo.sealed !== undefined && photo.text !== photo.sealed && text === photo.sealed) {
      reverted.add(versionId)
    }
    photo.text = text
    revision += 1
  }
  // An operator edit stales and reports only a `/7` session's proposals; a `/6` one is left as it
  // was (processing/currentness.ts, observationCorrected), and its writes are not checked against
  // observation revisions (agents/tools/handlers.ts, requireCurrentReliance).
  const editReading = (id: string) => {
    if (mode === 6) {
      markQuiet()
    }
    if (mode === 7) {
      makeStale((proposal) => proposal.cited.includes(id))
    }
    readings.get(id)!.edited = true
    revision += 1
    readings.get(id)!.revision = String(revision)
  }

  const lotEntries = () =>
    [...lots].map(([id, members]) => {
      const ids = members.filter(live)
      // A set's version changes only when an observation joins or leaves the lot, not when Review
      // hides one (capture/evidence-observations.ts, bumpObservationSet).
      const set = `${id}:${members.join(',')}`
      if (!versions.has(set)) {
        versions.set(set, String(versions.size + 1))
      }
      return { id, version: versions.get(set)!, ids }
    })

  const view = (): Reply => {
    const listed = [...readings].filter(([id]) => live(id))
    if (mode === 6) {
      return {
        ok: true,
        batch: {
          revision: String(revision),
          lots: lotEntries().map((lot) => ({
            id: lot.id,
            observation_set_version: lot.version,
            observation_ids: lot.ids,
          })),
          observations: listed.map(([id, reading]) => ({ id, operator_edited: reading.edited })),
        },
      }
    }
    const notes = [...photos.keys()].flatMap((versionId) => {
      const note = noteNow(versionId)
      return note
        ? [
            {
              kind: 'note',
              evidence_id: photos.get(versionId)!.evidenceId,
              note_id: note.id,
              text_sha256: note.digest,
            },
          ]
        : []
    })
    return page(String(revision), [
      ...lotEntries().map((lot) => ({
        kind: 'lot',
        lot_id: lot.id,
        observation_set_version: lot.version,
        observation_ids: lot.ids,
      })),
      ...listed.map(([id, reading]) => ({
        kind: 'observation',
        observation: { id, revision: reading.revision, operator_edited: reading.edited },
      })),
      ...notes,
    ])
  }

  const propose = (proposal: Record<string, unknown>): Reply => {
    const lot = String(proposal.subject_id)
    const sources = (proposal.relies_on as { sources: Record<string, unknown>[] }).sources
    const cited = sources
      .filter((source) => source.kind === 'evidence_observation')
      .map((source) => String(source.evidence_observation_id))
    const notes = sources.filter((source) => source.kind === 'note')
    // `/6` checks no revision, so a reading edited since the lead's last read is taken; its next
    // read must leave it out, which the settled checks confirm.
    const unseenEdit = (id: string) =>
      mode === 6 &&
      readings.get(id)!.edited &&
      Number(readings.get(id)!.revision) > readAt &&
      citableIf(id, true)
    for (const id of cited.filter((id) => !citable(id) && !unseenEdit(id))) {
      violations.push(`a proposal cites ${photoOf(id)}, which cannot be cited`)
    }
    for (const note of notes) {
      const current = [...photos.keys()].some((versionId) => {
        const now = noteNow(versionId)
        return now?.id === note.note_id && now?.digest === note.text_sha256
      })
      if (!current) {
        violations.push('a proposal relies on a note that is removed or replaced')
      }
    }
    const value = (proposal.quantity as { value: string } | undefined)?.value
    const supplier =
      value === undefined ? undefined : cited.find((id) => readings.get(id)?.count === value)
    if (value !== undefined && !supplier) {
      violations.push(`an estimate of ${value} cites no reading with that count`)
    }
    const order = [...readings.keys()].filter((id) => lots.get(lot)?.includes(id))
    const lastEdit = order.findLastIndex((id) => readings.get(id)!.editSeen)
    if (supplier && order.indexOf(supplier) < lastEdit) {
      violations.push(`an estimate of ${value} takes a count from before the operator's edit`)
    }
    const kind = mode === 7 || value === undefined ? 'identity' : 'estimate'
    if (!fired && injection === (value === undefined ? 'identity' : 'estimate')) {
      fired = true
      return TOOL_FAILED
    }
    if (!fired && injection === 'race' && value !== undefined) {
      fired = true
      remove(readings.get(rng.pick(cited))!.versionId, true)
      return { ok: false, error: 'media_evidence_removed' }
    }
    writes.push('propose')
    quiet.delete(lot)
    const id = randomUUID()
    proposals.push({
      id,
      lot,
      kind,
      cited,
      notes: notes.map((note) => String(note.note_id)),
      value,
      stale: false,
    })
    const name = lots.size > 1 ? `${[...lots.keys()].indexOf(lot) ? 'crystal' : 'led'} ` : ''
    log.push(
      `  → ${name}${kind === 'estimate' ? 'estimate' : 'identity'} citing ${cited.map(photoOf).join(',')}${
        value === undefined ? '' : ` with ${value} from ${photoOf(supplier!)}`
      }`,
    )
    if (kind === 'identity' && mode === 6 && midway) {
      const event = midway
      midway = undefined
      event()
    }
    return { ok: true, id }
  }

  const call = async (name: string, args: Record<string, unknown>): Promise<Reply> => {
    switch (name) {
      case 'read_batch':
        readAt = revision
        for (const [id, reading] of readings) {
          reading.editSeen ||= reading.edited && live(id)
        }
        return view()
      case 'fetch_evidence': {
        if (!fired && injection === 'fetch') {
          fired = true
          return TOOL_FAILED
        }
        const photo = photos.get(String(args.version_id))!
        if (photo.removed) {
          return { ok: false, error: 'media_evidence_removed' }
        }
        const pages = { pages: [{ page: 1, width: 100, height: 100 }] }
        return photo.label
          ? { ok: true, ...pages, evidence_label: photo.text }
          : { ok: true, ...pages, evidence_note: photo.text }
      }
      case 'record_observation': {
        const versionId = String(args.evidence_version_id)
        const text = photos.get(versionId)!.text
        const id = randomUUID()
        const count = /×(\d+)/.exec(text)?.[1]
        readings.set(id, { versionId, text, count, edited: false, revision: String(revision) })
        writes.push(name)
        return { ok: true, id, revision: String(revision) }
      }
      case 'propose_lot': {
        // TODO(#401): always forms the lot as asked; the server can refuse as stale or suggest.
        const existing = args.lot_id ? String(args.lot_id) : lotOfKey.get(String(args.label))
        const id = existing ?? (lots.size ? randomUUID() : lotId)
        lotOfKey.set(String(args.label ?? ''), id)
        const members = lots.get(id) ?? []
        lots.set(id, [
          ...members,
          ...(args.observation_ids as string[]).filter((each) => !members.includes(each)),
        ])
        writes.push(name)
        return { ok: true, id, revision: String(revision) }
      }
      case 'propose':
        return propose(args.proposal as Record<string, unknown>)
      default:
        throw new Error(`unexpected tool ${name}`)
    }
  }

  // What a lead should have stated once Review has settled: each lot it can name has a current
  // identity citing every reading that can be cited, and the count of the newest one.
  const noteToCite = () =>
    [...photos.values()].some(
      (photo) => photo.sealed !== undefined && !photo.removed && photo.text === photo.sealed,
    )
  // Photos whose note was edited back to the text sealed after it had changed (#397).
  const reverted = new Set<string>()
  const revertedIn = (members: string[]) =>
    members.some((id) => reverted.has(readings.get(id)!.versionId)) ||
    (!members.some((id) => photos.get(readings.get(id)!.versionId)!.sealed !== undefined) &&
      reverted.size > 0)
  const settledViolations = () => {
    const found: string[] = []
    for (const [lot, members] of lots) {
      const citableMembers = members.filter(citable)
      if (!citableMembers.length || !noteToCite() || revertedIn(members)) {
        continue
      }
      const of = (kind: WorldProposal['kind']) =>
        proposals.filter((proposal) => proposal.lot === lot && proposal.kind === kind).at(-1)
      const identity = of('identity')
      const estimate = of('estimate')
      if (mode === 6 && (identity?.raced || estimate?.raced)) {
        continue
      }
      const count = readings.get(expected(lot) ?? '')?.count
      if (!identity || identity.stale) {
        found.push(`a lot is left without a current identity`)
        continue
      }
      if (quiet.has(lot)) {
        continue
      }
      if ([...identity.cited].sort().join() !== [...citableMembers].sort().join()) {
        found.push(
          `an identity cites ${identity.cited.map(photoOf).join(',')}, not ${citableMembers.map(photoOf).join(',')}`,
        )
      }
      if (mode === 7 && identity.value !== count) {
        found.push(`the identity states ${identity.value}, not the newest count ${count}`)
      }
      if (mode === 6 && count && (estimate?.stale || estimate?.value !== count)) {
        found.push(`the current estimate is not the newest count ${count}`)
      }
    }
    return found
  }

  return {
    call,
    photos,
    readings,
    violations,
    writes,
    remove,
    restore,
    editNote,
    editReading,
    citable,
    noteToCite,
    reverted,
    arm: (event: (() => void) | undefined) => {
      midway = event
    },
    // A turn that starts with a raced removal in place, and completes, has read it, so its staleness
    // is no longer exempt; a failed turn may not have reached the lot.
    beforeTurn: () => {
      removedAtStart = new Set(
        [...photos].filter(([, photo]) => photo.removed).map(([versionId]) => versionId),
      )
    },
    afterTurn: () => {
      for (const proposal of proposals) {
        if (proposal.raced && removedAtStart.has(proposal.raced)) {
          proposal.raced = undefined
        }
      }
    },
    settledViolations,
    // Under `/7`, what changed since the last turn, as the revision notice reports it.
    // What Review sent since the last turn: a removal notifies the session, `/6` naming no change
    // and `/7` listing them (processing/currentness.ts).
    notices: () => {
      const changes = staleChanges.splice(0)
      if (mode === 6) {
        return changes.some((change) => change.kind === 'evidence') ? [legacyNotice()] : []
      }
      return changes.length
        ? [
            {
              id: randomUUID(),
              seq: '2',
              kind: 'revision',
              payload: {
                schema_version: 'bench-intake-revision/2',
                fields: ['identity'],
                reason: 'Review changed the batch.',
                changes,
              },
            },
          ]
        : []
    },
    inject: (next: Injection | undefined) => {
      injection = next
      fired = false
    },
    fired: () => fired,
    touch: () => {
      revision += 1
    },
  }
}

// The profile sets the seed count; SEQUENCE_SEEDS and SEQUENCE_STEPS widen a search, and
// SEQUENCE_SEED replays one seed in every variant.
const REPLAY_SEED = process.env.SEQUENCE_SEED
const SEQUENCE_FIRST = REPLAY_SEED === undefined ? 1 : Number(REPLAY_SEED)
const SEQUENCE_COUNT =
  REPLAY_SEED === undefined
    ? Number(process.env.SEQUENCE_SEEDS ?? runs('intake/synthetic-lead'))
    : 1
const SEQUENCE_STEPS = Number(process.env.SEQUENCE_STEPS ?? 8)

/**
 * One seeded sequence of Review events, asserting the invariants once it settles. With
 * `labelOnly`, some delivered photos hold another item, whose lot has no sealed note of its own.
 */
function runSequence(seed: number, steps: number, mode: 6 | 7 = 6, labelOnly = false) {
  return withCwd(async (cwd) => {
    const rng = seeded(seed)
    const log: string[] = []
    const world = reviewWorld(rng, log, mode)
    let nextCount = 5
    const counted = (from = rng) => (from.next() < 0.6 ? ` ×${nextCount++}` : '')
    const sealed = ['1', '2', '3'].map((digit) => pinned(digit, `LED 0603 red${counted()}`))
    for (const photo of sealed) {
      world.photos.set(photo.versionId, {
        evidenceId: photo.evidenceId,
        text: photo.note,
        label: false,
        removed: false,
        sealed: photo.note,
      })
    }
    const later = ['a', 'b', 'c', 'd'].map((digit) => pinned(digit, ''))

    // A failed turn leaves its notices unacknowledged, so they are delivered again.
    let unacknowledged: unknown[] = []
    const turn = async (notices: unknown[]) => {
      world.beforeTurn()
      const inbox = [...unacknowledged, ...notices, ...world.notices()]
      unacknowledged = []
      try {
        await syntheticLeadTurn(world.call, leadInput(sealed, mode), cwd, inbox as never[])
        world.afterTurn()
      } catch (error) {
        unacknowledged = inbox
        if (!world.fired()) {
          world.violations.push(`a turn failed: ${(error as Error).message}`)
        }
      }
      world.inject(undefined)
      if (process.env.SEQUENCE_DEBUG) {
        const memory = await saved(cwd)
        log.push(`      [pending ${memory.pending.length}; ${memory.identityPublished.join(' ')}]`)
      }
    }

    // Remove, Undo, note edits and operator edits, as Review can make them at any moment.
    const reviewEvents = () => {
      const photos = [...world.photos]
      return [
        ...(photos.some(([, photo]) => !photo.removed) ? ['remove', 'remove'] : []),
        ...(photos.some(([, photo]) => photo.removed) ? ['undo', 'undo'] : []),
        ...(photos.some(([, photo]) => !photo.removed && !photo.label) ? ['edit'] : []),
        ...([...world.readings].some(([id, reading]) => world.citable(id) && !reading.edited)
          ? ['operator']
          : []),
      ]
    }
    const apply = (event: string, from: ReturnType<typeof seeded>, prefix = '') => {
      const present = [...world.photos].filter(([, photo]) => !photo.removed)
      const removed = [...world.photos].filter(([, photo]) => photo.removed)
      const editable = present.filter(([, photo]) => !photo.label)
      const editableReadings = [...world.readings]
        .filter(([id, reading]) => world.citable(id) && !reading.edited)
        .map(([id]) => id)
      if (event === 'remove') {
        const [versionId] = from.pick(present)
        // A removal mid-turn is one `/6` cannot see if Undo comes before the next turn (#393).
        world.remove(versionId, prefix !== '')
        log.push(`${prefix}remove ${versionId.slice(0, 1)}`)
      } else if (event === 'undo') {
        const [versionId] = from.pick(removed)
        world.restore(versionId)
        log.push(`${prefix}undo ${versionId.slice(0, 1)}`)
      } else if (event === 'edit') {
        const [versionId] = from.pick(editable)
        world.editNote(versionId, `LED 0603 red${counted(from)}`)
        log.push(`${prefix}edit ${versionId.slice(0, 1)} to "${world.photos.get(versionId)!.text}"`)
      } else {
        const id = from.pick(editableReadings)
        world.editReading(id)
        log.push(
          `${prefix}operator edits the reading of ${world.readings.get(id)!.versionId.slice(0, 1)}`,
        )
      }
    }
    const midwayRng = seeded(seed + 1_000_003)

    log.push(`/${mode} start: ${sealed.map((photo) => photo.note).join(' | ')}`)
    await turn([])
    for (let step = 0; step < steps && !world.violations.length; step += 1) {
      const events = [...reviewEvents(), ...(later.length ? ['extend', 'extend'] : [])]
      const event = rng.pick(events)
      // Only a removal sends a revision notice, which the world queues; Undo sends the lead an
      // evidence notice for a photo it has examined, and edits send none.
      let notices: unknown[] = []
      if (event !== 'extend') {
        apply(event, rng)
      } else {
        const photo = later.shift()!
        const count = counted()
        const item = labelOnly && rng.next() < 0.5 ? 'Crystal 16 MHz' : 'LED 0603 red'
        world.photos.set(photo.versionId, {
          evidenceId: photo.evidenceId,
          text: `Photo ${photo.versionId.slice(0, 1)}: ${item}${count}`,
          label: true,
          removed: false,
        })
        world.touch()
        notices = [deliveredNotice(photo)]
        log.push(`deliver ${photo.versionId.slice(0, 1)}: ${item}${count}`)
      }
      if (event !== 'remove' && event !== 'undo' && rng.next() < 0.3) {
        const injection = rng.pick<Injection>(['fetch', 'identity', 'estimate', 'race'])
        world.inject(injection)
        log.push(`  with a ${injection} failure`)
      }
      // Drawn from its own generator, so the main sequence of each seed is unchanged.
      if (mode === 6 && midwayRng.next() < 0.25) {
        world.arm(() => {
          const options = reviewEvents()
          if (options.length) {
            apply(midwayRng.pick(options), midwayRng, '    midway: ')
          }
        })
      }
      await turn(notices)
      world.arm(undefined)
    }

    // Undo everything, then let the lead settle.
    for (const [versionId, photo] of world.photos) {
      if (photo.removed && !world.violations.length) {
        world.restore(versionId)
        log.push(`undo ${versionId.slice(0, 1)}`)
        await turn([])
      }
    }
    await turn([])
    if (process.env.SEQUENCE_DEBUG) {
      log.push(
        `      [photos ${[...world.photos].map(([id, photo]) => `${id.slice(0, 1)}${photo.removed ? '-' : '+'}`).join(' ')}; readings ${[...world.readings].map(([id, reading]) => `${reading.versionId.slice(0, 1)}${world.citable(id) ? '' : '!'}${reading.edited ? 'e' : ''}`).join(' ')}]`,
      )
    }
    world.writes.length = 0
    await turn([])
    if (world.writes.length) {
      world.violations.push(`an idle turn wrote: ${world.writes.join(', ')}`)
    }
    if ((await saved(cwd)).pending.length) {
      world.violations.push('a lot is still pending once everything is restored')
    }
    world.violations.push(...world.settledViolations())
    assert.deepEqual(world.violations, [], `seed ${seed}:\n${log.join('\n')}`)
  })
}

/** Each variant names the inputs that change the generated scenario. */
const SEQUENCE_VARIANTS = [
  { id: 'mode6', mode: 6, labelOnly: false },
  { id: 'mode6-label-only', mode: 6, labelOnly: true },
  { id: 'mode7-label-only', mode: 7, labelOnly: true },
] as const

// Seeds per top-level test: each chunk gets its own deadline, so a loaded machine cannot time out
// the whole search at once. Chunks run in file order, variant by variant, seed by seed.
const SEQUENCE_CHUNK = 25

for (const variant of SEQUENCE_VARIANTS) {
  const executed = executedTuples('intake/synthetic-lead', variant.id)
  const last = SEQUENCE_FIRST + SEQUENCE_COUNT - 1
  for (let first = SEQUENCE_FIRST; first <= last; first += SEQUENCE_CHUNK) {
    const end = Math.min(first + SEQUENCE_CHUNK - 1, last)
    test(`random sequences of Review events keep the lead within its invariants (${variant.id}, seeds ${first}-${end})`, async () => {
      for (let seed = first; seed <= end; seed += 1) {
        executed.add(seed, SEQUENCE_STEPS)
        await runSequence(seed, SEQUENCE_STEPS, variant.mode, variant.labelOnly)
      }
    })
  }
  // After the file's tests, so a run filtered to some chunks still reports the seeds it started.
  after(() => {
    executed.report()
  })
}

// Sequences longer runs found failing, kept as regressions.
test('recorded sequences stay within the invariants', async () => {
  // A count the operator edited was made owed to Undo, blocking a later removal's count.
  await runSequence(4732, 16)
  // An estimate citing a reading the restated identity left out was not made stale by its removal.
  await runSequence(36, 8)
  // A note corrected on a settled /6 lot was never fetched, so its reading stayed cited.
  await runSequence(95, 8)
  // An estimate resting on a fallback note was not made stale when that note's photo was removed.
  await runSequence(1195, 16)
})

/** The sequence world driven by hand: sealed photos, delivered label photos and lead turns. */
function drivenWorld(cwd: string, sealed: Photo[], mode: 6 | 7 = 6) {
  const log: string[] = []
  const world = reviewWorld(seeded(1), log, mode)
  for (const photo of sealed) {
    world.photos.set(photo.versionId, {
      evidenceId: photo.evidenceId,
      text: photo.note,
      label: false,
      removed: false,
      sealed: photo.note,
    })
  }
  const turn = (notices: unknown[] = mode === 6 ? [legacyNotice()] : [], call = world.call) =>
    syntheticLeadTurn(call, leadInput(sealed, mode), cwd, [
      ...notices,
      ...world.notices(),
    ] as never[])
  const deliver = (photo: Photo, text: string) => {
    world.photos.set(photo.versionId, {
      evidenceId: photo.evidenceId,
      text,
      label: true,
      removed: false,
    })
    world.touch()
    return turn([deliveredNotice(photo)])
  }
  const toggle = (photo: Photo, removed: boolean) => {
    if (removed) {
      world.remove(photo.versionId)
    } else {
      world.restore(photo.versionId)
    }
    return turn()
  }
  const estimates = () => log.flatMap((line) => / with (\d+) from /.exec(line)?.[1] ?? [])
  return { world, turn, deliver, toggle, estimates, log }
}

test('a /6 count sent after an earlier removal is the one restored when its own photo is removed', async () => {
  await withCwd(async (cwd) => {
    const [older, counted] = [pinned('2', 'LED 0603 red ×6'), pinned('3', 'LED 0603 red ×7')]
    const later = pinned('a', '')
    const { world, turn, deliver, toggle, estimates } = drivenWorld(cwd, [older, counted])
    await turn([])
    await toggle(counted, true)
    assert.deepEqual(estimates(), ['7', '6'])

    // A newer count arrives and is sent; then its own photo is removed and restored.
    await deliver(later, 'Photo a: LED 0603 red ×9')
    await toggle(later, true)
    await toggle(later, false)
    assert.equal(estimates().at(-1), '9')

    await toggle(counted, false)

    assert.equal(estimates().at(-1), '9')
    assert.deepEqual(world.violations, [])
  })
})

test('a /6 count from an older reading restored first does not settle what a newer one is owed', async () => {
  await withCwd(async (cwd) => {
    const first = pinned('1', 'LED 0603 red ×5')
    const [older, newer] = [pinned('c', ''), pinned('d', '')]
    const { world, turn, deliver, toggle, estimates } = drivenWorld(cwd, [first])
    await turn([])
    // The older photo is removed as soon as its reading is recorded, so it is never published.
    const removing: typeof world.call = async (tool, args) => {
      const reply = await world.call(tool, args)
      if (tool === 'record_observation' && args.evidence_version_id === older.versionId) {
        world.remove(older.versionId)
      }
      return reply
    }
    world.photos.set(older.versionId, {
      evidenceId: older.evidenceId,
      text: 'Photo c: LED 0603 red ×8',
      label: true,
      removed: false,
    })
    await turn([deliveredNotice(older)], removing)
    await deliver(newer, 'Photo d: LED 0603 red ×9')
    await toggle(newer, true)
    assert.deepEqual(estimates(), ['5', '9', '5'])

    await toggle(older, false)
    await toggle(newer, false)

    assert.equal(estimates().at(-1), '9')
    assert.deepEqual(world.violations, [])
  })
})

test('a /7 count restored by Undo is stated again in place of its stand-in', async () => {
  await withCwd(async (cwd) => {
    const first = pinned('1', 'LED 0603 red ×5')
    const later = pinned('a', '')
    const { world, turn, deliver, toggle, estimates } = drivenWorld(cwd, [first], 7)
    await turn([])
    await deliver(later, 'Photo a: LED 0603 red ×9')
    await toggle(later, true)
    assert.deepEqual(estimates(), ['5', '9', '5'])

    await toggle(later, false)

    assert.deepEqual(estimates(), ['5', '9', '5', '9'])
    assert.deepEqual([...world.violations, ...world.settledViolations()], [])
  })
})

test('a /6 label-only lot whose fallback note is removed is stated again with its estimate after Undo', async () => {
  await withCwd(async (cwd) => {
    const sealed = pinned('1', 'LED 0603 red ×5')
    const crystal = pinned('a', '')
    const { world, turn, deliver, toggle, log } = drivenWorld(cwd, [sealed])
    await turn([])
    await deliver(crystal, 'Photo a: Crystal 16 MHz ×7')
    const crystalWrites = () => log.filter((line) => line.startsWith('  → crystal')).length
    assert.equal(crystalWrites(), 2)

    await toggle(sealed, true)
    assert.equal(crystalWrites(), 2)
    await toggle(sealed, false)

    assert.equal(crystalWrites(), 4)
    assert.deepEqual([...world.violations, ...world.settledViolations()], [])
  })
})

test('a /6 estimate is not sent from an older count once its last read shows a newer reading edited', async () => {
  await withCwd(async (cwd) => {
    const older = pinned('1', 'LED 0603 red ×5')
    const newer = pinned('2', 'LED 0603 red ×9')
    const { world, turn, estimates } = drivenWorld(cwd, [older, newer])
    await turn([])
    assert.deepEqual(estimates(), ['9'])
    const newerReading = [...world.readings].find(
      ([, reading]) => reading.versionId === newer.versionId,
    )![0]

    // Review corrects the newer note, so the identity cites only the older reading; the operator
    // edits the newer one just after that identity is accepted.
    world.editNote(newer.versionId, 'LED 0603 red ×10')
    const call = world.call
    world.call = async (name, args) => {
      const reply = await call(name, args)
      const proposal = (args as { proposal?: { quantity?: unknown } }).proposal
      if (name === 'propose' && proposal && !proposal.quantity && reply.ok) {
        world.editReading(newerReading)
        world.call = call
      }
      return reply
    }
    await turn([legacyNotice()])

    assert.deepEqual(estimates(), ['9'])
    assert.deepEqual(world.violations, [])
  })
})

test('a /6 estimate does not send the stand-in count when Undo lands during publication', async () => {
  await withCwd(async (cwd) => {
    const older = pinned('1', 'LED 0603 red ×5')
    const newer = pinned('2', 'LED 0603 red ×9')
    const { world, turn, estimates } = drivenWorld(cwd, [older, newer])
    await turn([])
    assert.deepEqual(estimates(), ['9'])

    // Review removes the newer photo, and Undo restores it just after the lead restates the
    // identity without it; the set's version is unchanged by either.
    world.remove(newer.versionId)
    const call = world.call
    world.call = async (name, args) => {
      const reply = await call(name, args)
      const proposal = (args as { proposal?: { quantity?: unknown } }).proposal
      if (name === 'propose' && proposal && !proposal.quantity && reply.ok) {
        world.restore(newer.versionId)
        world.call = call
      }
      return reply
    }
    await turn([legacyNotice()])

    assert.deepEqual(estimates(), ['9', '9'])
    assert.deepEqual([...world.violations, ...world.settledViolations()], [])
  })
})

test('a /6 removal seen by the opening read makes the identity stale though Undo lands before publication', async () => {
  await withCwd(async (cwd) => {
    const older = pinned('1', 'LED 0603 red ×5')
    const newer = pinned('2', 'LED 0603 red ×9')
    const { world, turn, estimates, log } = drivenWorld(cwd, [older, newer])
    await turn([])
    assert.deepEqual(estimates(), ['9'])
    const identities = () => log.filter((line) => line.includes('→ identity')).length

    // The removal turn's opening read sees the photo gone; Undo lands before the next read.
    world.remove(newer.versionId)
    const call = world.call
    world.call = async (name, args) => {
      const reply = await call(name, args)
      if (name === 'read_batch') {
        world.restore(newer.versionId)
        world.call = call
      }
      return reply
    }
    await turn([])

    assert.equal(identities(), 2)
    assert.deepEqual(estimates(), ['9', '9'])
    assert.deepEqual([...world.violations, ...world.settledViolations()], [])
  })
})

test('a /6 estimate never writes the stand-in count when Undo follows a fetch that found the photo removed', async () => {
  await withCwd(async (cwd) => {
    const older = pinned('1', 'LED 0603 red ×5')
    const newer = pinned('2', 'LED 0603 red ×9')
    const { world, turn, estimates } = drivenWorld(cwd, [older, newer])
    // Review removes the newer photo once the identity is written, and Undo restores it just after
    // the estimate check's fetch is refused as removed.
    const call = world.call
    let stage: 'identity' | 'fetch' | 'done' = 'identity'
    world.call = async (name, args) => {
      const reply = await call(name, args)
      const proposal = (args as { proposal?: { quantity?: unknown } }).proposal
      if (stage === 'identity' && name === 'propose' && proposal && !proposal.quantity) {
        world.remove(newer.versionId)
        stage = 'fetch'
      } else if (
        stage === 'fetch' &&
        name === 'fetch_evidence' &&
        String(args.version_id) === newer.versionId
      ) {
        world.restore(newer.versionId)
        stage = 'done'
      }
      return reply
    }
    await turn([])

    assert.equal(stage, 'done')
    assert.ok(!estimates().includes('5'), `estimates written: ${estimates().join(', ')}`)
    assert.equal(estimates().at(-1), '9')
  })
})

test('a /6 estimate never writes the stand-in count when Undo restores a photo left out of the identity', async () => {
  await withCwd(async (cwd) => {
    const older = pinned('1', 'LED 0603 red ×5')
    const newer = pinned('2', 'LED 0603 red ×9')
    const { world, turn, estimates, log } = drivenWorld(cwd, [older, newer])
    // Review removes the newer photo just before publication fetches its note, so the identity leaves it
    // out, and Undo restores it once that identity is written.
    const call = world.call
    let stage: 'fetch' | 'identity' | 'done' = 'fetch'
    let fetches = 0
    world.call = async (name, args) => {
      if (
        stage === 'fetch' &&
        name === 'fetch_evidence' &&
        String(args.version_id) === newer.versionId &&
        ++fetches === 2
      ) {
        world.remove(newer.versionId)
        stage = 'identity'
      }
      const reply = await call(name, args)
      const proposal = (args as { proposal?: { quantity?: unknown } }).proposal
      if (stage === 'identity' && name === 'propose' && proposal && !proposal.quantity) {
        world.restore(newer.versionId)
        stage = 'done'
      }
      return reply
    }
    await turn([])

    assert.equal(stage, 'done')
    assert.ok(!estimates().includes('5'), log.join('\n'))
    assert.equal(estimates().at(-1), '9')
  })
})

test("a /6 removal seen by a retry's opening read makes an unsettled identity stale though Undo follows", async () => {
  await withCwd(async (cwd) => {
    const older = pinned('1', 'LED 0603 red ×5')
    const newer = pinned('2', 'LED 0603 red ×9')
    const { world, turn, estimates, log } = drivenWorld(cwd, [older, newer])
    const identities = () => log.filter((line) => line.includes('→ identity')).length
    // The identity is accepted and the estimate fails, so the lot does not settle.
    world.inject('estimate')
    await assert.rejects(turn([]), /synthetic_estimate_refused/)
    world.inject(undefined)
    assert.equal(identities(), 1)
    assert.deepEqual(estimates(), [])

    // The retry's opening read sees the newer photo removed; Undo lands before the next read.
    world.remove(newer.versionId)
    const call = world.call
    world.call = async (name, args) => {
      const reply = await call(name, args)
      if (name === 'read_batch') {
        world.restore(newer.versionId)
        world.call = call
      }
      return reply
    }
    await turn([])

    assert.equal(identities(), 2, log.join('\n'))
    assert.deepEqual(estimates(), ['9'])
    assert.deepEqual([...world.violations, ...world.settledViolations()], [])
  })
})
