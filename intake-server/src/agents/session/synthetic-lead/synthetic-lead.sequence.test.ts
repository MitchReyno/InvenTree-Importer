import { useSystemClock } from '#test/support/clocks.ts'
// The synthetic lead's seeded sequences of Review events, and the sequences they found failing.
import { assert, expect, afterAll, test, describe } from 'vitest'
import { randomUUID } from 'node:crypto'
import { executedTuples, runs, sha256Hex } from '@invimport/test-kit'
import { check, fc } from '@invimport/test-kit/sequence'
import type { BriefEntryDto } from '@invimport/contracts'
import { checked } from '@invimport/contracts/testing'
import { estimateEvidenceMoved } from '#/agents/tools/estimate-evidence.ts'
import { syntheticLeadTurn } from './synthetic-lead.ts'
import {
  type Photo,
  type Reply,
  TOOL_FAILED,
  deliveredNotice,
  leadInput,
  lotId,
  noteIdOf,
  page,
  pinned,
  saved,
  withCwd,
} from '#test/support/synthetic-lead-world.ts'

useSystemClock()

describe('synthetic-lead.sequence', () => {
  const OPERATOR_ID = '00000000-0000-4000-8000-0000000000aa'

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

  type Draws = ReturnType<typeof seeded>

  /**
   * Draws from a fast-check tape of 32-bit values, then zeros once it runs out, so shrinking
   * simplifies the choices a sequence makes.
   */
  function taped(tape: readonly number[]): Draws {
    let at = 0
    const next = () => (tape[at++] ?? 0) / 4294967296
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
  }

  /** What a proposal may cite: each set's version, each reading's revision and each current note. */
  interface Evidence {
    entries: BriefEntryDto[]
    sets: Map<string, string>
    readings: Map<string, { revision: string; live: boolean }>
    /** The digest of each photo's current note, by the note's id. */
    notes: Map<string, { digest: string; live: boolean }>
  }

  /**
   * A batch Review changes that answers each proposal as the server does, and checks it against
   * what the lead may cite. It keeps every accepted proposal, marking one stale as the server does:
   * on removing a photo it cites or relies on the note of and on editing a reading it cites, which
   * the next notice reports.
   */
  function reviewWorld(rng: Draws, log: string[]) {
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
    // What Review sent since the last turn, one notice for each action, in order.
    const sent: Record<string, unknown>[] = []
    let revision = 3
    let injection: Injection | undefined
    // A Review event that lands within a turn: just after an identity, before the facts that follow
    // it, or just before the call that `calls` more precede.
    let midway: { calls: number | 'identity'; act: () => void } | undefined
    // What the lead's last batch read gave.
    let lastRead: Evidence | undefined
    // A proposal this turn was refused as stale for something Review changed after that read.
    let overtaken = false
    // Photos Undo restored since that read.
    const restoredSince = new Set<string>()
    // Lots with a reading on a photo Undo restored between a read and the lead's check of it. The
    // lead takes the reading as withheld for its text, so the lot settles without it.
    // TODO(#1446): drop this once the lead reads the batch again.
    const overlooked = new Set<string>()
    // The text each photo's last fetch gave.
    const fetched = new Map<string, string>()
    // Lots touched by an edit the server neither announces nor stales, until the lead next writes
    // for them: their proposals stay current as they are, so only the identity's staleness is checked.
    const quiet = new Set<string>()
    const markQuiet = () => [...lots.keys()].forEach((lot) => quiet.add(lot))
    let fired = false

    const short = (versionId: string) => versionId.slice(0, 1)
    const photoOf = (id: string) => short(readings.get(id)!.versionId)
    const live = (id: string) => !photos.get(readings.get(id)!.versionId)!.removed
    const citable = (id: string) => {
      const reading = readings.get(id)
      return (
        reading !== undefined &&
        live(id) &&
        !reading.edited &&
        photos.get(reading.versionId)!.text === reading.text
      )
    }
    // A sealed photo's note as it is now: saving a changed note gives it a new id.
    const noteOn = (versionId: string) => {
      const photo = photos.get(versionId)!
      return photo.sealed !== undefined && photo.text.trim()
        ? {
            id: noteIdOf({ evidenceId: photo.evidenceId, versionId, note: photo.text }),
            digest: sha256Hex(photo.text),
          }
        : undefined
    }
    // A removed photo's note is not listed.
    const noteNow = (versionId: string) =>
      photos.get(versionId)!.removed ? undefined : noteOn(versionId)

    // The reading a lot's count should come from: its newest citable one with a count, recorded
    // after any the operator has edited, whose count is then theirs.
    const expected = (lot: string) => {
      const order = [...readings.keys()].filter((id) => lots.get(lot)!.includes(id))
      const lastEdit = order.findLastIndex((id) => readings.get(id)!.edited)
      return order
        .slice(lastEdit + 1)
        .findLast((id) => citable(id) && readings.get(id)!.count !== undefined)
    }

    // The reason each stale change gives, as Review sends it (processing/currentness.service.ts).
    const makeStale = (
      affected: (proposal: WorldProposal) => boolean,
      reason: 'evidence_removed' | 'operator_correction',
    ) =>
      proposals
        .filter((each) => !each.stale && affected(each))
        .map((proposal) => {
          proposal.stale = true
          return {
            kind: 'proposal',
            proposal_id: proposal.id,
            proposal_kind: proposal.kind === 'identity' ? 'examine-identity/2' : 'examine-facts/1',
            state: 'stale',
            reason,
          }
        })
    // The lead is told each change (processing/currentness.service.ts, notifyRevision).
    const sendRevision = (changes: Record<string, unknown>[]) => {
      sent.push({
        id: randomUUID(),
        seq: '2',
        kind: 'revision',
        payload: checked('SessionRevisionV2', {
          schema_version: 'bench-intake-revision/2',
          fields: ['identity'],
          reason: 'Review changed the batch.',
          changes,
          source: { kind: 'operator', actor_id: OPERATOR_ID },
          brief_revision: String(revision),
        }),
      })
    }
    // TODO(#398): misses an identity relying on the lot's observation set, not citing the photo.
    const onPhoto = (versionId: string) => (proposal: WorldProposal) =>
      proposal.cited.some((id) => readings.get(id)?.versionId === versionId) ||
      proposal.notes.includes(noteNow(versionId)?.id ?? '')

    // A removal stales every current proposal citing the photo, a reading on it or its note, and
    // sends a revision notice (processing/currentness.service.ts, evidenceRemoved).
    const remove = (versionId: string) => {
      const photo = photos.get(versionId)!
      const stale = makeStale(onPhoto(versionId), 'evidence_removed')
      photo.removed = true
      revision += 1
      sendRevision([{ kind: 'evidence', evidence_id: photo.evidenceId, removed: true }, ...stale])
    }
    // Undo sends the lead each restored photo as new evidence (processing/currentness.service.ts,
    // evidenceRestored), even one whose delivery it has already acknowledged.
    const restore = (versionId: string) => {
      const photo = photos.get(versionId)!
      photo.removed = false
      restoredSince.add(versionId)
      sent.push(deliveredNotice({ evidenceId: photo.evidenceId, versionId }))
      revision += 1
    }
    // Review's actions due before a call this turn, each acting once.
    let due: {
      before: (name: string, args: Record<string, unknown>) => boolean
      act: () => void
    }[] = []
    // A note edit stales nothing and sends no notice (media/edit.service.ts, evidence_note); a
    // proposal citing the replaced note is refused instead (agents/tools/handlers.service.ts).
    const editNote = (versionId: string, text: string) => {
      markQuiet()
      const photo = photos.get(versionId)!
      if (photo.sealed !== undefined && photo.text !== photo.sealed && text === photo.sealed) {
        reverted.add(versionId)
      }
      photo.text = text
      revision += 1
    }
    // An operator edit stales the proposals citing the reading and tells the lead
    // (processing/currentness.service.ts, observationCorrected).
    // TODO(#399): a correction is not itself announced, with its fields and values.
    const editReading = (id: string) => {
      readings.get(id)!.edited = true
      revision += 1
      readings.get(id)!.revision = String(revision)
      const stale = makeStale((proposal) => proposal.cited.includes(id), 'operator_correction')
      if (stale.length) {
        sendRevision(stale)
      }
    }

    const lotEntries = () =>
      [...lots].map(([id, members]) => {
        const ids = members.filter(live)
        // A set's version changes only when an observation joins or leaves the lot, not when Review
        // hides one (capture/evidence-observations.service.ts, bumpObservationSet).
        const set = `${id}:${members.join(',')}`
        if (!versions.has(set)) {
          versions.set(set, String(versions.size + 1))
        }
        return { id, version: versions.get(set)!, ids }
      })

    const entriesNow = () => {
      const lotOf = (id: string) =>
        [...lots].find(([, members]) => members.includes(id))?.[0] ?? null
      const listed = [...readings].filter(([id]) => live(id))
      return [
        ...lotEntries().map((lot) => ({
          kind: 'lot',
          lot_id: lot.id,
          part_subject_id: null,
          observation_set_version: lot.version,
          observation_ids: lot.ids,
        })),
        ...listed.map(([id, reading]) => ({
          kind: 'observation',
          observation: {
            id,
            evidence_version_id: reading.versionId,
            lot_id: lotOf(id),
            revision: reading.revision,
            operator_edited: reading.edited,
          },
        })),
        ...[...photos].flatMap(([versionId, photo]) => {
          const note = noteNow(versionId)
          return [
            ...(photo.removed
              ? []
              : [
                  {
                    kind: 'evidence',
                    evidence_id: photo.evidenceId,
                    version_id: versionId,
                    regions: listed
                      .filter(([, reading]) => reading.versionId === versionId)
                      .map(([id]) => ({ observation_id: id, lot_id: lotOf(id) })),
                  },
                ]),
            ...(note
              ? [
                  {
                    kind: 'note',
                    subject_id: null,
                    evidence_id: photo.evidenceId,
                    note_id: note.id,
                    text_sha256: note.digest,
                  },
                ]
              : []),
          ]
        }),
      ]
    }

    const evidenceNow = (): Evidence => ({
      entries: entriesNow() as unknown as BriefEntryDto[],
      sets: new Map(lotEntries().map((lot) => [lot.id, lot.version])),
      readings: new Map(
        [...readings].map(([id, reading]) => [id, { revision: reading.revision, live: live(id) }]),
      ),
      notes: new Map(
        [...photos].flatMap(([versionId, photo]) => {
          const note = noteOn(versionId)
          return note ? [[note.id, { digest: note.digest, live: !photo.removed }] as const] : []
        }),
      ),
    })

    // Why the server refuses what a proposal relies on: a reading, set or note no longer as cited
    // is stale, and only then is one on a removed photo refused for it
    // (agents/tools/current-reliance.service.ts, requireCurrentReliance, refuseRemovedSources).
    const refusalOf = (sources: Record<string, unknown>[], evidence: Evidence) => {
      const cited = sources.map((source) => {
        if (source.kind === 'observation_set') {
          return evidence.sets.get(String(source.lot_id)) === source.version ? 'holds' : 'stale'
        }
        const [found, holds] =
          source.kind === 'note'
            ? [
                evidence.notes.get(String(source.note_id)),
                evidence.notes.get(String(source.note_id))?.digest === source.text_sha256,
              ]
            : [
                evidence.readings.get(String(source.evidence_observation_id)),
                evidence.readings.get(String(source.evidence_observation_id))?.revision ===
                  source.revision,
              ]
        if (!holds) {
          return 'stale'
        }
        return found!.live ? 'holds' : 'media_evidence_removed'
      })
      return (['stale', 'media_evidence_removed'] as const).find((reason) => cited.includes(reason))
    }

    const propose = (proposal: Record<string, unknown>): Reply => {
      const lot = String(proposal.subject_id)
      const sources = (proposal.relies_on as { sources: Record<string, unknown>[] }).sources
      const cited = sources
        .filter((source) => source.kind === 'evidence_observation')
        .map((source) => String(source.evidence_observation_id))
      const notes = sources.filter((source) => source.kind === 'note')
      const kind = proposal.quantity === undefined ? 'identity' : 'estimate'
      // Only what Review changed since the lead's last read excuses relying on it.
      const unread = refusalOf(sources, lastRead!)
      if (unread) {
        violations.push(`an ${kind} relies on what its last read showed as ${unread}`)
      }
      // A count is refused too when what it could rest on has changed since that read
      // (agents/tools/brief-read.service.ts, requireEstimateEvidenceRead).
      const now = evidenceNow()
      const refusal =
        refusalOf(sources, now) ??
        (kind === 'estimate' && estimateEvidenceMoved(lastRead!.entries, now.entries, lot)
          ? 'stale'
          : undefined)
      if (refusal) {
        overtaken ||= refusal === 'stale'
        log.push(`  → ${kind} refused: ${refusal}`)
        return { ok: false, error: refusal }
      }
      for (const id of cited.filter((each) => !citable(each))) {
        violations.push(`a proposal cites ${photoOf(id)}, which cannot be cited`)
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
      if (!fired && injection === kind) {
        fired = true
        return TOOL_FAILED
      }
      if (!fired && injection === 'race' && value !== undefined) {
        fired = true
        remove(readings.get(rng.pick(cited))!.versionId)
        return { ok: false, error: 'media_evidence_removed' }
      }
      writes.push('propose')
      quiet.delete(lot)
      if (
        lots
          .get(lot)!
          .filter(citable)
          .every((id) => cited.includes(id))
      ) {
        overlooked.delete(lot)
      }
      // A facts record replaces the lot's earlier one, with no notice
      // (processing/stable-identity.service.ts, supersedeEarlierFacts).
      if (kind === 'estimate') {
        for (const earlier of proposals) {
          if (earlier.lot === lot && earlier.kind === 'estimate') {
            earlier.stale = true
          }
        }
      }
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
      if (kind === 'identity' && midway?.calls === 'identity') {
        const { act } = midway
        midway = undefined
        act()
      }
      return { ok: true, id }
    }

    const call = async (name: string, args: Record<string, unknown>): Promise<Reply> => {
      while (due[0]?.before(name, args)) {
        due.shift()!.act()
      }
      if (midway && midway.calls !== 'identity' && midway.calls-- === 0) {
        const { act } = midway
        midway = undefined
        act()
      }
      switch (name) {
        case 'read_batch':
          lastRead = evidenceNow()
          restoredSince.clear()
          for (const [id, reading] of readings) {
            reading.editSeen ||= reading.edited && live(id)
          }
          return page(String(revision), lastRead.entries as unknown as Record<string, unknown>[])
        case 'fetch_evidence': {
          if (!fired && injection === 'fetch') {
            fired = true
            return TOOL_FAILED
          }
          const photo = photos.get(String(args.version_id))!
          if (photo.removed) {
            return { ok: false, error: 'media_evidence_removed' }
          }
          fetched.set(String(args.version_id), photo.text)
          for (const [lot, members] of restoredSince.has(String(args.version_id)) ? lots : []) {
            if (members.some((id) => readings.get(id)!.versionId === args.version_id)) {
              overlooked.add(lot)
            }
          }
          const pages = { pages: [{ page: 1, width: 100, height: 100 }] }
          return photo.label
            ? { ok: true, ...pages, evidence_label: photo.text }
            : { ok: true, ...pages, evidence_note: photo.text }
        }
        case 'record_observation': {
          const versionId = String(args.evidence_version_id)
          if (photos.get(versionId)!.removed) {
            return { ok: false, error: 'media_evidence_removed' }
          }
          const text = fetched.get(versionId)!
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
      const read = new Set([...readings.values()].map((reading) => reading.versionId))
      for (const [versionId, photo] of photos) {
        if (!photo.removed && !read.has(versionId)) {
          found.push(`photo ${short(versionId)} was never read`)
        }
      }
      for (const [lot, members] of lots) {
        const citableMembers = members.filter(citable)
        if (!citableMembers.length || !noteToCite() || revertedIn(members) || overlooked.has(lot)) {
          continue
        }
        const of = (kind: WorldProposal['kind']) =>
          proposals.filter((proposal) => proposal.lot === lot && proposal.kind === kind).at(-1)
        const identity = of('identity')
        const estimate = of('estimate')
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
        if (count && (estimate?.stale || estimate?.value !== count)) {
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
      arm: (event: typeof midway) => {
        midway = event
      },
      /** Review's actions in this turn, in order, each just before the call it waits for. */
      schedule: (actions: typeof due) => {
        due = actions
      },
      settledViolations,
      notices: () => sent.splice(0),
      inject: (next: Injection | undefined) => {
        injection = next
        fired = false
        overtaken = false
      },
      /** Whether the turn may fail: a call failed, or Review overtook what a proposal relied on. */
      mayFail: () => fired || overtaken,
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
  function runSequence(seed: number, steps: number, labelOnly = false) {
    // The mid-turn draws have their own generators, so each seed's main sequence is unchanged.
    const draws = [seeded(seed), seeded(seed + 1_000_003), seeded(seed + 2_000_003)] as const
    return runWorld(...draws, `seed ${seed}`, steps, labelOnly)
  }

  /**
   * One sequence drawn from `rng`. Review events within a turn are drawn from `midwayRng`, and those
   * around a delivered photo's first fetch from `deliveryRng`.
   */
  function runWorld(
    rng: Draws,
    midwayRng: Draws,
    deliveryRng: Draws,
    label: string,
    steps: number,
    labelOnly: boolean,
  ) {
    return withCwd(async (cwd) => {
      const log: string[] = []
      const world = reviewWorld(rng, log)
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
        const inbox = [...unacknowledged, ...notices, ...world.notices()]
        unacknowledged = []
        try {
          await syntheticLeadTurn(world.call, leadInput(sealed), cwd, inbox as never[])
        } catch (error) {
          unacknowledged = inbox
          if (!world.mayFail()) {
            world.violations.push(`a turn failed: ${(error as Error).message}`)
          }
        }
        world.inject(undefined)
        if (process.env.SEQUENCE_DEBUG) {
          const memory = await saved(cwd)
          log.push(
            `      [pending ${memory.pending.length}; ${memory.identityPublished.join(' ')}]`,
          )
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
      const apply = (event: string, from: Draws, prefix = '') => {
        const present = [...world.photos].filter(([, photo]) => !photo.removed)
        const removed = [...world.photos].filter(([, photo]) => photo.removed)
        const editable = present.filter(([, photo]) => !photo.label)
        const editableReadings = [...world.readings]
          .filter(([id, reading]) => world.citable(id) && !reading.edited)
          .map(([id]) => id)
        if (event === 'remove') {
          const [versionId] = from.pick(present)
          world.remove(versionId)
          log.push(`${prefix}remove ${versionId.slice(0, 1)}`)
        } else if (event === 'undo') {
          const [versionId] = from.pick(removed)
          world.restore(versionId)
          log.push(`${prefix}undo ${versionId.slice(0, 1)}`)
        } else if (event === 'edit') {
          const [versionId] = from.pick(editable)
          world.editNote(versionId, `LED 0603 red${counted(from)}`)
          log.push(
            `${prefix}edit ${versionId.slice(0, 1)} to "${world.photos.get(versionId)!.text}"`,
          )
        } else {
          const id = from.pick(editableReadings)
          world.editReading(id)
          log.push(
            `${prefix}operator edits the reading of ${world.readings.get(id)!.versionId.slice(0, 1)}`,
          )
        }
      }
      log.push(`start: ${sealed.map((photo) => photo.note).join(' | ')}`)
      await turn([])
      for (let step = 0; step < steps && !world.violations.length; step += 1) {
        const events = [...reviewEvents(), ...(later.length ? ['extend', 'extend'] : [])]
        const event = rng.pick(events)
        // A removal and Undo send their notices, which the world queues; edits send none.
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
          // Review removes it just before the lead's first fetch, and may undo that some calls later.
          if (deliveryRng.next() > 0.6) {
            const name = photo.versionId.slice(0, 1)
            let callsUntilUndo = 1 + Math.floor(deliveryRng.next() * 6)
            const removal = {
              before: (tool: string, args: Record<string, unknown>) =>
                tool === 'fetch_evidence' && args.version_id === photo.versionId,
              act: () => {
                world.remove(photo.versionId)
                log.push(`    before its fetch: remove ${name}`)
              },
            }
            const undo = {
              before: () => callsUntilUndo-- === 0,
              act: () => {
                world.restore(photo.versionId)
                log.push(`    later in the turn: undo ${name}`)
              },
            }
            world.schedule(deliveryRng.next() > 0.5 ? [removal, undo] : [removal])
          }
        }
        if (event !== 'remove' && event !== 'undo' && rng.next() < 0.3) {
          const injection = rng.pick<Injection>(['fetch', 'identity', 'estimate', 'race'])
          world.inject(injection)
          log.push(`  with a ${injection} failure`)
        }
        if (midwayRng.next() < 0.5) {
          world.arm({
            calls: midwayRng.next() < 0.5 ? 'identity' : Math.floor(midwayRng.next() * 10),
            act: () => {
              const options = reviewEvents()
              if (options.length) {
                apply(midwayRng.pick(options), midwayRng, '    midway: ')
              }
            },
          })
        }
        await turn(notices)
        world.arm(undefined)
        world.schedule([])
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
      assert.deepEqual(world.violations, [], `${label}:\n${log.join('\n')}`)
    })
  }

  /** Each variant names the inputs that change the generated scenario. */
  const SEQUENCE_VARIANTS = [
    { id: 'one-item', labelOnly: false },
    { id: 'label-only', labelOnly: true },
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
          await runSequence(seed, SEQUENCE_STEPS, variant.labelOnly)
        }
      })
    }
    // After the file's tests, so a run filtered to some chunks still reports the seeds it started.
    afterAll(() => {
      executed.report()
    })
  }

  // Fixed, not SEQUENCE_STEPS, so a replay line names the whole case.
  const TAPE_STEPS = 8
  const TAPE = fc.array(fc.integer({ min: 0, max: 0xffffffff }), { maxLength: 400, size: 'max' })

  // The same world and invariants, with choices fast-check can shrink; the seeded corpus above stays.
  for (const variant of SEQUENCE_VARIANTS) {
    test(`fast-check: sequences of Review events keep the lead within its invariants (${variant.id})`, async () => {
      await check(
        'intake/synthetic-lead-fc',
        variant.id,
        [TAPE, TAPE, TAPE, fc.integer({ min: 1, max: TAPE_STEPS })],
        async (main, midway, delivery, steps) => {
          const draws = [taped(main), taped(midway), taped(delivery)] as const
          await runWorld(...draws, 'tape', steps, variant.labelOnly)
        },
      )
    })
  }

  // Sequences longer runs found failing, kept as regressions.
  test('recorded sequences stay within the invariants', async () => {
    // A count the operator edited was made owed to Undo, blocking a later removal's count.
    await runSequence(4732, 16)
    // An estimate citing a reading the restated identity left out was not made stale by its removal.
    await runSequence(36, 8)
    // A note corrected on a settled lot was never noticed, so its reading stayed cited.
    await runSequence(95, 8)
    // Review edited a crystal reading while the lead published another lot.
    await runSequence(197, 8, true)
    // An estimate resting on a fallback note was not made stale when that note's photo was removed.
    await runSequence(1195, 16)
    // A facts record made stale by a removal mid-turn was not sent again after Undo.
    await runWorld(
      taped([
        0, 0, 0, 2863311531, 0, 0, 1288490189, 2863311863, 818749816, 2895344214, 734367854,
        3886993862, 1162949982,
      ]),
      taped([]),
      taped([]),
      'tape',
      2,
      true,
    )
  })

  /** The sequence world driven by hand: sealed photos, delivered label photos and lead turns. */
  function drivenWorld(cwd: string, sealed: Photo[]) {
    const log: string[] = []
    const world = reviewWorld(seeded(1), log)
    for (const photo of sealed) {
      world.photos.set(photo.versionId, {
        evidenceId: photo.evidenceId,
        text: photo.note,
        label: false,
        removed: false,
        sealed: photo.note,
      })
    }
    const turn = (notices: unknown[] = [], call = world.call) =>
      syntheticLeadTurn(call, leadInput(sealed), cwd, [...notices, ...world.notices()] as never[])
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

  test('a count sent after an earlier removal is the one restored when its own photo is removed', async () => {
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
      assert.strictEqual(estimates().at(-1), '9')

      await toggle(counted, false)

      assert.strictEqual(estimates().at(-1), '9')
      assert.deepEqual(world.violations, [])
    })
  })

  test('a count from an older reading restored first does not settle what a newer one is owed', async () => {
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
      assert.deepEqual(estimates(), ['5', '5', '9', '5'])

      await toggle(older, false)
      await toggle(newer, false)

      assert.strictEqual(estimates().at(-1), '9')
      assert.deepEqual(world.violations, [])
    })
  })

  test('a count restored by Undo is stated again in place of its stand-in', async () => {
    await withCwd(async (cwd) => {
      const first = pinned('1', 'LED 0603 red ×5')
      const later = pinned('a', '')
      const { world, turn, deliver, toggle, estimates } = drivenWorld(cwd, [first])
      await turn([])
      await deliver(later, 'Photo a: LED 0603 red ×9')
      await toggle(later, true)
      assert.deepEqual(estimates(), ['5', '9', '5'])

      await toggle(later, false)

      assert.deepEqual(estimates(), ['5', '9', '5', '9'])
      assert.deepEqual([...world.violations, ...world.settledViolations()], [])
    })
  })

  test('a label-only lot whose fallback note is removed is stated again with its count after Undo', async () => {
    await withCwd(async (cwd) => {
      const sealed = pinned('1', 'LED 0603 red ×5')
      const crystal = pinned('a', '')
      const { world, turn, deliver, toggle, log } = drivenWorld(cwd, [sealed])
      await turn([])
      await deliver(crystal, 'Photo a: Crystal 16 MHz ×7')
      const crystalWrites = () => log.filter((line) => line.startsWith('  → crystal')).length
      assert.strictEqual(crystalWrites(), 2)

      await toggle(sealed, true)
      assert.strictEqual(crystalWrites(), 2)
      await toggle(sealed, false)

      assert.strictEqual(crystalWrites(), 4)
      assert.deepEqual([...world.violations, ...world.settledViolations()], [])
    })
  })

  test('an older count is not sent once a newer reading is edited after the identity', async () => {
    await withCwd(async (cwd) => {
      const older = pinned('1', 'LED 0603 red ×5')
      const newer = pinned('2', 'LED 0603 red ×9')
      const later = pinned('a', '')
      const { world, turn, deliver, estimates } = drivenWorld(cwd, [older, newer])
      await turn()
      assert.deepEqual(estimates(), ['9'])
      const newerReading = [...world.readings].find(
        ([, reading]) => reading.versionId === newer.versionId,
      )![0]

      // Review corrects the newer note, so the identity leaves out its reading; the operator edits
      // that reading just after the identity is accepted.
      world.editNote(newer.versionId, 'LED 0603 red ×10')
      world.arm({ calls: 'identity', act: () => world.editReading(newerReading) })
      await expect(deliver(later, 'Photo a: LED 0603 red')).rejects.toThrow(
        /synthetic_estimate_refused/,
      )
      await turn()

      assert.deepEqual(estimates(), ['9'])
      assert.deepEqual(world.violations, [])
    })
  })

  test('a stand-in count is not sent when Undo lands during publication', async () => {
    await withCwd(async (cwd) => {
      const older = pinned('1', 'LED 0603 red ×5')
      const newer = pinned('2', 'LED 0603 red ×9')
      const { world, turn, estimates } = drivenWorld(cwd, [older, newer])
      await turn()
      assert.deepEqual(estimates(), ['9'])

      // Review removes the newer photo, and Undo restores it just after the lead restates the
      // identity without it; the set's version is unchanged by either.
      world.remove(newer.versionId)
      world.arm({ calls: 'identity', act: () => world.restore(newer.versionId) })
      await expect(turn()).rejects.toThrow(/synthetic_estimate_refused/)
      await turn()

      assert.deepEqual(estimates(), ['9', '9'])
      assert.deepEqual([...world.violations, ...world.settledViolations()], [])
    })
  })

  test('a removal seen by the opening read makes the identity stale though Undo lands before publication', async () => {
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

      assert.strictEqual(identities(), 2)
      assert.deepEqual(estimates(), ['9', '9'])
      assert.deepEqual([...world.violations, ...world.settledViolations()], [])
    })
  })

  test("a removal seen by a retry's opening read makes an unsettled identity stale though Undo follows", async () => {
    await withCwd(async (cwd) => {
      const older = pinned('1', 'LED 0603 red ×5')
      const newer = pinned('2', 'LED 0603 red ×9')
      const { world, turn, estimates, log } = drivenWorld(cwd, [older, newer])
      const identities = () => log.filter((line) => line.includes('→ identity')).length
      // The identity is accepted and the estimate fails, so the lot does not settle.
      world.inject('estimate')
      await expect(turn([])).rejects.toThrow(/synthetic_estimate_refused/)
      world.inject(undefined)
      assert.strictEqual(identities(), 1)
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

      assert.strictEqual(identities(), 2, log.join('\n'))
      assert.deepEqual(estimates(), ['9'])
      assert.deepEqual([...world.violations, ...world.settledViolations()], [])
    })
  })
})
