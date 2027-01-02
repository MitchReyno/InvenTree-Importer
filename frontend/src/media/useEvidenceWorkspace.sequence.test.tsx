import { act, renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { expect, test, vi } from 'vitest'
import { validate, type MediaEditDto, type MediaSnapshotDto } from '@invimport/contracts'
import { IntakeRequestError } from '@invimport/contracts/client'
import { check, fc } from '@invimport/test-kit/sequence'
import { ServerStateProvider } from '#/components/query/ServerStateProvider'
import { revisionAfter } from '#/operator/revision-after'
import { fixtureScope } from '#/test/render'
import type { MediaClient } from './types'
import { useEvidenceWorkspace } from './useEvidenceWorkspace'

/** These files are on no lot, so deleting them changes nothing else. */
const NO_IMPACT = {
  lot_ids: [],
  sole_evidence_lot_ids: [],
  cleared_image_lot_ids: [],
  selected_attachment_of: [],
}

const batchId = '10000000-0000-4000-8000-000000000001'
const GROUPS = [8, 9].map((n) => `80000000-0000-4000-8000-00000000000${n}`)
// The first four are in the batch at the start; uploads add the others.
const FILES = [1, 2, 3, 4, 5, 6].map((n) => `60000000-0000-4000-8000-00000000000${n}`)
const STARTING = 4
// A batch's media starts at 1 (`media_batch` in `schema.ts`), and each upload and new group adds one.
const STARTED_AT = 1n + BigInt(STARTING + GROUPS.length)

type Change = MediaEditDto['change']
const UNDO_REFUSED = 'Undo was refused'
const COMMANDS = new Set([
  'delete-one',
  'delete-selected',
  'move-selected',
  'drag',
  'undo',
  'upload',
])
type Loss = 'none' | 'answer' | 'request'
/** Where a command or read waits while something else happens. */
type Gate = 'request' | 'answer' | 'read' | 'read-answer'

function versions(id: string): MediaSnapshotDto['evidence'][number]['versions'] {
  return [
    {
      id: id.replace('0000', '1111'),
      evidence_id: id,
      kind: 'original',
      digest: '0'.repeat(64),
      byte_size: '100',
      media_type: 'image/jpeg',
      state: 'queued',
      decoder_build: null,
      recipe: null,
      pages: [],
    },
  ]
}

interface Request {
  body: string
  /** The revision the operator was acting on, by the test's own account. */
  base: bigint
  undo: boolean
  made?: bigint
}

/** The media routes, as `intake-server/src/media` runs them. */
function mediaServer() {
  let revision = STARTED_AT
  const files = new Map<string, string | null>(FILES.slice(0, STARTING).map((id) => [id, null]))
  const removed = new Map<string, bigint>()
  const requests = new Map<string, Request>()
  // Revisions made by anything the operator's screen hasn't confirmed as their own edit.
  const foreign: bigint[] = []
  const problems: string[] = []
  let loss: Loss = 'none'
  let base = 0n
  let reads = 0
  let failNextRead = false
  let lastReadFailed = false
  // A command failed, and the operator has started nothing since.
  let failed: { undo: boolean; conflict: boolean } | null = null
  let undoing = false
  let gate: { at: Gate; reached: boolean; open: Promise<void>; release: () => void } | null = null

  /** Waits here once when the step asked for something to happen at this point. */
  async function pass(at: Gate) {
    if (gate?.at === at && !gate.reached) {
      gate.reached = true
      await gate.open
    }
  }

  // `projectMediaSnapshot`: removed files leave the evidence and are listed apart.
  function snapshot(): MediaSnapshotDto {
    const all = [...files.keys()]
    const gone = all.filter((id) => removed.has(id))
    const value: MediaSnapshotDto = {
      batch_id: batchId,
      revision: revision.toString(),
      groups: GROUPS.map((id, index) => ({ id, label: `Packet ${index}` })),
      evidence: all
        .filter((id) => !removed.has(id))
        .map((id) => ({
          id,
          label: `Photo ${id.slice(-1)}`,
          group_id: files.get(id)!,
          linked_subject_ids: [],
          versions: versions(id),
        })),
      ...(gone.length
        ? {
            removed: gone.map((id) => ({
              id,
              label: `Photo ${id.slice(-1)}`,
              preview_id: null,
              removed_revision: removed.get(id)!.toString(),
              removed_at: '2026-11-04T00:00:00Z',
              position: all.indexOf(id),
              removed_versions: versions(id).map(({ id: version, kind, media_type }) => ({
                id: version,
                kind,
                media_type,
              })),
            })),
          }
        : {}),
      attachments: [],
      derivations: [],
    }
    validate('MediaSnapshot', value)
    return value
  }

  /** Each edit moves the batch on by one revision (`editMedia` in `edit.service.ts`). */
  function apply(change: Change) {
    revision += 1n
    if (change.kind === 'remove') {
      change.evidence_ids.forEach((id) => removed.set(id, revision))
    } else if (change.kind === 'restore') {
      change.evidence_ids.forEach((id) => removed.delete(id))
    } else if (change.kind === 'move_many') {
      change.evidence_ids.forEach((id) => files.set(id, change.group_id))
    }
  }

  const client: MediaClient = {
    snapshot: vi.fn(async () => {
      const failing = failNextRead
      failNextRead = false
      reads += 1
      const mine = reads
      await pass('read')
      const value = snapshot()
      await pass('read-answer')
      if (mine === reads) {
        lastReadFailed = failing
      }
      if (failing) {
        throw new TypeError('network')
      }
      return value
    }),
    removalImpact: vi.fn(),
    upload: vi.fn(),
    edit: vi.fn(async (_batch: string, input: MediaEditDto, key: string) => {
      failed = null
      try {
        return await edit(input, key)
      } catch (error) {
        failed = {
          undo: requests.get(key)!.undo,
          conflict: error instanceof IntakeRequestError && error.code === 'revision_conflict',
        }
        throw error
      }
    }),
  }

  async function edit(input: MediaEditDto, key: string) {
    const body = JSON.stringify(input)
    const request = requests.get(key) ?? { body, base, undo: undoing }
    requests.set(key, request)
    if (request.body !== body) {
      problems.push('a request key was used for another edit')
    }
    const lost = loss
    loss = 'none'
    await pass('request')
    if (lost === 'request') {
      throw new TypeError('network')
    }
    // A replay does no work and reads the batch as it is by then (`db/answered-by-read.ts`).
    if (request.made === undefined) {
      const changed = foreign.some((made) => made > request.base)
      // `lockMediaBatch` refuses any revision but the current one.
      if (input.expected_revision !== revision.toString()) {
        if (!changed) {
          problems.push(`refused with nothing changed: ${body}`)
        }
        throw new IntakeRequestError(412, 'revision_conflict')
      }
      const ids = 'evidence_ids' in input.change ? input.change.evidence_ids : []

      // An unknown file is refused first (`requireEvidence` in `edit.service.ts`), then a removed
      // one (`requirePresentEvidence` and `removeEvidence` in `removal/`).
      if (ids.some((id) => !files.has(id))) {
        problems.push(`sent for an unknown file: ${body}`)
        throw new IntakeRequestError(404, 'not_found')
      }

      if (ids.some((id) => removed.has(id))) {
        problems.push(`sent for a removed file: ${body}`)
        throw new IntakeRequestError(409, 'media_evidence_removed')
      }

      if (changed) {
        problems.push(`acted over another change: ${body}`)
      }
      apply(input.change)
      request.made = revision
    }
    const value = snapshot()
    await pass('answer')
    if (lost === 'answer') {
      throw new TypeError('network')
    }
    confirmed(key, input.change, request.made)
    return value
  }

  let confirmed: (key: string, change: Change, made: bigint) => void = () => undefined

  return {
    client,
    problems,
    failed: () => failed,
    /** The operator moved on from a failure they were shown. */
    dismissFailure: () => (failed = null),
    failNextRead: () => (failNextRead = true),
    lastReadFailed: () => lastReadFailed,
    onConfirmed: (run: typeof confirmed) => (confirmed = run),
    /** An edit by someone else, when the server would take it. */
    elsewhere(kind: 'remove' | 'restore' | 'move_many', file: number, group: number) {
      const id = FILES[file]!
      if (!files.has(id) || removed.has(id) !== (kind === 'restore')) {
        return
      }
      apply(
        kind === 'move_many'
          ? { kind, evidence_ids: [id], group_id: [null, ...GROUPS][group]! }
          : kind === 'remove'
            ? { kind, evidence_ids: [id], confirmed_impact: NO_IMPACT }
            : { kind, evidence_ids: [id] },
      )
      foreign.push(revision)
    },
    /** An upload adds a file and moves the batch on (`retainOriginal` in `media.service.ts`). */
    upload() {
      const id = FILES[files.size]
      if (id) {
        files.set(id, null)
        revision += 1n
        foreign.push(revision)
      }
      return id
    },
    /** The next command, the revision it acts on and what its first attempt loses. */
    expect(on: bigint, next: Loss, undo = false) {
      base = on
      undoing = undo
      loss = next
    },
    /** A discarded request that was applied is a change the operator never saw confirmed. */
    disown(key: string) {
      const made = requests.get(key)?.made
      if (made !== undefined) {
        foreign.push(made)
      }
    },
    pauseAt(at: Gate) {
      let release = () => {}

      const open = new Promise<void>((resolve) => (release = resolve))
      gate = { at, reached: false, open, release }
    },
    resume() {
      gate?.release()
      gate = null
      loss = 'none'
    },
  }
}

const file = fc.nat({ max: FILES.length - 1 })
const group = fc.nat({ max: GROUPS.length })
const loss = fc.constantFrom<Loss>('none', 'none', 'answer', 'request')
const select = fc.record({
  kind: fc.constant('select' as const),
  files: fc.subarray([0, 1, 2, 3, 4, 5]),
})
const elsewhere = fc.record({
  kind: fc.constant('elsewhere' as const),
  change: fc.constantFrom('remove' as const, 'restore' as const, 'move_many' as const),
  file,
  group,
})
const deleteOne = fc.record({ kind: fc.constant('delete-one' as const), file, loss })
const read = fc.record({ kind: fc.constant('read' as const) })
const reload = fc.record({
  kind: fc.constant('reload' as const),
  fails: fc.constantFrom(false, false, true),
})
const undoMove = fc.record({ kind: fc.constant('undo' as const), loss })
// While a command is being sent the operator can't act, though the page still polls.
const during = fc.option(
  fc.oneof(
    fc.record({
      at: fc.constantFrom<Gate>('request', 'answer'),
      steps: fc.array(fc.oneof(elsewhere, read), {
        minLength: 1,
        maxLength: 2,
      }),
    }),
    {
      weight: 4,
      arbitrary: fc.record({
        at: fc.constantFrom<Gate>('read', 'read-answer'),
        steps: fc.array(
          fc.oneof(
            { weight: 3, arbitrary: select },
            { weight: 3, arbitrary: elsewhere },
            deleteOne,
            undoMove,
            read,
            reload,
          ),
          { minLength: 1, maxLength: 2 },
        ),
      }),
    },
  ),
  { nil: undefined, freq: 2 },
)
const step = fc.oneof(
  select,
  { weight: 2, arbitrary: deleteOne },
  fc.record({ kind: fc.constant('delete-selected' as const), loss }),
  { weight: 2, arbitrary: fc.record({ kind: fc.constant('move-selected' as const), group, loss }) },
  fc.record({ kind: fc.constant('drag' as const), file, group, loss }),
  { weight: 2, arbitrary: undoMove },
  { weight: 2, arbitrary: elsewhere },
  { weight: 2, arbitrary: fc.record({ kind: fc.constant('retry' as const) }) },
  fc.record({ kind: fc.constant('upload' as const), group }),
  read,
  { weight: 2, arbitrary: reload },
  fc.record({ kind: fc.constant('discard' as const) }),
)
type Step =
  | (typeof step extends fc.Arbitrary<infer T> ? T : never)
  | (typeof deleteOne extends fc.Arbitrary<infer T> ? T : never)

const alone = (next: fc.Arbitrary<Step>) =>
  fc.record({ step: next, during: fc.constant(undefined) })

const some = fc.record({
  kind: fc.constant('select' as const),
  files: fc.subarray([0, 1, 2, 3], { minLength: 1 }),
})
const moveSaved = fc.record({
  kind: fc.constant('move-selected' as const),
  group,
  loss: fc.constant('none' as const),
})
// Overlaps that random steps seldom reach: a selection changed, and Undo pressed, while a reload
// runs on the old one; and a drag while a selection is held from before an upload.
const reloadOverlap = fc.tuple(
  alone(some),
  alone(moveSaved),
  alone(some),
  fc.record({
    step: reload,
    during: fc.record({
      at: fc.constantFrom<Gate>('read', 'read-answer'),
      steps: fc.tuple(
        elsewhere,
        fc.oneof(select, fc.constant({ kind: 'select' as const, files: [] as number[] })),
        undoMove,
      ),
    }),
  }),
  alone(moveSaved),
)
const dragOverlap = fc.tuple(
  alone(some),
  alone(fc.record({ kind: fc.constant('upload' as const), group: fc.constant(0) })),
  alone(fc.record({ kind: fc.constant('drag' as const), file, group, loss })),
)
// Each sequence starts with a selection and ends by acting on what is left of it.
const events = fc
  .tuple(
    select,
    fc.array(
      fc.oneof(
        { weight: 6, arbitrary: fc.record({ step, during }).map((one) => [one]) },
        { weight: 1, arbitrary: reloadOverlap },
        { weight: 1, arbitrary: dragOverlap },
      ),
      { minLength: 3, maxLength: 8 },
    ),
  )
  .map(([first, rest]) => [
    { step: first, during: undefined },
    ...rest.flat(),
    { step: { kind: 'retry' as const }, during: undefined },
    {
      step: { kind: 'move-selected' as const, group: 1, loss: 'none' as const },
      during: undefined,
    },
  ])

function wrapper({ children }: { children: ReactNode }) {
  return <ServerStateProvider scope={fixtureScope}>{children}</ServerStateProvider>
}

test('a selection or Undo acts only on the batch as the operator last saw it', async () => {
  await check('frontend/evidence-selection', 'default', [events], async (steps) => {
    const server = mediaServer()
    const { result, unmount } = renderHook(
      () => useEvidenceWorkspace(batchId, server.client, false, () => undefined),
      { wrapper },
    )
    // The first mount in a cold run can take longer than the default second.
    await waitFor(() => expect(result.current.snapshot?.revision).toBe(`${STARTED_AT}`), {
      timeout: 10_000,
    })

    const now = () => result.current

    // An upload is being placed. The page takes no other command until it is (`blocked` in
    // `MediaWorkspace.tsx`), though files can be selected.
    let uploading = false

    // The operator's account: what they picked and still see, the revision they saw it on, and
    // which choice it is.
    let picked: string[] = []
    let seen = STARTED_AT
    let choice = 0
    let shownAt = STARTED_AT
    let undo: { ids: string[]; from: string | null; revision: string; made: bigint } | null = null
    type Move = { choice: number; from: (string | null)[]; revision: string; toast: boolean }
    const moves = new Map<string, Move>()
    let sending: Move | null = null

    server.onConfirmed((key, change, made) => {
      if (change.kind === 'remove') {
        undo = null
        picked = picked.filter((id) => !change.evidence_ids.includes(id))
      } else if (change.kind === 'move_many') {
        const move = moves.get(key) ?? sending!
        picked = move.choice === choice ? [] : picked
        // Only the operator's own moves raise a toast (`moveEvidence` in `MediaWorkspace.tsx`).
        if (move.toast) {
          const { evidence_ids: ids } = change
          const [from] = move.from
          undo =
            new Set(move.from).size === 1
              ? { ids, from: from!, revision: revisionAfter(move.revision), made }
              : null
        }
      }
    })

    const lastKey = () => vi.mocked(server.client.edit).mock.lastCall![2]

    const groupOf = (id: string) =>
      now().snapshot!.evidence.find((item) => item.id === id)?.group_id

    /** Runs a command and checks that it reached the server when it can be sent. */
    function dispatched<T>(run: () => T, sendable = !now().unavailable) {
      const { calls } = vi.mocked(server.client.edit).mock
      const before = calls.length
      const expected = sendable ? before + 1 : before
      const outcome = run()
      expect(calls, 'a command that can be sent is sent').toHaveLength(expected)
      return outcome
    }

    async function move(
      ids: string[],
      to: string | null,
      revision: string,
      by: 'operator' | 'undo' | 'upload',
    ) {
      const calls = vi.mocked(server.client.edit).mock.calls.length
      sending = {
        choice,
        from: ids.map((id) => groupOf(id) ?? null),
        revision,
        toast: by === 'operator',
      }
      const mine = sending
      const changes = !ids.every((id) => groupOf(id) === to)
      // An upload has just read the batch itself.
      const readable = by === 'upload' || !now().unavailable
      const outcome = dispatched(
        () =>
          now().move(ids, to, revision, {
            readConfirmed: by === 'upload',
            refusals: by === 'undo' ? { revision_conflict: UNDO_REFUSED } : undefined,
          }),
        changes && readable,
      )
      if (vi.mocked(server.client.edit).mock.calls.length > calls) {
        moves.set(lastKey(), mine)
      }
      await outcome
    }

    /** The page reads again; a reload that fails meanwhile takes this read with it. */
    function refreshed() {
      return now()
        .refresh()
        .catch(() => null)
    }

    /** A file the page no longer has can't be selected, even if it comes back later. */
    function stillShown(ids: string[]) {
      const here = now()
        .current()!
        .evidence.map((item) => item.id)
      return ids.filter((id) => here.includes(id))
    }

    async function run(next: Step) {
      picked = stillShown(picked)
      const shown = now().snapshot!
      const pending = now().command.hasPendingIntent()
      if (next.kind === 'elsewhere') {
        server.elsewhere(next.change, next.file, next.group)
      } else if (next.kind === 'read') {
        await refreshed()
      } else if (next.kind === 'retry') {
        const { calls } = vi.mocked(server.client.edit).mock
        const before = calls.length
        const answered = now().retry()
        expect(calls).toHaveLength(pending ? before + 1 : before)

        if (pending) {
          expect(calls.at(-1), 'a retry sends its own request again').toEqual(calls.at(-2))
        }

        await answered
      } else if (next.kind === 'discard') {
        if (pending) {
          server.disown(lastKey())
        }
        server.dismissFailure()
        now().discard()
      } else if (pending || (uploading && COMMANDS.has(next.kind))) {
        return
      } else if (next.kind === 'reload' && picked.length) {
        const reloading = choice
        server.dismissFailure()
        if (next.fails) {
          server.failNextRead()
        }
        await now().reconcile()
        if (choice === reloading && !server.lastReadFailed()) {
          seen = BigInt(now().current()!.revision)
        }
      } else if (next.kind === 'select') {
        const ids = next.files
          .map((index) => FILES[index]!)
          .filter((id) => shown.evidence.some((item) => item.id === id))
        seen = picked.length ? seen : BigInt(shown.revision)
        choice += 1
        picked = ids
        now().select(ids)
      } else if (next.kind === 'delete-one') {
        const id = FILES[next.file]!
        if (shown.evidence.some((item) => item.id === id)) {
          server.expect(BigInt(shown.revision), next.loss)
          await dispatched(() =>
            now().send({ kind: 'remove', evidence_ids: [id], confirmed_impact: NO_IMPACT }),
          )
        }
      } else if (next.kind === 'delete-selected' && picked.length) {
        server.expect(seen, next.loss)
        const revision = now().selectedRevision()!
        const change = {
          kind: 'remove' as const,
          evidence_ids: now().selected,
          confirmed_impact: NO_IMPACT,
        }
        await dispatched(() => now().send(change, revision))
      } else if (next.kind === 'move-selected' && picked.length) {
        server.expect(seen, next.loss)
        const revision = now().revisionFor(now().selected)!
        await move(now().selected, [null, ...GROUPS][next.group]!, revision, 'operator')
      } else if (next.kind === 'drag') {
        // Dragging a selected file moves the selection; any other file is selected in its place.
        const id = FILES[next.file]!
        const to = [null, ...GROUPS][next.group]!
        if (!shown.evidence.some((item) => item.id === id)) {
          return
        }
        const ids = picked.includes(id) ? now().selected : [id]
        if (!picked.includes(id) && groupOf(id) !== to) {
          picked = ids
          seen = BigInt(shown.revision)
          choice += 1
        }
        server.expect(seen, next.loss)
        await move(ids, to, now().revisionFor(ids)!, 'operator')
      } else if (next.kind === 'undo' && undo && !picked.length) {
        const { ids, from, revision, made } = undo
        undo = null
        if (!ids.every((id) => groupOf(id) === from)) {
          picked = stillShown(ids)
          seen = made
          choice += 1
        }
        server.expect(made, next.loss, true)
        await move(ids, from, revision, 'undo')
      } else if (next.kind === 'upload') {
        const id = server.upload()
        uploading = true
        const current = await refreshed()
        uploading = false

        // The upload queue reads again later and moves nothing until then.
        if (!current) {
          return
        }

        now().accept(current)
        // The upload queue joins a new file to its group, unless a selection is held or someone has
        // already placed or deleted the file (`uploads` in `MediaWorkspace.tsx`).
        const to = [null, ...GROUPS][next.group]!
        const waiting = current.evidence.some((item) => item.id === id && item.group_id === null)
        if (id && waiting && to && !now().drafts.isDirty('selection')) {
          picked = [id]
          seen = BigInt(current.revision)
          choice += 1
          server.expect(seen, 'none')
          await move([id], to, current.revision, 'upload')
        }
      }
    }

    function checkState() {
      picked = stillShown(picked)
      expect(server.problems).toEqual([])
      const failure = server.failed()

      // No command's failure goes unsaid, and a refused Undo keeps its own words.
      if (failure?.undo && failure.conflict) {
        expect(now().error, 'a refused Undo is not reported').toBe(UNDO_REFUSED)
      } else if (failure) {
        expect(now().command.message, 'a failed command is not reported').not.toBe('')
      }
      expect(BigInt(now().current()!.revision)).toBeGreaterThanOrEqual(shownAt)
      shownAt = BigInt(now().current()!.revision)
      expect([...now().selected].sort()).toEqual([...picked].sort())
      expect(now().drafts.isDirty('selection')).toBe(picked.length > 0)
      expect(now().selectedRevision() !== null).toBe(picked.length > 0)
    }

    try {
      for (const { step: next, during: other } of steps) {
        if (other) {
          server.pauseAt(other.at)
        }
        let done: Promise<void> = Promise.resolve()
        await act(async () => {
          done = run(next)
          // Long enough for every step before the gate, or the whole of an ungated one.
          await new Promise((resolve) => setTimeout(resolve, 0))
        })
        const inner: Promise<void>[] = []
        for (const step of other?.steps ?? []) {
          checkState()
          await act(async () => {
            inner.push(run(step))
            await Promise.resolve()
          })
        }
        await act(async () => {
          server.resume()
          await Promise.all([done, ...inner])
        })
        checkState()
      }
    } finally {
      unmount()
    }
  })
})
