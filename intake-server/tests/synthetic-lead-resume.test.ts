import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createRequire, syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { SessionInputDto } from '@invimport/contracts'
import { scopeMediaInputs, BATCH_MEDIA_SCOPE } from '#/media/inputs.ts'
import { syntheticLeadTurn } from '#/agents/session/synthetic-lead.ts'

type Reply = Record<string, unknown>
type Call = (name: string, args: Record<string, unknown>) => Promise<Reply>
type Inbox = Parameters<typeof syntheticLeadTurn>[3]

// Pinned ids, so lots form and observations sort in the same order on every run.
const pinnedId = (prefix: string, n: number) =>
  `${prefix.padStart(8, '0')}-0000-4000-8000-${String(n).padStart(12, '0')}`

const BATCH_ID = pinnedId('ba', 1)

interface Photo {
  name: string
  evidenceId: string
  versionId: string
  noteId: string
  note: string
}

const photo = (n: number, note: string): Photo => ({
  name: `photo${n}`,
  evidenceId: pinnedId('e', n),
  versionId: pinnedId('f', n),
  noteId: pinnedId('a', n),
  note,
})

/**
 * The reference batch: two photos of one marking with a printed count, and an item on the first
 * photo the server refuses to record.
 */
const REFERENCE = [photo(1, 'LED 0603 red ×5; Bad part'), photo(2, 'LED 0603 red ×5')]
const REFUSED_MARKING = 'Bad part'

const digestOf = (text: string) => createHash('sha256').update(text).digest('hex')

function leadInput(photos: Photo[], version: 6 | 7): SessionInputDto {
  const media = scopeMediaInputs(
    {
      batch_id: BATCH_ID,
      revision: '1',
      groups: [],
      derivations: [],
      attachments: [],
      evidence: photos.map((each, index) => ({
        id: each.evidenceId,
        label: `Photo ${index + 1}`,
        group_id: null,
        linked_subject_ids: [],
        note: {
          id: each.noteId,
          version: '1',
          text: each.note,
          actor_id: pinnedId('ac', 1),
          created_at: '2026-12-04T00:00:00.000Z',
        },
        versions: [
          {
            id: each.versionId,
            evidence_id: each.evidenceId,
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

interface ServerObservation {
  id: string
  photo: Photo
  marking: string
  revision: string
}

interface ServerLot {
  id: string
  name: string
  version: number
  members: string[]
}

/**
 * A batch the lead writes to, answering each tool as the intake server does for this batch.
 * Each behaviour cites the server code it follows:
 *
 * - `record_observation` adds an observation at the next batch revision
 *   (`capture/evidence-observations.ts` `recordObservation`); a call the handler refuses outright
 *   answers `validation_failed` (`agents/tools/handlers.ts` `record_observation`, `validated`).
 * - `propose_lot` answers `stale` with the batch revision when a row changed since its base
 *   revision (`proposeLot`, `conflictsFor`); here the first call is answered so, as when another
 *   writer moves a row meanwhile. Each observation joining a lot raises its observation-set
 *   version by one (`bumpObservationSet`).
 * - `read_batch` gives `/6` its batch view and `/7` one brief page listing lots with their members
 *   and set versions, observations at their revisions and each photo's current note
 *   (`agents/tools/handlers.ts` `read_batch`). A removed photo's observations are neither listed
 *   nor members, and its note is not listed.
 * - `fetch_evidence` refuses a removed photo as `media_evidence_removed` (`handlers.ts`
 *   `fetch_evidence`).
 * - `propose` accepts and returns the proposal's id (`handlers.ts` `propose`).
 */
function referenceServer(photos: Photo[]) {
  let revision = 1
  let ids = 0
  let staleOnce = true
  const removed = new Set<string>()
  const observations: ServerObservation[] = []
  const lots: ServerLot[] = []
  const proposals: { kind: string; lot: string; value?: string }[] = []
  const writes: string[] = []

  const nextId = () => {
    ids += 1
    return pinnedId('d', ids)
  }

  const nextRevision = () => {
    revision += 1
    return String(revision)
  }

  const live = (observation: ServerObservation) => !removed.has(observation.photo.evidenceId)
  const lotName = (id: string) => lots.find((lot) => lot.id === id)?.name ?? 'unknown lot'
  const photoOf = (versionId: unknown) => photos.find((each) => each.versionId === versionId)!

  const liveMembers = (lot: ServerLot) =>
    lot.members.filter((id) => live(observations.find((each) => each.id === id)!))

  const view6 = (): Reply => ({
    ok: true,
    batch: {
      revision: String(revision),
      lots: lots.map((lot) => ({
        id: lot.id,
        observation_set_version: String(lot.version),
        observation_ids: liveMembers(lot),
      })),
      observations: observations
        .filter(live)
        .map((observation) => ({ id: observation.id, operator_edited: false })),
    },
  })

  const brief7 = (): Reply => ({
    ok: true,
    brief: {
      revision: String(revision),
      entries: [
        ...lots.map((lot) => ({
          kind: 'lot',
          lot_id: lot.id,
          observation_set_version: String(lot.version),
          observation_ids: liveMembers(lot),
          suggested_observation_ids: [],
        })),
        ...observations.filter(live).map((observation) => ({
          kind: 'observation',
          observation: { id: observation.id, revision: observation.revision },
        })),
        ...photos
          .filter((each) => !removed.has(each.evidenceId))
          .map((each) => ({
            kind: 'note',
            note_id: each.noteId,
            evidence_id: each.evidenceId,
            text_sha256: digestOf(each.note),
          })),
      ],
      next_page_token: null,
    },
  })

  const recordObservation = (args: Record<string, unknown>): Reply => {
    const marking = (args.readings as { markings: string[] }).markings[0]
    const at = photoOf(args.evidence_version_id)
    if (removed.has(at.evidenceId)) {
      return { ok: false, error: 'media_evidence_removed' }
    }
    if (marking === REFUSED_MARKING) {
      writes.push(`refused record ${at.name}#${marking}`)
      return { ok: false, error: 'validation_failed' }
    }
    const observation = { id: nextId(), photo: at, marking, revision: nextRevision() }
    observations.push(observation)
    writes.push(`record ${at.name}#${marking}`)
    return { ok: true, id: observation.id, revision: observation.revision }
  }

  const proposeLot = (args: Record<string, unknown>): Reply => {
    if (staleOnce) {
      staleOnce = false
      return { ok: false, error: 'stale', revision: String(revision), conflicts: [] }
    }
    const added = args.observation_ids as string[]
    let lot = lots.find((each) => each.id === args.lot_id)
    if (!lot) {
      lot = { id: nextId(), name: `L${lots.length + 1}`, version: 0, members: [] }
      lots.push(lot)
    }
    const joining = added.filter((id) => !lot.members.includes(id))
    lot.members.push(...joining)
    lot.version += joining.length
    const estimate = args.estimated_quantity ? ` estimate ${String(args.estimated_quantity)}` : ''
    writes.push(`lot ${lot.name} +${joining.length}${estimate}`)
    return { ok: true, id: lot.id, revision: nextRevision() }
  }

  const propose = (args: Record<string, unknown>): Reply => {
    const proposal = args.proposal as {
      schema_version: string
      subject_id: string
      quantity?: { value: string }
    }
    const kind = proposal.schema_version === 'examine-identity/1' || !proposal.quantity
    const name = lotName(proposal.subject_id)
    const value = proposal.quantity?.value
    const described = kind ? `identity ${name}` : `estimate ${name} ${value}`
    writes.push(`${described}${kind && value ? ` with ${value}` : ''}`)
    proposals.push({ kind: kind ? 'identity' : 'estimate', lot: name, value })
    return { ok: true, id: nextId() }
  }

  const fetchEvidence = (args: Record<string, unknown>): Reply => {
    const at = photoOf(args.version_id)
    if (removed.has(at.evidenceId)) {
      return { ok: false, error: 'media_evidence_removed' }
    }
    return {
      ok: true,
      pages: [{ page: 1, width: 100, height: 100 }],
      evidence_label: `${at.name}: ${at.note}`,
      evidence_note: at.note,
    }
  }

  const call = (mode: 6 | 7): Call => {
    return (name, args) => {
      switch (name) {
        case 'read_batch':
          return Promise.resolve(mode === 6 ? view6() : brief7())
        case 'fetch_evidence':
          return Promise.resolve(fetchEvidence(args))
        case 'record_observation':
          return Promise.resolve(recordObservation(args))
        case 'propose_lot':
          return Promise.resolve(proposeLot(args))
        case 'propose':
          return Promise.resolve(propose(args))
        default:
          throw new Error(`unexpected tool ${name}`)
      }
    }
  }

  const summary = () => ({
    observations: observations.map((each) => `${each.photo.name}#${each.marking}`),
    lots: lots.map((lot) => `${lot.name}: ${lot.members.length} members at set ${lot.version}`),
    proposals: proposals.map(
      (each) => `${each.kind} ${each.lot}${each.value ? ` ${each.value}` : ''}`,
    ),
  })

  return {
    call,
    writes,
    summary,
    remove: (evidenceId: string) => removed.add(evidenceId),
    restore: (evidenceId: string) => removed.delete(evidenceId),
  }
}

type Server = ReturnType<typeof referenceServer>

async function withCwd(run: (cwd: string) => Promise<void>) {
  const cwd = await mkdtemp(join(tmpdir(), 'synthetic-lead-resume-'))
  try {
    await run(cwd)
  } finally {
    await rm(cwd, { recursive: true, force: true })
  }
}

const checkpointPath = (cwd: string) => join(cwd, 'synthetic-lead.json')

async function savedCheckpoint(cwd: string): Promise<Record<string, unknown> | undefined> {
  try {
    return JSON.parse(await readFile(checkpointPath(cwd), 'utf8')) as Record<string, unknown>
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return undefined
    }
    throw error
  }
}

/**
 * Runs `run` with `check` called on each checkpoint the lead saves, as it lands: the lead writes
 * beside and renames over, so each rename onto the checkpoint is a durable state.
 */
async function watchingSaves(check: (path: string) => Promise<void>, run: () => Promise<void>) {
  const fsPromises = createRequire(import.meta.url)('node:fs/promises') as {
    rename: (from: string, to: string) => Promise<void>
  }
  const rename = fsPromises.rename
  const failures: unknown[] = []
  fsPromises.rename = async (from, to) => {
    await rename(from, to)
    if (to.endsWith('synthetic-lead.json')) {
      await check(to).catch((error: unknown) => failures.push(error))
    }
  }
  syncBuiltinESMExports()
  try {
    await run()
  } finally {
    fsPromises.rename = rename
    syncBuiltinESMExports()
  }
  if (failures.length) {
    throw failures[0]
  }
}

class Crash extends Error {}

interface CrashPoint {
  /** The zero-based index of the turn's tool call the turn dies at. */
  index: number
  /** `before`: the call never reaches the server. `after`: it does, and its reply is lost. */
  when: 'before' | 'after'
}

/** Calls the server, letting the turn die at `crash`. */
function crashing(server: Call, crash: CrashPoint | undefined, calls: string[]): Call {
  let index = 0
  return async (name, args) => {
    const at = index
    index += 1
    calls.push(name)
    if (crash?.index === at && crash.when === 'before') {
      throw new Crash(`crash before call ${at}`)
    }
    const reply = await server(name, args)
    if (crash?.index === at && crash.when === 'after') {
      throw new Crash(`crash after call ${at}`)
    }
    return reply
  }
}

/** Turns until one completes, after a first turn that may die at `crash`. */
async function runToCompletion(server: Server, mode: 6 | 7, cwd: string, crash?: CrashPoint) {
  const input = leadInput(REFERENCE, mode)
  const calls: string[] = []
  let crashed = false
  try {
    await syntheticLeadTurn(crashing(server.call(mode), crash, calls), input, cwd, [])
  } catch (error) {
    if (!(error instanceof Crash)) {
      throw error
    }
    crashed = true
  }
  if (crashed) {
    await syntheticLeadTurn(crashing(server.call(mode), undefined, []), input, cwd, [])
  }
  return { crashed, calls }
}

/** Writes in `actual` beyond those in `expected`, and those it lacks, as `+write` and `-write`. */
function writeDifference(expected: string[], actual: string[]) {
  const remaining = [...expected]
  const extra: string[] = []
  for (const write of actual) {
    const at = remaining.indexOf(write)
    if (at === -1) {
      extra.push(`+${write}`)
    } else {
      remaining.splice(at, 1)
    }
  }
  return [...extra, ...remaining.map((write) => `-${write}`)]
}

/**
 * Fails the reference turn at every tool call, both before the call reaches the server and after
 * its reply is lost, then runs the next turn to completion. A crash before a call must leave the
 * batch as an uninterrupted turn does. For a crash after one, returns each point whose writes differ
 * from an uninterrupted turn's, with what the retry repeated or missed.
 */
async function sweepCrashes(mode: 6 | 7) {
  const reference = referenceServer(REFERENCE)
  let referenceCalls: string[] = []
  await withCwd(async (cwd) => {
    const run = await runToCompletion(reference, mode, cwd)
    referenceCalls = run.calls
  })
  const differences: string[] = []
  for (const [index, tool] of referenceCalls.entries()) {
    for (const when of ['before', 'after'] as const) {
      await withCwd(async (cwd) => {
        const server = referenceServer(REFERENCE)
        await runToCompletion(server, mode, cwd, { index, when })
        const difference = writeDifference(reference.writes, server.writes)
        // A turn that dies before a call reaches the server lost nothing the checkpoint lacks.
        if (when === 'before') {
          const at = `a crash before call ${index} (${tool})`
          assert.deepEqual(difference, [], at)
          assert.deepEqual(server.summary(), reference.summary(), at)
        } else if (difference.length) {
          differences.push(`after ${index} ${tool}: ${difference.join(', ')}`)
        }
      })
    }
  }
  return { referenceCalls, referenceWrites: reference.writes, differences }
}

test('the uninterrupted /6 reference turn records, forms once after a stale reply and publishes', async () => {
  await withCwd(async (cwd) => {
    const server = referenceServer(REFERENCE)
    const { calls } = await runToCompletion(server, 6, cwd)
    assert.deepEqual(server.writes, [
      'record photo1#LED 0603 red',
      'refused record photo1#Bad part',
      'record photo2#LED 0603 red',
      'lot L1 +2 estimate 5',
      'identity L1',
      'estimate L1 5',
    ])
    assert.equal(calls.filter((name) => name === 'propose_lot').length, 2)
  })
})

test('a /6 turn failed at any call resumes without repeating a saved write or missing one', async () => {
  const { referenceCalls, differences } = await sweepCrashes(6)
  assert.ok(referenceCalls.length > 10)
  // Only a write whose reply was lost before its checkpoint is repeated, since the next turn
  // cannot know it landed (KI-003). A lost lot reply forms a second lot, which takes the identity.
  assert.deepEqual(differences, [
    'after 2 record_observation: +record photo1#LED 0603 red',
    'after 3 record_observation: +refused record photo1#Bad part',
    'after 5 record_observation: +record photo2#LED 0603 red',
    'after 11 propose_lot: +lot L2 +2 estimate 5, +identity L2, +estimate L2 5, -identity L1, -estimate L1 5',
    'after 15 propose: +identity L1',
    'after 19 propose: +estimate L1 5',
  ])
})

/**
 * Fails unless every identity a saved checkpoint states is for a lot its cited readings are settled
 * in, with the proposal owned: a file holding the key alone would let the next turn skip them.
 */
async function identitiesSettled(path: string) {
  const saved = JSON.parse(await readFile(path, 'utf8')) as {
    observations?: Record<string, { id: string; lotId?: string; published?: boolean } | null>
    identityPublished?: string[]
    proposalLots?: Record<string, string>
  }
  const observations = Object.values(saved.observations ?? {})
  for (const key of saved.identityPublished ?? []) {
    const [lot, , cited] = key.split('@')
    for (const id of cited.split(',')) {
      const observation = observations.find((each) => each?.id === id)
      assert.equal(observation?.lotId, lot, `cited ${id} is placed in ${lot}`)
      assert.equal(observation?.published, true, `cited ${id} is settled with its identity`)
    }
    const owned = Object.values(saved.proposalLots ?? {}).includes(lot)
    assert.ok(owned, `the identity of ${lot} is owned`)
  }
}

test('a /7 turn failed at any call resumes as a /6 one does, and never saves a half-published identity', async () => {
  let differences: string[] = []
  await watchingSaves(identitiesSettled, async () => {
    differences = (await sweepCrashes(7)).differences
  })
  assert.deepEqual(differences, [
    'after 2 record_observation: +record photo1#LED 0603 red',
    'after 3 record_observation: +refused record photo1#Bad part',
    'after 5 record_observation: +record photo2#LED 0603 red',
    'after 9 propose_lot: +lot L2 +2, +identity L2 with 5, -identity L1 with 5',
    'after 11 propose: +identity L1 with 5',
  ])
})

test('items are saved when first read, before any of them is recorded', async () => {
  await withCwd(async (cwd) => {
    const server = referenceServer(REFERENCE)
    const seen: unknown[] = []
    const call = server.call(6)
    const watching: Call = async (name, args) => {
      if (name === 'record_observation') {
        seen.push((await savedCheckpoint(cwd))?.items)
      }
      return call(name, args)
    }
    await syntheticLeadTurn(watching, leadInput(REFERENCE, 6), cwd, [])
    assert.deepEqual(seen[0], {
      [REFERENCE[0].versionId]: [
        { marking: 'LED 0603 red', quantity: '5' },
        { marking: REFUSED_MARKING },
      ],
    })
  })
})

test('photos examined this turn are saved before publication reads the batch', async () => {
  await withCwd(async (cwd) => {
    const server = referenceServer(REFERENCE)
    const call = server.call(7)
    let reads = 0
    let examinedAtPublication: unknown
    const watching: Call = async (name, args) => {
      if (name === 'read_batch') {
        reads += 1
        // The opening read, then the stale reply's fresh read; the third is publication's.
        if (reads === 3) {
          examinedAtPublication = (await savedCheckpoint(cwd))?.examined
        }
      }
      return call(name, args)
    }
    await syntheticLeadTurn(watching, leadInput(REFERENCE, 7), cwd, [])
    assert.deepEqual(
      examinedAtPublication,
      REFERENCE.map((each) => each.versionId),
    )
  })
})

test('a turn that changes nothing still saves its checkpoint', async () => {
  await withCwd(async (cwd) => {
    const server = referenceServer(REFERENCE)
    await syntheticLeadTurn(server.call(7), leadInput(REFERENCE, 7), cwd, [])
    // An empty file is not a checkpoint any turn writes, so only a save replaces it.
    const settled = await readFile(checkpointPath(cwd), 'utf8')
    await writeFile(checkpointPath(cwd), settled.replace('"revision":"', '"revision":"0'))
    await syntheticLeadTurn(server.call(7), leadInput(REFERENCE, 7), cwd, [])
    assert.equal(await readFile(checkpointPath(cwd), 'utf8'), settled)
  })
})

/** The turn after a checkpoint `saved` is written over the reference batch's first turn. */
async function nextTurnAfter(
  mode: 6 | 7,
  change: (saved: Record<string, unknown>) => Record<string, unknown>,
  inbox: Inbox = [],
) {
  const server = referenceServer(REFERENCE)
  let result: { saved: Record<string, unknown>; calls: string[]; writes: string[] } | undefined
  await withCwd(async (cwd) => {
    await syntheticLeadTurn(server.call(mode), leadInput(REFERENCE, mode), cwd, [])
    const first = (await savedCheckpoint(cwd))!
    await writeFile(checkpointPath(cwd), JSON.stringify(change(structuredClone(first))))
    const writesBefore = server.writes.length
    const calls: string[] = []
    const call = server.call(mode)
    await syntheticLeadTurn(
      async (name, args) => {
        calls.push(name)
        return call(name, args)
      },
      leadInput(REFERENCE, mode),
      cwd,
      inbox,
    )
    result = {
      saved: (await savedCheckpoint(cwd))!,
      calls,
      writes: server.writes.slice(writesBefore),
    }
  })
  return result!
}

test('a missing checkpoint starts afresh and examines every sealed photo', async () => {
  await withCwd(async (cwd) => {
    const server = referenceServer(REFERENCE)
    await syntheticLeadTurn(server.call(6), leadInput(REFERENCE, 6), cwd, [])
    const saved = (await savedCheckpoint(cwd))!
    assert.deepEqual(
      saved.examined,
      REFERENCE.map((each) => each.versionId),
    )
    assert.equal(Object.keys(saved.items as object).length, 2)
  })
})

test('a checkpoint without examined photos takes the sealed photos as examined', async () => {
  const { calls, saved, writes } = await nextTurnAfter(6, (saved) => {
    delete saved.examined
    return saved
  })
  // No photo is fetched to be examined: the turn reads the batch and has nothing to publish.
  assert.deepEqual(calls, ['read_batch'])
  assert.deepEqual(writes, [])
  assert.deepEqual(
    saved.examined,
    REFERENCE.map((each) => each.versionId),
  )
})

test('a checkpoint from before the newer maps gets them empty and keeps its observations', async () => {
  const { saved, writes } = await nextTurnAfter(7, (saved) => {
    for (const field of [
      'items',
      'itemTexts',
      'itemFromNote',
      'proposalLots',
      'selectedFrom',
      'estimateSent',
    ]) {
      delete saved[field]
    }
    return saved
  })
  // Nothing new to publish: the identity it stated is unchanged.
  assert.deepEqual(writes, [])
  for (const field of ['items', 'itemTexts', 'itemFromNote', 'proposalLots', 'selectedFrom']) {
    assert.deepEqual(saved[field], {}, field)
  }
  assert.deepEqual(saved.estimateSent, {})
  assert.equal(Object.keys(saved.observations as object).length, 3)
})

test('readings without their source text are taken as read from it and kept so', async () => {
  const { saved, writes } = await nextTurnAfter(6, (saved) => {
    for (const observation of Object.values(saved.observations as Record<string, Reply | null>)) {
      if (observation) {
        delete observation.readFrom
        delete observation.fromNote
      }
    }
    return saved
  })
  assert.deepEqual(writes, [])
  for (const observation of Object.values(saved.observations as Record<string, Reply | null>)) {
    assert.equal(observation === null || !('readFrom' in observation), true)
  }
})

test("an earlier release's estimate marks become the sent estimate, with no key", async () => {
  const { saved, writes } = await nextTurnAfter(6, (saved) => {
    const [lot, sent] = Object.entries(saved.estimateSent as Record<string, { from: string }>)[0]
    delete saved.estimateSent
    return {
      ...saved,
      estimateFrom: { [lot]: sent.from },
      estimateDue: [lot],
      estimatePending: { [lot]: true },
    }
  })
  // The estimate's reading is unchanged, so no estimate is owed.
  assert.deepEqual(writes, [])
  const [, sent] = Object.entries(saved.estimateSent as Record<string, unknown>)[0]
  assert.deepEqual(Object.keys(sent as object).sort(), ['from', 'key'])
  assert.equal((sent as { key: string }).key, '')
  for (const field of ['estimateFrom', 'estimateDue', 'estimatePending']) {
    assert.equal(field in saved, false, field)
  }
})

test('a count the quantity contract refuses is dropped on load', async () => {
  const { saved } = await nextTurnAfter(6, (saved) => {
    for (const items of Object.values(saved.items as Record<string, Reply[]>)) {
      items.forEach((item) => item.quantity && (item.quantity = '05'))
    }
    for (const observation of Object.values(saved.observations as Record<string, Reply | null>)) {
      if (observation?.quantity) {
        observation.quantity = '05'
      }
    }
    return saved
  })
  const quantities = [
    ...Object.values(saved.items as Record<string, Reply[]>).flat(),
    ...Object.values(saved.observations as Record<string, Reply | null>),
  ].filter((item) => item && 'quantity' in item)
  assert.deepEqual(quantities, [])
})

test("an earlier release's identity key, with the set version only, is stated again", async () => {
  const { saved, writes } = await nextTurnAfter(
    6,
    (saved) => {
      const keys = saved.identityPublished as string[]
      saved.identityPublished = keys.map((key) => key.split('@').slice(0, 2).join('@'))
      return saved
    },
    // A `/6` revision notice names no change, so every lot with an identity is checked again.
    [
      {
        id: pinnedId('c', 1),
        seq: '1',
        kind: 'revision',
        payload: { changes: [] },
      },
    ],
  )
  assert.deepEqual(writes, ['identity L1'])
  assert.equal((saved.identityPublished as string[])[0].split('@').length, 4)
})

test('a settled lot keeps its stated identity and its readings their lot, through removal and Undo', async () => {
  await withCwd(async (cwd) => {
    const server = referenceServer(REFERENCE)
    const input = leadInput(REFERENCE, 7)
    await syntheticLeadTurn(server.call(7), input, cwd, [])
    const settled = (await savedCheckpoint(cwd))!
    const [lot] = Object.values(settled.lots as Record<string, string>)
    const placed = Object.values(settled.observations as Record<string, Reply | null>).filter(
      (observation) => observation !== null,
    )
    assert.deepEqual(settled.pending, [])
    assert.equal((settled.identityPublished as string[]).length, 1)
    assert.ok((settled.identityPublished as string[])[0].startsWith(`${lot}@`))
    assert.ok(placed.every((observation) => observation.lotId === lot && observation.published))

    // Review removes the second photo, and the lead is told.
    server.remove(REFERENCE[1].evidenceId)
    const removal = {
      id: pinnedId('c', 2),
      seq: '2',
      kind: 'revision',
      payload: {
        changes: [{ kind: 'evidence', evidence_id: REFERENCE[1].evidenceId, removed: true }],
      },
    }
    await syntheticLeadTurn(server.call(7), input, cwd, [removal])
    const waiting = (await savedCheckpoint(cwd))!
    // The identity is stated again from the reading still there, replacing the lot's one key; the
    // lot stays pending for Undo, and every reading keeps its lot.
    const citedBy = (saved: Record<string, unknown>) =>
      (saved.identityPublished as string[]).map((key) => key.split('@')[2])
    const [first, second] = placed.map((observation) => String(observation.id))
    assert.deepEqual(citedBy(waiting), [first])
    assert.deepEqual(waiting.pending, [lot])
    assert.ok(
      Object.values(waiting.observations as Record<string, Reply | null>)
        .filter((observation) => observation !== null)
        .every((observation) => observation.lotId === lot),
    )

    // Undo restores it: the lot states its identity from both readings again and settles.
    server.restore(REFERENCE[1].evidenceId)
    await syntheticLeadTurn(server.call(7), input, cwd, [])
    const restored = (await savedCheckpoint(cwd))!
    assert.deepEqual(restored.pending, [])
    assert.deepEqual(citedBy(restored), [[first, second].sort().join(',')])
    assert.deepEqual(server.summary().proposals, [
      'identity L1 5',
      'identity L1 5',
      'identity L1 5',
    ])
  })
})
