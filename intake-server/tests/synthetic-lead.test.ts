import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { SessionInputDto } from '@invimport/contracts'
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
        note: {
          id: randomUUID(),
          version: '1',
          text: photo.note,
          actor_id: randomUUID(),
          created_at: '2026-12-04T00:00:00.000Z',
        },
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
/** A scripted read whose lot entries list no members of their own reports `members` for them. */
function withMembers(reply: Reply, members: readonly string[]): Reply {
  const fill = (lot: Record<string, unknown>) =>
    'observation_ids' in lot ? lot : { ...lot, observation_ids: [...members] }
  const brief = reply.brief as { entries: Record<string, unknown>[] } | undefined
  const batch = reply.batch as { lots: Record<string, unknown>[] } | undefined
  if (brief) {
    return { ...reply, brief: { ...brief, entries: brief.entries.map(fill) } }
  }
  if (batch) {
    return { ...reply, batch: { ...batch, lots: batch.lots.map(fill) } }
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
 * comes from `notes` by version, else the default photo's.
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
  }: {
    recordReplies?: (Reply | undefined)[]
    fetchReplies?: Reply[]
    lotReplies?: Reply[]
    notes?: Record<string, string>
  } = {},
) {
  const proposals: Record<string, unknown>[] = []
  const batchReads: Record<string, unknown>[] = []
  const tools: string[] = []
  const markings: string[] = []
  const versions: string[] = []
  const lotCalls: Record<string, unknown>[] = []
  // Observations an accepted propose_lot placed, which reads report as the lot's members.
  const members: string[] = []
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
        return withMembers(reply, members)
      }
      case 'fetch_evidence':
        if (fetchReplies.length) {
          return fetchReplies.shift()!
        }
        return {
          ok: true,
          pages: [{ page: 1, width: 100, height: 100 }],
          evidence_note: notes[String(args.version_id)] ?? PHOTO.note,
        }
      case 'record_observation':
        markings.push(...((args.readings as { markings: string[] }).markings ?? []))
        versions.push(String(args.evidence_version_id))
        return recordReplies.shift() ?? { ok: true, id: randomUUID(), revision: '2' }
      case 'propose_lot': {
        formed = true
        lotCalls.push(args)
        const reply = lotReplies.shift() ?? { ok: true, id: lotId, revision: '3' }
        if (reply.ok && !reply.suggested) {
          members.push(...(args.observation_ids as string[]))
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
  return { call, proposals, batchReads, tools, markings, versions, lotCalls }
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
    const { call, proposals, tools } = scripted([
      LOT_PAGE,
      LOT_PAGE,
      TOOL_FAILED,
      TOOL_FAILED,
      TOOL_FAILED,
      LOT_PAGE,
      LOT_PAGE,
    ])
    const writes = () => tools.filter((tool) => tool === 'record_observation').length
    const notice = {
      id: randomUUID(),
      seq: '1',
      kind: 'evidence',
      payload: { evidence_id: randomUUID(), version_id: randomUUID() },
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
      // The opening photo records; the first notice's item fails on the server.
      { recordReplies: [undefined, TOOL_FAILED] },
    )
    const recorded = () => tools.filter((tool) => tool === 'record_observation').length
    await syntheticLeadTurn(call, leadInput(), cwd, [])
    await assert.rejects(
      syntheticLeadTurn(call, leadInput(), cwd, [first, second]),
      /synthetic_batch_read_failed/,
    )
    const before = recorded()

    await syntheticLeadTurn(call, leadInput(), cwd, [first, second])

    // Only the failed item is recorded again, and the identity cites both notices' items.
    assert.equal(recorded(), before + 1)
    assert.equal(proposals.length, 2)
    const markings = proposals[1].markings as unknown[]
    assert.equal(markings.length, 2)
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
        [batchView('1'), batchView('1'), batchView(moved ? '2' : '1')],
        [batchView()],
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

/** A `stale` propose_lot reply, as the server gives it. */
const STALE: Reply = { ok: false, error: 'stale', revision: '5' }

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
    const { call, lotCalls } = scripted(
      [LOT_PAGE, LOT_PAGE, retired, LOT_PAGE],
      [EMPTY_BATCH],
      [],
      {
        lotReplies: [{ ok: true, id: lotId, revision: '3' }, STALE],
        notes: { [later.versionId]: 'LED 0603 red' },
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
  })
})

test('a lot proposal still stale after the budget is left for a later turn', async () => {
  await withCwd(async (cwd) => {
    const { call, proposals, lotCalls } = scripted(
      [EMPTY_BATCH, EMPTY_BATCH, EMPTY_BATCH, LOT_PAGE],
      [EMPTY_BATCH],
      [],
      { lotReplies: [STALE, STALE, STALE] },
    )
    await assert.rejects(
      syntheticLeadTurn(call, leadInput(), cwd, []),
      /synthetic_examination_incomplete/,
    )
    assert.equal(lotCalls.length, 3)

    await syntheticLeadTurn(call, leadInput(), cwd, [])

    assert.equal(lotCalls.length, 4)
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
