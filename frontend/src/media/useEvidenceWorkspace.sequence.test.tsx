import { act, renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { expect, test, vi } from 'vitest'
import type { MediaEditDto, MediaSnapshotDto } from '@invimport/contracts'
import { IntakeRequestError } from '@invimport/contracts/client'
import { check, fc } from '@invimport/test-kit/sequence'
import { ServerStateProvider } from '#/components/query/ServerStateProvider'
import { fixtureScope } from '#/test/render'
import type { MediaClient } from './types'
import { useEvidenceWorkspace } from './useEvidenceWorkspace'

const batchId = '10000000-0000-4000-8000-000000000001'
const GROUP = '80000000-0000-4000-8000-000000000008'
const FILES = [1, 2, 3, 4].map((n) => `60000000-0000-4000-8000-00000000000${n}`)

type Change = MediaEditDto['change']
type Loss = 'none' | 'answer' | 'request'

/** The media routes, as `intake-server/src/media` runs them. */
function mediaServer() {
  let revision = 4n
  const groups = new Map<string, string | null>(FILES.map((id) => [id, null]))
  const removed = new Set<string>()
  const applied = new Map<string, string>()
  const sent = new Map<string, string>()
  const foreign: bigint[] = []
  let loss: Loss = 'none'
  let beforeRead: (() => void) | null = null

  const snapshot = (): MediaSnapshotDto => ({
    batch_id: batchId,
    revision: revision.toString(),
    groups: [{ id: GROUP, label: 'Packet A' }],
    evidence: FILES.filter((id) => !removed.has(id)).map((id) => ({
      id,
      label: `Photo ${id.slice(-1)}`,
      group_id: groups.get(id)!,
      linked_subject_ids: [],
      versions: [],
    })),
    attachments: [],
    derivations: [],
  })

  /** Each edit moves the batch on by one revision (`editMedia` in `edit.service.ts`). */
  function apply(change: Change) {
    if (change.kind === 'remove') {
      change.evidence_ids.forEach((id) => removed.add(id))
    } else if (change.kind === 'restore') {
      change.evidence_ids.forEach((id) => removed.delete(id))
    } else if (change.kind === 'move_many') {
      change.evidence_ids.forEach((id) => groups.set(id, change.group_id))
    }
    revision += 1n
  }

  /** An edit by someone else, when the server would take it. */
  function elsewhere(kind: 'remove' | 'restore' | 'move_many', file: number) {
    const id = FILES[file]!
    if (removed.has(id) !== (kind === 'restore')) {
      return
    }
    apply(
      kind === 'move_many'
        ? { kind, evidence_ids: [id], group_id: groups.get(id) ? null : GROUP }
        : { kind, evidence_ids: [id] },
    )
    foreign.push(revision)
  }

  const client: MediaClient = {
    snapshot: vi.fn(async () => {
      const event = beforeRead
      beforeRead = null
      event?.()
      return snapshot()
    }),
    removalImpact: vi.fn(),
    upload: vi.fn(),
    edit: vi.fn(async (_batch: string, input: MediaEditDto, key: string) => {
      const body = JSON.stringify(input)
      expect(sent.get(key) ?? body, 'a retry sends its own request again').toBe(body)
      sent.set(key, body)
      const lost = loss
      loss = 'none'
      if (lost === 'request') {
        throw new TypeError('network')
      }
      // A replay does no work and reads the batch as it is by then (`db/answered-by-read.ts`).
      if (!applied.has(key)) {
        // `lockMediaBatch` refuses any revision but the current one.
        if (input.expected_revision !== revision.toString()) {
          throw new IntakeRequestError(412, 'revision_conflict')
        }
        apply(input.change)
        applied.set(key, body)
      }
      if (lost === 'answer') {
        throw new TypeError('network')
      }
      return snapshot()
    }),
  }

  return {
    client,
    elsewhere,
    lose: (next: Loss) => (loss = next),
    beforeNextRead: (event: () => void) => (beforeRead = event),
    /** Whether someone else changed the batch after this revision, up to now. */
    changedSince: (since: bigint) => foreign.some((made) => made > since),
    edits: () => applied.size,
  }
}

const file = fc.nat({ max: FILES.length - 1 })
const loss = fc.constantFrom<Loss>('none', 'answer', 'answer', 'request')
const foreignKind = fc.constantFrom('remove' as const, 'restore' as const, 'move_many' as const)
const select = fc.record({
  kind: fc.constant('select' as const),
  files: fc.subarray([0, 1, 2, 3]),
})
const elsewhere = { change: foreignKind, file }
const event = fc.oneof(
  { weight: 1, arbitrary: select },
  { weight: 3, arbitrary: fc.record({ kind: fc.constant('delete-one' as const), file, loss }) },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant('delete-selected' as const), loss }) },
  {
    weight: 1,
    arbitrary: fc.record({
      kind: fc.constant('move-selected' as const),
      grouped: fc.boolean(),
      loss,
    }),
  },
  { weight: 3, arbitrary: fc.record({ kind: fc.constant('elsewhere' as const), ...elsewhere }) },
  {
    weight: 1,
    arbitrary: fc.record({ kind: fc.constant('elsewhere-before-read' as const), ...elsewhere }),
  },
  { weight: 3, arbitrary: fc.record({ kind: fc.constant('retry' as const) }) },
  {
    weight: 3,
    arbitrary: fc.record({ kind: fc.constantFrom('read', 'upload-read', 'discard', 'reload') }),
  },
)
// Each sequence starts with a selection and ends by acting on what is left of it.
const events = fc
  .tuple(select, fc.array(event, { minLength: 3, maxLength: 10 }))
  .map(([first, rest]) => [
    first,
    ...rest,
    { kind: 'retry' as const },
    { kind: 'read' as const },
    { kind: 'move-selected' as const, grouped: true, loss: 'none' as const },
  ])

function wrapper({ children }: { children: ReactNode }) {
  return <ServerStateProvider scope={fixtureScope}>{children}</ServerStateProvider>
}

test('a selection holds only files in the batch and never acts over someone else’s change', async () => {
  await check('frontend/evidence-selection', 'default', [events], async (steps) => {
    const server = mediaServer()
    const { result, unmount } = renderHook(
      () => useEvidenceWorkspace(batchId, server.client, false, () => undefined),
      { wrapper },
    )
    await waitFor(() => expect(result.current.snapshot?.revision).toBe('4'))

    const now = () => result.current

    // What the operator picked and still sees, and the revision they last looked at it on.
    let picked: string[] = []
    let seen = 4n

    /** Runs a command on the selection, which must not land on a batch someone else changed. */
    async function onSelection(run: () => Promise<unknown>) {
      const changed = server.changedSince(seen)
      const before = server.edits()
      await run()
      expect(changed && server.edits() > before, 'acted over another change').toBe(false)
    }

    try {
      for (const step of steps) {
        const pending = now().command.hasPendingIntent()
        await act(async () => {
          const shown = now().snapshot!
          if (step.kind === 'elsewhere') {
            server.elsewhere(step.change, step.file)
          } else if (step.kind === 'elsewhere-before-read') {
            server.beforeNextRead(() => server.elsewhere(step.change, step.file))
          } else if (step.kind === 'read') {
            await now().refresh()
          } else if (step.kind === 'upload-read') {
            // A finished upload shows its own read even while files are selected.
            now().accept(await now().refresh())
          } else if (step.kind === 'discard') {
            now().discard()
          } else if (step.kind === 'retry' && pending) {
            const { change } = vi.mocked(server.client.edit).mock.lastCall![1]
            if (await now().retry()) {
              picked =
                change.kind === 'remove'
                  ? picked.filter((id) => !change.evidence_ids.includes(id))
                  : []
            }
          } else if (step.kind === 'reload' && !pending) {
            await now().reconcile()
            seen = BigInt(now().current()!.revision)
          } else if (step.kind === 'select' && !pending) {
            const ids = step.files
              .map((index) => FILES[index]!)
              .filter((id) => shown.evidence.some((item) => item.id === id))
            if (!picked.length) {
              seen = BigInt(shown.revision)
            }
            now().select(ids)
            picked = ids
          } else if (step.kind === 'delete-one' && !pending) {
            const id = FILES[step.file]!
            if (shown.evidence.some((item) => item.id === id)) {
              server.lose(step.loss)
              if ((await now().send({ kind: 'remove', evidence_ids: [id] })) === 'saved') {
                picked = picked.filter((held) => held !== id)
              }
            }
          } else if (step.kind === 'delete-selected' && !pending && picked.length) {
            server.lose(step.loss)
            await onSelection(async () => {
              const outcome = await now().send(
                { kind: 'remove', evidence_ids: now().selected },
                now().selectedRevision() ?? undefined,
              )
              picked = outcome === 'saved' ? [] : picked
            })
          } else if (step.kind === 'move-selected' && !pending && picked.length) {
            server.lose(step.loss)
            await onSelection(async () => {
              const moved = await now().move(now().selected, step.grouped ? GROUP : null)
              picked = moved === 'saved' ? [] : picked
            })
          }
          server.lose('none')
        })
        const here = now().snapshot!.evidence.map((item) => item.id)
        picked = picked.filter((id) => here.includes(id))
        expect([...now().selected].sort()).toEqual([...picked].sort())
        expect(now().drafts.isDirty('selection')).toBe(picked.length > 0)
        expect(now().selectedRevision() !== null).toBe(picked.length > 0)
      }
    } finally {
      unmount()
    }
  })
})
