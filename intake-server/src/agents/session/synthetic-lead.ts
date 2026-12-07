import { readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { Quantity, type SessionInputDto } from '@invimport/contracts'
import { decodeMediaInputs } from '#/media/inputs.ts'
import { sha256 } from '#/db/authority.ts'

type Call = (name: string, args: Record<string, unknown>) => Promise<Record<string, unknown>>

/** An observation the lead recorded, kept until its lot's identity states it. */
interface Observation {
  id: string
  /** The marking as it was read. */
  marking: string
  /** The normalised marking that groups observations into one lot. */
  key: string
  quantity?: string
  /** The batch revision it was recorded at. */
  revision: string
  evidenceId: string
  /** The note text its item was read from; a reading under a note edited since is not cited. */
  readFrom?: string
  /** Whether that text was the photo's note rather than its label; unset in older checkpoints. */
  fromNote?: boolean
  lotId?: string
  /** Set when forming its lot was refused outright; it joins no lot. */
  unformed?: boolean
  /** Set once its lot is settled: an identity cited it, or it is left for the operator. */
  published?: boolean
  /** Set once a read shows the operator edited it. An edit is permanent, so this never clears. */
  operatorEdited?: boolean
}

interface Memory {
  /** The batch revision the session last saw. */
  revision: string
  /** Lots by normalised marking, so later evidence of the same item extends its lot. */
  lots: Record<string, string>
  /**
   * Each item read, by photo version and position; `null` where recording it was refused
   * outright. Kept as written, so a retried turn never records an item twice.
   */
  observations?: Record<string, Observation | null>
  /** Photo versions examined in full: every item recorded and placed, or the photo unreadable. */
  examined?: string[]
  /** Lots whose identity is still to publish. */
  pending?: string[]
  /**
   * The identity last stated for each lot, kept after the lot settles and dropped when it is gone,
   * retired or refused outright. Keyed by lot, set version, cited observations and note sources;
   * any change means the identity is stated again, as does a key from an earlier release, which
   * has the set version only.
   */
  identityPublished?: string[]
  /** Each photo version's items as first read, so a note edited meanwhile cannot shift them. */
  items?: Record<string, Item[]>
  /** The text each photo version's items were read from. */
  itemTexts?: Record<string, string>
  /** Whether each photo version's items were read from its note rather than its label. */
  itemFromNote?: Record<string, boolean>
  /**
   * `/6`: the lot's current estimate, until a removal makes it stale: the reading whose count it
   * uses and what it relies on, keyed as `identityPublished` is.
   */
  estimateSent?: Record<string, { from: string; key: string }>
  /** The readings each lot's stated identity was selected from, so the selection can be kept. */
  selectedFrom?: Record<string, string>
  /** The lot each of the lead's proposals is for, so a stale notice can name the lot. */
  proposalLots?: Record<string, string>
}

interface Item {
  marking: string
  quantity?: string
}

const COUNT = new RegExp(Quantity.pattern!)

/**
 * "LED 0603 red ×500; 16 MHz crystal" lists two items; a `×N` suffix is a printed count, kept only
 * when the quantity contract takes it.
 */
export function scriptedItems(text: string): Item[] {
  return text
    .split(/[;\n]/)
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const match = /^(.*?)\s*[×x](\d+)$/u.exec(part)
      if (!match) {
        return { marking: part }
      }
      const marking = match[1].trim()
      return COUNT.test(match[2]) ? { marking, quantity: match[2] } : { marking }
    })
}

/** The text a photo's items are read from: its note, else what its label says after any prefix. */
function textOf(fetched: Record<string, unknown>) {
  const label = String(fetched.evidence_label ?? '')
  return (
    (fetched.evidence_note as string | undefined) ??
    (label.includes(':') ? label.slice(label.indexOf(':') + 1) : label)
  )
}

/**
 * Readings one identity cites, within the server's limits: 100 markings, 200 reliances and a
 * 32 KiB sealed envelope, of which this leaves room for the rest of the proposal. Readings are
 * taken in the order given.
 */
const MAX_CITED = 99
const CITATION_BUDGET_BYTES = 24 * 1024

function withinLimits<
  T extends { id: string; marking: string; revision: string; evidenceId: string },
>(readings: T[], noteOf: ReadonlyMap<string, { id: string }>) {
  const noteBytes = Buffer.byteLength(
    JSON.stringify({ kind: 'note', note_id: '0'.repeat(36), text_sha256: '0'.repeat(64) }),
  )
  const kept: T[] = []
  const notes = new Set<string>()
  let bytes = 0
  for (const reading of readings) {
    const note = noteOf.get(reading.evidenceId)
    const cost =
      Buffer.byteLength(
        JSON.stringify([
          { observation_id: reading.id, text: [reading.marking] },
          {
            kind: 'evidence_observation',
            evidence_observation_id: reading.id,
            revision: reading.revision,
          },
        ]),
      ) +
      // A new note is both a source and a reliance.
      (note && !notes.has(note.id) ? 2 * noteBytes : 0)
    if (kept.length >= MAX_CITED || bytes + cost > CITATION_BUDGET_BYTES) {
      break
    }
    kept.push(reading)
    bytes += cost
    if (note) {
      notes.add(note.id)
    }
  }
  return kept
}

const idsOf = (readings: { id: string }[]) =>
  readings
    .map((reading) => reading.id)
    .sort()
    .join(',')

const keyOf = (marking: string) => marking.toLowerCase().replace(/\s+/g, ' ')

interface BatchLot {
  id: string
  /** Empty when the read gave none. */
  observation_set_version: string
  /** The lot's active members; an observation only suggested for it is not one. */
  observation_ids: string[]
  /** Observations only suggested for the lot: their photos are live, but they are not members. */
  suggested_observation_ids: string[]
  retired: boolean
}

interface BatchLots {
  revision?: string
  lots: BatchLot[]
  /** `/7` only: each observation's current revision, which an identity must cite. */
  observationRevisions?: Map<string, string>
  /** `/7` only: each photo's current note, as `note id:text digest`. */
  evidenceNotes?: Map<string, string>
  /** Observations the read lists; one on a removed photo is not listed. */
  observed: Set<string>
  /** Observations the operator has edited, whose count the lead no longer owns. */
  operatorEdited: Set<string>
}

/** Tries of a batch read the server failed, as a model would retry, and the pause between them. */
const BATCH_READ_TRIES = 3
const BATCH_READ_RETRY_MS = 250

/** One `read_batch` call, tried again while the server answers `tool_failed`. */
async function readBatch(call: Call, args: Record<string, unknown>) {
  for (let tries = 1; ; tries += 1) {
    const read = await call('read_batch', args)
    const transient = read.ok !== true && read.error === 'tool_failed'
    if (!transient || tries >= BATCH_READ_TRIES) {
      return read
    }
    await delay(BATCH_READ_RETRY_MS)
  }
}

/**
 * The batch's revision and lots: from read_batch's view for `/6`, or by paging its brief for
 * `/7`, whose lot entries carry the same versions. A read that still fails fails the turn, since
 * an unread batch is not an empty one; a page token for a view no longer kept starts paging over.
 */
async function readBatchLots(call: Call, manifest: SessionInputDto): Promise<BatchLots> {
  if (manifest.schema_version !== 'bench-intake-input/7') {
    const read = await readBatch(call, {})
    if (read.ok !== true) {
      throw new Error('synthetic_batch_read_failed')
    }
    const view = read.batch as {
      revision?: string
      lots: Partial<BatchLot>[]
      observations?: { id: string; operator_edited?: boolean }[]
    }
    const edited = (view.observations ?? []).filter((observation) => observation.operator_edited)
    return {
      revision: view.revision,
      observed: new Set((view.observations ?? []).map((observation) => observation.id)),
      operatorEdited: new Set(edited.map((observation) => observation.id)),
      lots: view.lots.map((lot) => ({
        id: String(lot.id),
        observation_set_version: lot.observation_set_version ?? '',
        observation_ids: lot.observation_ids ?? [],
        suggested_observation_ids: lot.suggested_observation_ids ?? [],
        retired: lot.retired === true,
      })),
    }
  }
  let lots: BatchLots['lots'] = []
  let revision: string | undefined
  let observationRevisions = new Map<string, string>()
  let operatorEdited = new Set<string>()
  let observed = new Set<string>()
  let evidenceNotes = new Map<string, string>()
  let args: Record<string, unknown> = {}
  let restarts = 0

  const restart = () => {
    restarts += 1
    lots = []
    revision = undefined
    observationRevisions = new Map()
    operatorEdited = new Set()
    observed = new Set()
    evidenceNotes = new Map()
    args = {}
  }

  for (;;) {
    const read = await readBatch(call, args)
    const viewGone = read.error === 'brief_revision_unavailable' && 'page_token' in args
    if (viewGone && restarts < BATCH_READ_TRIES) {
      restart()
      continue
    }
    if (read.ok !== true) {
      throw new Error('synthetic_batch_read_failed')
    }
    const brief = read.brief as {
      revision: string
      entries: {
        kind: string
        lot_id?: string
        observation_set_version?: string | null
        observation_ids?: string[]
        suggested_observation_ids?: string[]
        retired?: boolean
        observation?: { id: string; revision: string; operator_edited?: boolean }
        note_id?: string
        evidence_id?: string | null
        text_sha256?: string
      }[]
      next_page_token: string | null
      newer?: { revision: string } | null
    }
    // Pages filter removals as each is read, so pages from before and after a change don't mix:
    // a brief changed since the first page is paged again.
    if (brief.newer) {
      if (restarts >= BATCH_READ_TRIES) {
        throw new Error('synthetic_batch_read_failed')
      }
      restart()
      continue
    }
    revision ??= brief.revision
    for (const entry of brief.entries) {
      if (entry.kind === 'lot' && entry.lot_id) {
        lots.push({
          id: entry.lot_id,
          observation_set_version: entry.observation_set_version ?? '',
          observation_ids: entry.observation_ids ?? [],
          suggested_observation_ids: entry.suggested_observation_ids ?? [],
          retired: entry.retired === true,
        })
      }
      if (entry.kind === 'note' && entry.evidence_id && entry.note_id) {
        evidenceNotes.set(entry.evidence_id, `${entry.note_id}:${entry.text_sha256}`)
      }
      if (entry.kind === 'observation' && entry.observation) {
        observationRevisions.set(entry.observation.id, entry.observation.revision)
        observed.add(entry.observation.id)
        if (entry.observation.operator_edited) {
          operatorEdited.add(entry.observation.id)
        }
      }
    }
    if (!brief.next_page_token) {
      return { revision, lots, observationRevisions, observed, operatorEdited, evidenceNotes }
    }
    args = { page_token: brief.next_page_token }
  }
}

/** Whether a read leaves the lead the count it took from an observation: still listed, so its
 * photo was not removed, and not edited by the operator. */
function ownsCount(read: BatchLots, counted: { id: string }) {
  return read.observed.has(counted.id) && !read.operatorEdited.has(counted.id)
}

/**
 * A `/7` lot's `examine-identity/1`: each observation's marking verbatim, the marking as its one
 * candidate, and the printed count as its estimate. It relies on the markings and identity only,
 * so an answer about the quantity leaves it current.
 */
function examineIdentity(
  lotId: string,
  marking: string,
  observationIds: readonly string[],
  readAs: ReadonlyMap<string, string>,
  noteSources: readonly Record<string, unknown>[],
  lotSources: readonly Record<string, unknown>[],
  estimate: { quantity?: string; basis?: string },
) {
  return {
    schema_version: 'examine-identity/1',
    subject_id: lotId,
    summary: `Identity from the label: ${marking}.`,
    sources: [...noteSources],
    relies_on: { fields: ['markings', 'identity'], sources: [...noteSources, ...lotSources] },
    markings: observationIds.map((id) => ({
      observation_id: id,
      text: [readAs.get(id) ?? marking],
    })),
    candidates: [{ description: marking, confidence: 'low', reason: 'Read from the label.' }],
    // A count of nothing isn't an estimate the contract takes.
    ...(estimate.quantity && /[1-9]/.test(estimate.quantity) && estimate.basis
      ? { quantity: { value: estimate.quantity, basis: estimate.basis } }
      : {}),
  }
}

/**
 * The deterministic Examine lead session for `synthetic-session/1`. It cannot see images, so
 * each photo's operator note (or the text after its label's colon) scripts what it holds. It
 * records one observation per listed item, groups the same marking across photos into one lot,
 * states a quantity basis without adding photos of the same items together, and proposes an
 * identity for each lot it formed or extended. It examines each sealed photo, and each photo
 * sent as a notice, once. Its checkpoint is written as each write lands, so
 * a turn that fails part way leaves the rest to the next turn without repeating a write.
 */
export async function syntheticLeadTurn(
  call: Call,
  manifest: SessionInputDto,
  cwd: string,
  inbox: { id: string; seq: string; kind: string; payload?: Record<string, unknown> }[],
) {
  const path = join(cwd, 'synthetic-lead.json')
  let firstTurn = false
  const memory: Memory = await readFile(path, 'utf8')
    .then((text) => JSON.parse(text) as Memory)
    .catch((error: NodeJS.ErrnoException) => {
      // Only a missing checkpoint starts afresh; an unreadable one fails rather than replaying.
      if (error.code !== 'ENOENT') {
        throw error
      }
      firstTurn = true
      return { revision: manifest.capture_revision, lots: {} }
    })

  // Written beside and renamed over, so an interrupted write never leaves a partial checkpoint.
  const checkpoint = async () => {
    await writeFile(`${path}.tmp`, JSON.stringify(memory), { mode: 0o600 })
    await rename(`${path}.tmp`, path)
  }

  const media = decodeMediaInputs(
    Buffer.from(manifest.media.manifest, 'utf8'),
    Buffer.from(manifest.media.sha256, 'hex'),
  )
  const originals = media.versions
    .filter((version) => version.kind === 'original')
    .map((version) => ({ evidenceId: version.evidenceId, versionId: version.versionId }))
  // A checkpoint from before photos were tracked was written after its opening photos.
  memory.examined ??= firstTurn ? [] : originals.map((version) => version.versionId)
  memory.observations ??= {}
  memory.pending ??= []
  memory.identityPublished ??= []
  memory.items ??= {}
  memory.itemTexts ??= {}
  memory.itemFromNote ??= {}
  memory.proposalLots ??= {}
  memory.selectedFrom ??= {}
  // An earlier release kept the last estimate's reading as `estimateFrom`, with marks for Undo and
  // unsent estimates that are now worked out each turn.
  const earlier = memory as Memory &
    Record<'estimateFrom' | 'estimateDue' | 'estimatePending', unknown>
  memory.estimateSent ??= Object.fromEntries(
    Object.entries((earlier.estimateFrom as Record<string, string> | undefined) ?? {}).map(
      ([lotId, from]) => [lotId, { from, key: '' }],
    ),
  )
  delete earlier.estimateFrom
  delete earlier.estimateDue
  delete earlier.estimatePending
  // An earlier release kept counts the quantity contract refuses; they are dropped on load.
  for (const item of [
    ...Object.values(memory.items).flat(),
    ...Object.values(memory.observations),
  ]) {
    if (item?.quantity && !COUNT.test(item.quantity)) {
      delete item.quantity
    }
  }
  const itemsRead = memory.items
  // Set when a server failure left work undone; the turn then fails once it has published what it
  // could, leaving its notices unacknowledged for a replacement attempt.
  let incomplete = false
  const observations = memory.observations
  const pending = memory.pending

  // The batch as it is now: other writers may have moved it on since the last turn.
  const view = await readBatchLots(call, manifest)
  // The latest read, and observations recorded since it: together, what the lead knows is live.
  let latest = view
  const recordedSince = new Set<string>()

  // Photo versions refused as removed this turn: none of their observations is placed.
  const removedNow = new Set<string>()

  const listed = (observation: Observation) =>
    !removedNow.has(versionOf(observation) ?? '') &&
    (recordedSince.has(observation.id) || latest.observed.has(observation.id))

  const adopt = (read: BatchLots) => {
    latest = read
    recordedSince.clear()
  }

  memory.revision = String(view.revision ?? memory.revision)

  // An operator edit is permanent, so it is kept from the first read that shows it, and saved at
  // once so a turn that fails later still remembers it.
  const keepEdits = async (read: BatchLots) => {
    const seen = Object.values(observations).filter(
      (observation): observation is Observation =>
        observation !== null &&
        !observation.operatorEdited &&
        read.operatorEdited.has(observation.id),
    )
    if (seen.length) {
      seen.forEach((observation) => (observation.operatorEdited = true))
      await checkpoint()
    }
  }

  // Photo versions any read or fetch this turn showed removed: the removal made stale what relied
  // on them, even once Undo brings them back. Planning uses `removedNow` and the latest read.
  const seenRemoved = new Set<string>()
  const listedThisTurn = new Set<string>()
  // Readings a saved identity cites were listed when it was written, even if the lot never settled.
  const citedBefore = new Set(
    (memory.identityPublished ?? []).flatMap((key) => key.split('@')[2]?.split(',') ?? []),
  )

  // A reading listed before and missing now was removed. A photo refused as removed whose readings
  // a later read lists again was restored, so it is planned with, though its removal still counts.
  const observe = (read: BatchLots) => {
    for (const [key, observation] of Object.entries(observations)) {
      if (!observation) {
        continue
      }
      const versionId = key.split('#')[0]
      if (read.observed.has(observation.id)) {
        listedThisTurn.add(observation.id)
        if (removedNow.delete(versionId)) {
          seenRemoved.add(versionId)
        }
      } else if (
        observation.published ||
        citedBefore.has(observation.id) ||
        listedThisTurn.has(observation.id)
      ) {
        seenRemoved.add(versionId)
      }
    }
  }

  observe(view)
  await keepEdits(view)

  // Every later read keeps the edits and removals it shows, so a decision made from it sees them.
  const readBatch = async () => {
    const read = await readBatchLots(call, manifest)
    observe(read)
    await keepEdits(read)
    return read
  }

  // Sealed photos and photos sent as notices, each once, that are not yet examined; a turn woken
  // by an answer or a revision finds none.
  const examined = new Set(memory.examined)
  const notices = inbox
    .filter((item) => item.kind === 'evidence')
    .map((item) => ({
      evidenceId: String(item.payload?.evidence_id),
      versionId: String(item.payload?.version_id),
    }))
  const evidence = [...originals, ...notices].filter(
    (item, index, all) =>
      !examined.has(item.versionId) &&
      all.findIndex((other) => other.versionId === item.versionId) === index,
  )
  const noteOf = new Map(
    (media.context?.evidenceNotes ?? [])
      .filter((entry) => entry.note.text.trim())
      .map((entry) => [entry.evidenceId, entry.note]),
  )

  // A reading relies on its photo's sealed note, so it must have been read from that text, as
  // fetch_evidence gives it (trimmed). A reading from before readings kept their text is taken as
  // read from it.
  // The photo version each recorded observation is on, from its checkpoint key.
  const versionOf = (observation: Observation) =>
    Object.entries(observations)
      .find(([, recorded]) => recorded === observation)?.[0]
      .split('#')[0]

  // Review can correct a note at any time, so a count is given only if its photo's note, read
  // now, is still the text the count was read from.
  // Readings whose note Review is known to have changed this turn. A note that still holds is
  // checked again before each write, since Review can change it at any time.
  const changedNotes = new Set<string>()

  type NoteState = 'holds' | 'changed' | 'removed' | 'unread'

  const noteState = async (observation: Observation): Promise<NoteState> => {
    const versionId = versionOf(observation)
    if (!versionId || observation.readFrom === undefined) {
      return noteHolds(observation) ? 'holds' : 'changed'
    }
    if (changedNotes.has(observation.id)) {
      return 'changed'
    }
    const current = await call('fetch_evidence', {
      evidence_id: observation.evidenceId,
      version_id: versionId,
    })
    if (!current.ok) {
      if (current.error === 'media_evidence_removed') {
        removedNow.add(versionId)
        return 'removed'
      }
      return current.error === 'tool_failed' || current.error === 'outcome_uncertain'
        ? 'unread'
        : 'changed'
    }
    if (textOf(current).trim() === observation.readFrom.trim()) {
      return 'holds'
    }
    changedNotes.add(observation.id)
    return 'changed'
  }

  const noteHolds = (observation: Observation) => {
    const sealed = noteOf.get(observation.evidenceId)
    if (observation.readFrom === undefined || !sealed) {
      return true
    }
    return sealed.text.trim() === observation.readFrom.trim()
  }

  // Items read on each photo, so a photo counts as examined once each is placed in a lot.
  const itemsOn = new Map<string, number>()
  for (const item of evidence) {
    const fetched = await call('fetch_evidence', {
      evidence_id: item.evidenceId,
      version_id: item.versionId,
    })
    const page = (
      fetched.pages as { page: number; width: number; height: number }[] | undefined
    )?.[0]
    if (!fetched.ok || !page) {
      // A server failure may pass, so the photo is tried again. A removed photo is left unexamined,
      // so it is read if Undo restores it; any other answer is final.
      if (fetched.error === 'tool_failed' || fetched.error === 'outcome_uncertain') {
        incomplete = true
      } else if (fetched.error === 'media_evidence_removed') {
        removedNow.add(item.versionId)
      } else {
        examined.add(item.versionId)
      }
      continue
    }
    const text = textOf(fetched)
    if (!itemsRead[item.versionId]) {
      itemsRead[item.versionId] = scriptedItems(text)
      memory.itemTexts![item.versionId] = text
      memory.itemFromNote![item.versionId] = fetched.evidence_note != null
      await checkpoint()
    }
    const items = itemsRead[item.versionId]
    itemsOn.set(item.versionId, items.length)
    const band = Math.floor(page.height / Math.max(items.length, 1))
    for (const [index, entry] of items.entries()) {
      const at = `${item.versionId}#${index}`
      if (at in observations) {
        continue
      }
      const recorded = await call('record_observation', {
        base_revision: memory.revision,
        evidence_version_id: item.versionId,
        page: page.page,
        region: {
          kind: 'pixels',
          x: 0,
          y: index * band,
          width: page.width,
          height: Math.max(band, 1),
          source_width: page.width,
          source_height: page.height,
        },
        readings: { markings: [entry.marking] },
      })
      memory.revision = String(recorded.revision ?? memory.revision)
      if (!recorded.ok) {
        // As for the photo: a server failure is tried again, and a removed photo's item is left
        // unrecorded.
        if (recorded.error === 'tool_failed') {
          incomplete = true
        } else if (recorded.error === 'media_evidence_removed') {
          removedNow.add(item.versionId)
        } else {
          observations[at] = null
          await checkpoint()
        }
        continue
      }
      recordedSince.add(String(recorded.id))
      observations[at] = {
        id: String(recorded.id),
        marking: entry.marking,
        key: keyOf(entry.marking),
        quantity: entry.quantity,
        revision: memory.revision,
        evidenceId: item.evidenceId,
        readFrom: memory.itemTexts![item.versionId],
        fromNote: memory.itemFromNote![item.versionId],
      }
      await checkpoint()
    }
  }

  // Observations not yet in a lot, from this turn or one that failed, grouped by marking.
  const groups = new Map<string, Observation[]>()
  for (const observation of Object.values(observations)) {
    if (observation && !observation.lotId && !observation.unformed) {
      groups.set(observation.key, [...(groups.get(observation.key) ?? []), observation])
    }
  }
  // Under `/7` the estimate is the identity's, so propose_lot is given none.
  const stageInput = manifest.schema_version === 'bench-intake-input/7'

  const basisOf = (group: Observation[]) =>
    `label · ${group.length > 1 ? `same item in ${group.length} photos` : 'one photo'}`

  const formedThisTurn = new Set<string>()
  for (const [key, recordedGroup] of groups) {
    const existing = memory.lots[key]
    let group = recordedGroup

    // An observation the latest read no longer lists is on a photo Review removed. It stays
    // unplaced rather than refused, so it joins a lot if Undo brings the photo back.
    const keepListed = () => {
      group = group.filter(listed)
    }

    // The same items seen again are one count, never a sum.
    const countedOf = () =>
      group.find((observation) => observation.quantity && noteHolds(observation))

    // Whether the group's count may go to a new lot: the operator owns the count of an observation
    // they have edited, or whose note they have changed. A removed photo leaves the group.
    const countGiven = async (read: BatchLots): Promise<boolean> => {
      const counted = countedOf()
      if (!counted) {
        return true
      }
      if (!ownsCount(read, counted)) {
        return false
      }
      const state = await noteState(counted)
      if (state === 'removed') {
        keepListed()
        return countGiven(read)
      }
      return state === 'holds'
    }

    keepListed()
    // The operator owns the count of an observation they have edited, so the lot is given none. A
    // `/6` lot proposed with a count is planned from a read just before it, so a newer revision of
    // a row the call checks makes it stale; each re-read after a stale reply is checked again.
    let countOwned = true
    if (countedOf() && !existing && !stageInput) {
      const before = await readBatch()
      adopt(before)
      memory.revision = String(before.revision ?? memory.revision)
      keepListed()
      countOwned = await countGiven(before)
    }
    if (!group.length) {
      continue
    }

    const proposeLot = (lotId: string | undefined) => {
      const quantity = countedOf()?.quantity
      return call('propose_lot', {
        base_revision: memory.revision,
        ...(lotId ? { lot_id: lotId } : { label: key }),
        observation_ids: group.map((observation) => observation.id),
        ...(quantity && countOwned && !lotId && !stageInput
          ? { estimated_quantity: quantity, quantity_basis: basisOf(group) }
          : {}),
      })
    }

    let formed = await proposeLot(existing)
    // Rows changed since the revision it planned from: read the batch again, forget a lot Review
    // has retired, leave out observations it removed, and plan again.
    for (let tries = 1; formed.error === 'stale' && tries < BATCH_READ_TRIES; tries += 1) {
      const fresh = await readBatch()
      adopt(fresh)
      memory.revision = String(fresh.revision ?? formed.revision ?? memory.revision)
      const cached = memory.lots[key]
      const cachedLive = fresh.lots.some((lot) => lot.id === cached && !lot.retired)
      if (cached && !cachedLive) {
        delete memory.lots[key]
      }
      keepListed()
      if (!group.length) {
        break
      }
      countOwned = await countGiven(fresh)
      if (!group.length) {
        break
      }
      formed = await proposeLot(memory.lots[key])
    }
    if (!group.length) {
      continue
    }
    memory.revision = String(formed.revision ?? memory.revision)
    if (!formed.ok) {
      // A server failure, or rows still changing, may pass: a later turn plans the group again.
      if (formed.error === 'tool_failed' || formed.error === 'stale') {
        incomplete = true
      } else {
        group.forEach((observation) => (observation.unformed = true))
        await checkpoint()
      }
      continue
    }
    const lotId = String(formed.id)
    memory.lots[key] = lotId
    group.forEach((observation) => (observation.lotId = lotId))
    // A lot that gained observations needs its identity stated against the new set.
    if (!pending.includes(lotId)) {
      pending.push(lotId)
    }
    formedThisTurn.add(lotId)
    await checkpoint()
  }
  // A photo is examined once each item on it is placed in a lot, or will never be.
  for (const [versionId, count] of itemsOn) {
    const placed = Array.from(
      { length: count },
      (_, index) => observations[`${versionId}#${index}`],
    )
    if (
      placed.every(
        (observation) =>
          observation === null || (observation && (observation.lotId || observation.unformed)),
      )
    ) {
      examined.add(versionId)
    }
  }
  memory.examined = [...examined]
  await checkpoint()

  // Every reading placed in the lot, and those an identity has not yet cited.
  const lotReadings = (lotId: string) =>
    Object.values(observations).filter(
      (observation): observation is Observation =>
        observation !== null && observation.lotId === lotId,
    )

  const unpublished = (lotId: string) =>
    lotReadings(lotId).filter((observation) => !observation.published)

  // The identity the lead last stated for a lot, as `lot@version@cited ids@note sources`. It is
  // kept once the lot settles, so a later call that changes nothing states nothing.
  // TODO(KI-008): only removal notices tell the lead its identity is stale; other causes leave it.
  const statedFor = (lotId: string) =>
    memory.identityPublished!.filter((published) => published.startsWith(`${lotId}@`)).at(-1)

  const forgetStated = (lotId: string) => {
    memory.identityPublished = memory.identityPublished!.filter(
      (published) => !published.startsWith(`${lotId}@`),
    )
  }

  // Only the lot's current identity is mapped, so a notice about one it replaced changes nothing.
  const ownIdentity = (lotId: string, proposalId: unknown) => {
    for (const [id, lot] of Object.entries(memory.proposalLots!)) {
      if (lot === lotId) {
        delete memory.proposalLots![id]
      }
    }
    if (proposalId) {
      memory.proposalLots![String(proposalId)] = lotId
    }
  }

  // A settled lot leaves the checkpoint, so a later turn never publishes it twice. A lot with
  // `hidden` readings stays pending, with the identity it last stated, so Undo can bring them back.
  // `held` keeps the lot pending with no hidden reading, while Undo can restore its fallback note.
  const settle = async (
    lotId: string,
    hidden: ReadonlySet<Observation> = new Set(),
    held = false,
  ) => {
    unpublished(lotId)
      .filter((observation) => !hidden.has(observation))
      .forEach((observation) => (observation.published = true))
    if (!hidden.size && !held) {
      memory.pending = pending.filter((id) => id !== lotId)
      pending.splice(0, pending.length, ...memory.pending)
    }
    await checkpoint()
  }

  // A lot that has gone, is retired or can never take an identity settles in full, and its
  // stated identity is forgotten.
  // A retired lot takes no identity again, so nothing held for it is needed.
  const drop = async (lotId: string) => {
    forgetStated(lotId)
    ownIdentity(lotId, undefined)
    delete memory.estimateSent![lotId]
    delete memory.selectedFrom![lotId]
    await settle(lotId)
  }

  // Review's removals: a lot with readings on removed evidence is published again, waiting for
  // Undo, and a lot whose identity the server marked stale states it again.
  const requeue = (lotId: string) => {
    if (!pending.includes(lotId)) {
      pending.push(lotId)
    }
  }

  for (const item of inbox.filter((entry) => entry.kind === 'revision')) {
    // A `/6` notice names no change, so every lot with an identity is checked against the batch.
    if (!stageInput) {
      memory.identityPublished!.forEach((published) => requeue(published.split('@')[0]))
      continue
    }
    const changes = (item.payload?.changes ?? []) as {
      kind: string
      evidence_id?: string
      removed?: boolean
      proposal_id?: string
      state?: string
    }[]
    for (const change of changes) {
      if (change.kind === 'evidence' && change.removed) {
        Object.values(observations)
          .filter((observation) => observation?.evidenceId === change.evidence_id)
          .forEach((observation) => observation?.lotId && requeue(observation.lotId))
        // A lot citing that photo's note in place of its own relies on it too.
        const removedNote = noteOf.get(change.evidence_id ?? '')?.id
        memory
          .identityPublished!.filter((published) =>
            (published.split('@')[3] ?? '')
              .split(',')
              .some((source) => source.startsWith(`${removedNote}:`)),
          )
          .forEach((published) => requeue(published.split('@')[0]))
      }
      const lotId = memory.proposalLots![change.proposal_id ?? '']
      if (change.kind === 'proposal' && change.state === 'stale' && lotId) {
        forgetStated(lotId)
        requeue(lotId)
      }
    }
  }
  await checkpoint()

  // A lot's identity cites the operator's note on its first photo and the lot's current
  // observation set, which makes the identity stable for Research and Images. Later evidence
  // arrives after the opening manifest, so its note may not be citable yet.
  const note =
    evidence.map((item) => noteOf.get(item.evidenceId)).find(Boolean) ?? [...noteOf.values()][0]
  if (!note) {
    // With no note to cite, no identity is published, now or on a later turn. A lot this turn
    // formed must still be in the batch.
    if (pending.some((lotId) => formedThisTurn.has(lotId))) {
      const { lots } = await readBatch()
      if (
        pending.some((lotId) => formedThisTurn.has(lotId) && !lots.some((lot) => lot.id === lotId))
      ) {
        throw new Error('synthetic_lot_version_unread')
      }
    }
    for (const lotId of [...pending]) {
      await drop(lotId)
    }
  } else if (pending.length) {
    let publicationRead = await readBatch()

    const sourceOf = (cited: { id: string; text: string }) => ({
      kind: 'note',
      note_id: cited.id,
      text_sha256: sha256(Buffer.from(cited.text, 'utf8')).toString('hex'),
    })

    // `/7` lists each photo's current note: a sealed note counts only while it is that note, by id
    // and text; an edit saves a new note, and a cleared one is not listed. `/6` lists none.
    const briefConfirms = (sealed: { id: string; text: string }) => {
      if (!publicationRead.evidenceNotes) {
        return true
      }
      const evidenceId = [...noteOf].find(([, candidate]) => candidate === sealed)?.[0]
      const current = evidenceId ? publicationRead.evidenceNotes.get(evidenceId) : undefined
      return current === `${sealed.id}:${sourceOf(sealed).text_sha256}`
    }

    // A lot carried from an earlier turn that has since gone, or whose identity the server refuses
    // outright, is dropped: Review changed it, and it must not block the turn's other lots. A
    // server failure (`tool_failed`) may pass, and a stale reply means rows changed under the
    // citations, which a replacement attempt reads again; either keeps the lot pending and fails
    // the turn, as does anything wrong with a lot this turn formed.
    const retryable = (reply?: Record<string, unknown>) =>
      reply?.error === 'tool_failed' ||
      reply?.error === 'stale' ||
      reply?.error === 'media_evidence_removed'

    const unpublishable = async (lotId: string, code: string, reply?: Record<string, unknown>) => {
      if (formedThisTurn.has(lotId) || retryable(reply)) {
        throw new Error(code)
      }
      await drop(lotId)
    }

    // The note a lot cites when none of its photos has a sealed one: the first sealed note whose
    // photo is still there.
    type Sealed = NonNullable<typeof note>
    // Photo versions a fetch this turn found still there.
    const liveVersions = new Set<string>()
    // Fallback notes found removed or changed this turn.
    const rejectedFallbacks = new Set<Sealed>()
    // Notes relied on that Review has removed or replaced, found this turn, as `note id:`.
    const goneNotes = new Set<string>()

    // Whether a sealed note's photo is still there with the text it was sealed with.
    const sealedNoteState = async (sealed: Sealed): Promise<NoteState> => {
      const evidenceId = [...noteOf].find(([, candidate]) => candidate === sealed)?.[0]
      const version = originals.find((original) => original.evidenceId === evidenceId)
      if (!version) {
        return 'changed'
      }
      if (removedNow.has(version.versionId)) {
        return 'removed'
      }
      const fetched = await call('fetch_evidence', {
        evidence_id: version.evidenceId,
        version_id: version.versionId,
      })
      if (!fetched.ok) {
        if (fetched.error === 'media_evidence_removed') {
          removedNow.add(version.versionId)
          return 'removed'
        }
        return fetched.error === 'tool_failed' || fetched.error === 'outcome_uncertain'
          ? 'unread'
          : 'changed'
      }
      return textOf(fetched).trim() === sealed.text.trim() ? 'holds' : 'changed'
    }

    // Checked for each lot, since Review can change a note between publications.
    // Set when a fallback note was passed over because its photo is removed, which Undo can
    // restore; a label-only lot then waits rather than settling without an identity.
    let fallbackRemoved = false

    const liveFallback = async () => {
      for (const candidate of noteOf.values()) {
        if (rejectedFallbacks.has(candidate)) {
          continue
        }
        // The brief lists no note for a removed photo, nor for a cleared one; a fetch tells
        // them apart. A note the brief lists as replaced is passed over.
        const evidenceId = [...noteOf].find(([, sealed]) => sealed === candidate)?.[0] ?? ''
        const confirmed = briefConfirms(candidate)
        if (!confirmed && publicationRead.evidenceNotes?.has(evidenceId) !== false) {
          rejectedFallbacks.add(candidate)
          continue
        }
        const fetched = await sealedNoteState(candidate)
        const state = !confirmed && fetched === 'holds' ? 'changed' : fetched
        if (state === 'holds') {
          return candidate
        }
        if (state === 'unread') {
          return 'unread'
        }
        fallbackRemoved ||= state === 'removed'
        rejectedFallbacks.add(candidate)
      }
      return null
    }

    // Whether a reading has a count the quantity contract takes.
    const counts = (observation: Observation) => COUNT.test(observation.quantity ?? '')

    // The count a lot states: its newest reading with one among `readings`, recorded after any
    // the operator has edited, since an edit makes the lot's count theirs until a newer reading
    // gives one. Worked out from the readings each time, so Undo brings back the count it had.
    // TODO(KI-009): an edit not yet seen, on a photo since removed, is not counted here.
    const countFor = (lotId: string, readings: Observation[]) => {
      const recorded = lotReadings(lotId)
      const lastEdit = recorded.findLastIndex((observation) => observation.operatorEdited)
      return recorded
        .slice(lastEdit + 1)
        .findLast((observation) => readings.includes(observation) && counts(observation))
    }

    // Whether a `/6` estimate is due: the count to state is not the one the lot's estimate uses.
    const estimateOwed = (lotId: string, readings: Observation[]) => {
      const counted = countFor(lotId, readings)
      return (
        !stageInput && counted !== undefined && memory.estimateSent![lotId]?.from !== counted.id
      )
    }

    const publishLot = async (lotId: string, attempt = 0): Promise<void> => {
      // Each pass leaves out at least one more reading or fallback note, or finds one more reading
      // edited by the operator; an edit is permanent, so each happens once per reading.
      if (attempt > 2 * lotReadings(lotId).length + noteOf.size) {
        throw new Error('synthetic_note_unsettled')
      }
      const { lots, operatorEdited } = publicationRead

      // A write refused because Review removed evidence after the read is planned again from a
      // fresh one, which leaves the removed evidence out or waits for Undo.
      // A refused `/6` estimate means its identity cites what was removed, so that is forgotten
      // too: Undo before the fresh read must not leave it stale.
      const replanned = async (reply: Record<string, unknown>, identityStale = false) => {
        if (reply.error !== 'media_evidence_removed') {
          return false
        }
        // The refusal made the last estimate stale too, so Undo is owed it before the key is lost.
        if (identityStale) {
          await forgetRemoved()
        }
        publicationRead = await readBatch()
        await publishLot(lotId, attempt + 1)
        return true
      }

      // Readings on a photo Review removed are not listed, or are refused when fetched. They
      // wait, with their lot, for Undo; checked again as the lot settles, since a note check
      // can find a removal. Both forms drop a removed photo's observations from lot members too;
      // the brief can withhold a live member whose text names removed evidence, which is left
      // uncited without waiting.
      // Any lot listing a reading, as a member or a suggestion, shows its photo is live.
      const unlisted = (observation: Observation) =>
        !publicationRead.observed.has(observation.id) &&
        !publicationRead.lots.some(
          (lot) =>
            lot.observation_ids.includes(observation.id) ||
            lot.suggested_observation_ids.includes(observation.id),
        )

      // The `/7` brief also withholds a live reading in no lot whose text names removed evidence,
      // so its photo is fetched: only a refusal as removed makes the lot wait. A failed fetch
      // leaves it waiting, as before.
      if (stageInput) {
        for (const observation of lotReadings(lotId).filter(unlisted)) {
          const versionId = versionOf(observation) ?? ''
          if (removedNow.has(versionId) || liveVersions.has(versionId)) {
            continue
          }
          const fetched = await call('fetch_evidence', {
            evidence_id: observation.evidenceId,
            version_id: versionId,
          })
          if (fetched.ok) {
            liveVersions.add(versionId)
          } else if (fetched.error === 'media_evidence_removed') {
            removedNow.add(versionId)
          }
        }
      }

      const isHidden = (observation: Observation) =>
        removedNow.has(versionOf(observation) ?? '') ||
        (unlisted(observation) && !liveVersions.has(versionOf(observation) ?? ''))

      const hiddenNow = () => new Set(lotReadings(lotId).filter(isHidden))

      const stated = () => statedFor(lotId)

      // A removal makes an identity citing the photo stale, and a `/6` estimate with it, so both
      // are stated again; checked again after note checks, which can find a removal.
      const forgetRemoved = async () => {
        forgetStated(lotId)
        delete memory.estimateSent![lotId]
        await checkpoint()
      }

      // The identity and the estimate are each stale once Review removes a reading or note it
      // relies on; they can rely on different ones, since a restated identity keeps the estimate.
      const forgetIfHidden = async () => {
        for (const observation of Object.values(observations)) {
          if (observation && isHidden(observation)) {
            seenRemoved.add(versionOf(observation) ?? '')
          }
        }
        removedNow.forEach((versionId) => seenRemoved.add(versionId))
        const hidden = new Set(
          Object.values(observations)
            .filter((observation): observation is Observation => observation !== null)
            .filter((observation) => seenRemoved.has(versionOf(observation) ?? ''))
            .map((observation) => observation.id),
        )
        const removedNotes = [
          ...goneNotes,
          ...[...noteOf]
            .filter(([evidenceId]) =>
              originals.some(
                (original) =>
                  original.evidenceId === evidenceId && seenRemoved.has(original.versionId),
              ),
            )
            .map(([, sealed]) => `${sealed.id}:`),
        ]

        const relies = (key: string | undefined) => {
          const [, , ids, notes] = key?.split('@') ?? []
          return (
            (ids ?? '').split(',').some((id) => hidden.has(id)) ||
            (notes ?? '')
              .split(',')
              .some((source) => removedNotes.some((note) => source.startsWith(note)))
          )
        }

        if (!relies(stated()) && !relies(memory.estimateSent![lotId]?.key)) {
          return
        }
        if (relies(stated())) {
          forgetStated(lotId)
        }
        if (relies(memory.estimateSent![lotId]?.key)) {
          delete memory.estimateSent![lotId]
        }
        await checkpoint()
      }

      const read = lots.find((lot) => lot.id === lotId)
      if (!read) {
        await unpublishable(lotId, 'synthetic_lot_version_unread')
        return
      }
      // A retired lot takes no identity, now or after Undo.
      if (read.retired) {
        await drop(lotId)
        return
      }
      // Only active members, as the lead recorded them, are cited. An observation only suggested
      // for the lot, placed elsewhere or changed since by the operator is theirs to decide.
      const members = new Set(read.observation_ids)

      // `/7` refuses an identity citing an old revision. `/6` checks none, so an observation the
      // operator has edited is left out there, its count included.
      const asRecorded = (observation: Observation) =>
        publicationRead.observationRevisions
          ? publicationRead.observationRevisions.get(observation.id) === observation.revision
          : !operatorEdited.has(observation.id) && !observation.operatorEdited

      // The brief lists each photo's note as it is now; one replaced since it was sealed no longer
      // vouches for its reading. An edit after the read is refused by the server as stale.
      const sealedCurrent = (observation: Observation) => {
        const sealed = noteOf.get(observation.evidenceId)
        return !sealed || briefConfirms(sealed)
      }

      // An identity can cite only sealed notes, so a reading from a note sealed after the input
      // was cannot be cited.
      const citable = (observation: Observation) =>
        !observation.fromNote || noteOf.has(observation.evidenceId)

      await forgetIfHidden()

      // A new identity replaces the lot's last, so it cites every reading that still holds, not
      // only the new ones.
      const candidatesOf = (listed: Set<string>) =>
        lotReadings(lotId).filter(
          (observation) =>
            !isHidden(observation) &&
            publicationRead.observed.has(observation.id) &&
            citable(observation) &&
            listed.has(observation.id) &&
            asRecorded(observation) &&
            noteHolds(observation) &&
            sealedCurrent(observation),
        )

      const candidates = candidatesOf(members)

      const keyOf = (readings: Observation[]) =>
        `${lotId}@${read.observation_set_version}@${readings
          .map((observation) => observation.id)
          .sort()
          .join(',')}`

      // The readings an identity cites, within the server's limits: new ones first, then those
      // the last identity cited, so an unchanged lot cites the same ones again.
      // The newest new count comes first, so a capped lot still states it.
      // A lot with nothing new keeps the selection its identity stated while all of it can still
      // be cited, so settling never changes what an unchanged lot cites.
      const selected = (readings: Observation[]) => {
        const statedIds = stated()?.split('@')[2]?.split(',') ?? []
        const earlier = readings.filter((observation) => observation.published)
        const newer = readings.filter((observation) => !observation.published)
        const kept = earlier.filter((observation) => statedIds.includes(observation.id))
        // The reading the lot's count comes from is cited first, so a capped lot still states it.
        const counted = countFor(lotId, readings)
        if (
          !newer.length &&
          (!counted || kept.includes(counted)) &&
          kept.length &&
          kept.length === statedIds.length &&
          memory.selectedFrom![lotId] === idsOf(readings)
        ) {
          return kept
        }
        return withinLimits(
          [
            ...(counted ? [counted] : []),
            ...newer.filter((observation) => observation !== counted),
            ...kept.filter((observation) => observation !== counted),
            ...earlier.filter(
              (observation) => !statedIds.includes(observation.id) && observation !== counted,
            ),
          ],
          noteOf,
        )
      }

      // Each note the stated identity or the estimate relies on must still be there as it was
      // sealed, Review being free to remove or correct one at any time; one that is not makes what
      // relies on it stale. `/7` lists notes; under `/6` each is fetched, and one that cannot be read
      // leaves the lot as it is rather than failing the turn.
      const keys = [stated(), memory.estimateSent![lotId]?.key]
      for (const sealed of noteOf.values()) {
        const source = `${sealed.id}:`
        const relied = keys.some((key) =>
          (key?.split('@')[3] ?? '').split(',').some((each) => each.startsWith(source)),
        )
        if (!relied || goneNotes.has(source)) {
          continue
        }
        const state = publicationRead.evidenceNotes
          ? briefConfirms(sealed)
            ? 'holds'
            : 'changed'
          : await sealedNoteState(sealed)
        if (state === 'changed' || state === 'removed') {
          goneNotes.add(source)
        }
      }
      await forgetIfHidden()

      // Nothing new, on the set the identity last stated cites, under notes that hold, since a gone
      // one has made it forgotten: no write is due, and a lot waiting for Undo cannot fail the turn.
      if (
        !candidates.some((observation) => !observation.published) &&
        !estimateOwed(lotId, candidates) &&
        stated()?.startsWith(`${keyOf(selected(candidates))}@`)
      ) {
        await settle(lotId, hiddenNow())
        return
      }
      // `/7` refuses a reading under a replaced note it cites; `/6` does not, and a photo with no
      // sealed note cites none of its own, so those notes are checked as they are now.
      const cited: Observation[] = []
      const unread: Observation[] = []
      // Readings left out for their note, not their photo: a later read cannot bring them back.
      const noteDropped = new Set<Observation>()
      for (const observation of candidates) {
        const state =
          publicationRead.observationRevisions && noteOf.has(observation.evidenceId)
            ? 'holds'
            : await noteState(observation)
        if (state === 'holds') {
          cited.push(observation)
        }
        if (state === 'unread') {
          unread.push(observation)
        }
        if (state === 'changed' || state === 'unread') {
          noteDropped.add(observation)
        }
      }
      // A removal the checks found makes the stated identity stale before anything is selected.
      await forgetIfHidden()
      // A note that could not be read may pass: the lot stays pending for a replacement attempt.
      // One the citation limits would leave out anyway changes nothing.
      const checked = candidates.filter(
        (observation) =>
          (cited.includes(observation) || unread.includes(observation)) && !isHidden(observation),
      )
      const unreadCited = selected(checked).some((observation) => unread.includes(observation))
      if (unreadCited) {
        await unpublishable(lotId, 'synthetic_note_unread', { error: 'tool_failed' })
        return
      }
      // A later check can find the photo of a reading already checked removed. New readings are
      // cited first, so a lot too large for one identity still states its latest.
      const live = cited.filter((observation) => !isHidden(observation))
      cited.splice(0, cited.length, ...selected(live))
      const selectedFrom = idsOf(live)
      if (!cited.length) {
        await settle(lotId, hiddenNow())
        return
      }
      const version = read.observation_set_version
      // A lot with members has a set. Without it, a `/7` identity is refused and a `/6` one
      // publishes but starts no successors.
      if (!version) {
        await unpublishable(lotId, 'synthetic_lot_version_unread')
        return
      }
      // The sealed notes of the photos cited, each once; a lot whose photos arrived after the
      // input was sealed has none yet, and cites the batch's first note as before.
      const citedNotes = [
        ...new Map(
          cited.flatMap((observation) => {
            const sealed = noteOf.get(observation.evidenceId)
            return sealed ? [[sealed.id, sealed] as const] : []
          }),
        ).values(),
      ]
      const fallback = citedNotes.length ? undefined : await liveFallback()
      // Passing over a removed fallback note can make what relied on it stale.
      await forgetIfHidden()
      if (fallback === 'unread') {
        await unpublishable(lotId, 'synthetic_note_unread', { error: 'tool_failed' })
        return
      }
      if (!citedNotes.length && !fallback) {
        // No note is left to cite: as for a batch with none, unless Undo can restore one. The
        // identity that cited the removed note is forgotten and the readings kept new, so Undo
        // states the identity and any estimate again.
        // TODO(KI-012): a fallback note corrected back to its sealed text does not bring the lot back.
        if (fallbackRemoved) {
          await forgetRemoved()
          await settle(lotId, new Set(lotReadings(lotId)), true)
          return
        }
        await settle(lotId, hiddenNow())
        return
      }
      const noteSources = (citedNotes.length ? citedNotes : [fallback!]).map(sourceOf)
      const marking = cited[0].key
      // A `/7` identity states the lot's count. A `/6` estimate is its own proposal, which stands
      // until the count to state changes or a removal makes it stale.
      const counted = countFor(lotId, cited)
      const quantity = stageInput || estimateOwed(lotId, cited) ? counted?.quantity : undefined
      const basis = quantity ? basisOf(cited) : undefined
      const lotSources = [
        { kind: 'observation_set', lot_id: lotId, version },
        // The observations the identity reads; moving one out makes these stale.
        ...cited.map((observation) => ({
          kind: 'evidence_observation',
          evidence_observation_id: observation.id,
          revision: observation.revision,
        })),
      ]
      // Keyed by the set version, the observations cited and the notes relied on, since a removed
      // photo can hide one without moving the version.
      const published = `${keyOf(cited)}@${noteSources
        .map((source) => `${source.note_id}:${source.text_sha256}`)
        .sort()
        .join(',')}`

      // Kept, so a retried estimate never states the identity again; one stated before replaces
      // nothing still current.
      const recordStated = async () => {
        forgetStated(lotId)
        memory.identityPublished!.push(published)
        memory.selectedFrom![lotId] = selectedFrom
        await checkpoint()
      }

      if (
        published === stated() &&
        !estimateOwed(lotId, cited) &&
        !cited.some((observation) => !observation.published)
      ) {
        await settle(lotId, hiddenNow())
        return
      }
      if (stageInput) {
        if (published === stated()) {
          await settle(lotId, hiddenNow())
          return
        }
        const identity = await call('propose', {
          // A `/7` identity cites the note of the lot's own photo, when it was sealed.
          proposal: examineIdentity(
            lotId,
            marking,
            cited.map((observation) => observation.id),
            new Map(cited.map((observation) => [observation.id, observation.marking])),
            noteSources,
            lotSources,
            { quantity, basis },
          ),
        })
        // A refused identity fails the turn rather than leaving the lot without one unseen.
        if (!identity.ok) {
          if (!(await replanned(identity))) {
            await unpublishable(lotId, 'synthetic_identity_refused', identity)
          }
          return
        }
        ownIdentity(lotId, identity.id)
        // One checkpoint, so a stop between writes never leaves the new identity's readings new.
        forgetStated(lotId)
        memory.identityPublished!.push(published)
        memory.selectedFrom![lotId] = selectedFrom
        await settle(lotId, hiddenNow())
        return
      }
      // A failed estimate is retried on a later turn, since the count to state still differs.
      if (published !== stated()) {
        const identity = await call('propose', {
          proposal: {
            schema_version: 'bench-intake-proposal/5',
            subject_id: lotId,
            summary: `Identity from the label: ${marking}.`,
            sources: noteSources,
            relies_on: { fields: ['identity'], sources: [...noteSources, ...lotSources] },
          },
        })
        if (!identity.ok) {
          if (!(await replanned(identity))) {
            await unpublishable(lotId, 'synthetic_identity_refused', identity)
          }
          return
        }
        ownIdentity(lotId, identity.id)
        await recordStated()
      }
      // The estimate is its own proposal, so a quantity answer leaves the identity current. Review
      // may have changed a note since the identity; then the lot is published again from the
      // readings that still hold, each pass leaving out at least one more.
      if (quantity) {
        const states = await Promise.all(cited.map((observation) => noteState(observation)))
        // An unread note on a photo another fetch found removed is planned around, not failed on.
        const unreadLive = cited.some(
          (observation, index) =>
            states[index] === 'unread' && !removedNow.has(versionOf(observation) ?? ''),
        )
        if (unreadLive) {
          await unpublishable(lotId, 'synthetic_note_unread', { error: 'tool_failed' })
          return
        }
        // A removal found here changes what is cited, so the fallback is checked only once replanned.
        if (states.includes('removed')) {
          publicationRead = await readBatch()
          await publishLot(lotId, attempt + 1)
          return
        }
        // A fallback note is checked again too; a changed one is passed over for the next.
        const fallbackState = fallback ? await sealedNoteState(fallback) : 'holds'
        if (fallbackState === 'unread') {
          await unpublishable(lotId, 'synthetic_note_unread', { error: 'tool_failed' })
          return
        }
        if (fallback && fallbackState !== 'holds') {
          fallbackRemoved ||= fallbackState === 'removed'
          rejectedFallbacks.add(fallback)
        }
        // Review may also have edited or moved a cited observation since the identity.
        // TODO(KI-026): a `/6` read has no note revisions, so a note corrected since the fetch passes.
        publicationRead = await readBatch()
        const now = publicationRead.lots.find((lot) => lot.id === lotId)
        // The lot is planned again from this read unless that would start from the same readings:
        // an edit, removal or Undo since, cited or not, can change what to cite and the count.
        const unchanged =
          now !== undefined &&
          !now.retired &&
          countFor(lotId, cited) === counted &&
          now.observation_set_version === version &&
          // Removal and Undo change which members are listed, not the set's version.
          now.observation_ids.length === members.size &&
          now.observation_ids.every((id) => members.has(id)) &&
          idsOf(
            candidatesOf(new Set(now.observation_ids)).filter(
              (observation) => !noteDropped.has(observation),
            ),
          ) === selectedFrom &&
          cited.every(
            (observation) =>
              now.observation_ids.includes(observation.id) &&
              !publicationRead.operatorEdited.has(observation.id),
          )
        if (!unchanged || fallbackState !== 'holds' || states.some((state) => state !== 'holds')) {
          await publishLot(lotId, attempt + 1)
          return
        }
      }
      if (quantity) {
        const estimate = await call('propose', {
          proposal: {
            schema_version: 'bench-intake-proposal/5',
            subject_id: lotId,
            summary: `Estimated ${quantity} from the label.`,
            sources: noteSources,
            quantity: { value: quantity, status: 'estimated' },
            relies_on: { fields: ['quantity'], sources: [...noteSources, ...lotSources] },
          },
        })
        if (!estimate.ok) {
          if (!(await replanned(estimate, true))) {
            await unpublishable(lotId, 'synthetic_estimate_refused', estimate)
          }
          return
        }
        memory.estimateSent![lotId] = { from: counted!.id, key: published }
      }
      await settle(lotId, hiddenNow())
    }

    for (const lotId of [...pending]) {
      await publishLot(lotId)
    }
  }
  if (incomplete) {
    throw new Error('synthetic_examination_incomplete')
  }
}
