import { act, renderHook } from '@testing-library/react'
import { useForm } from 'react-hook-form'
import { expect, test } from 'vitest'
import { check, fc } from '@invimport/test-kit/sequence'
import type {
  CaptureSnapshotDto,
  OperatorImpactDto,
  OperatorOutcomeDto,
} from '@invimport/contracts'
import { IntakeRequestError } from '@invimport/contracts/client'
import { canonicalRecord } from '@invimport/contracts/json'
import { nextCapture } from '@invimport/contracts/testing'
import { same } from '#/capture/replan'
import { a, b, batch, impact } from '#/test/operator-review'
import { usePreviewedCommand, type Sent } from './usePreviewedCommand'

const step = fc.constantFrom(
  'edit' as const,
  'preview' as const,
  'preview' as const,
  'apply' as const,
  'apply' as const,
  'give up' as const,
  'theirs' as const,
  'elsewhere' as const,
  'reviewed' as const,
)

/**
 * What happens to one of the page's calls: someone saves or marks a lot reviewed first, its reply is lost either way, or the
 * operator discards the draft meanwhile.
 */
const call = fc.oneof(
  { weight: 6, arbitrary: fc.constant('answered' as const) },
  {
    weight: 3,
    arbitrary: fc.constantFrom(
      'theirs first' as const,
      'elsewhere first' as const,
      'reviewed first' as const,
    ),
  },
  { weight: 1, arbitrary: fc.constantFrom('lost' as const, 'not sent' as const) },
  { weight: 1, arbitrary: fc.constantFrom('discarded' as const, 'discarded and lost' as const) },
)

/**
 * The server's commands. An apply's key answers as it first did, before the revision is checked, and
 * refuses another payload. A preview saves nothing, and an apply is refused when it would do anything
 * else than its preview said (`measuredCommand` in
 * `intake-server/src/operator-review/operator-review.service.ts`, `idempotent` in
 * `intake-server/src/db/authority.ts`).
 */
function server(calls: readonly string[], discard: () => void) {
  let current: CaptureSnapshotDto = batch
  let count = 0
  const left = [...calls]
  const applied: { input: string; revision: string; key: string; impact: OperatorImpactDto }[] = []
  let reviewed = false
  const replies = new Map<string, { request: string; outcome: OperatorOutcomeDto }>()

  const change = (id: string) => {
    count += 1
    reviewed &&= id !== a
    current = nextCapture(current, { events: 1, batch: 1, lots: { [id]: 1 } }, (read) => ({
      ...read,
      lots: read.lots.map((lot) =>
        lot.id === id ? { ...lot, quantity: { mode: 'set', value: String(count) } } : lot,
      ),
    }))
  }

  const others = {
    theirs: () => change(a),
    elsewhere: () => change(b),
    // Adds an event and leaves the revision (`intake-server/src/review/mark-reviewed.service.ts`).
    reviewed: () => {
      current = nextCapture(current, { events: 1 })
      reviewed = true
    },
  }

  /** Each form holds its draft while a change is being applied, so only other calls can be left. */
  async function answer<R>(work: () => R, held = false) {
    const fate = left.shift() ?? 'answered'
    if (fate === 'theirs first') {
      others.theirs()
    } else if (fate === 'elsewhere first') {
      others.elsewhere()
    } else if (fate === 'reviewed first') {
      others.reviewed()
    } else if (fate === 'not sent') {
      throw new TypeError('connection reset')
    }
    const reply = work()
    if (fate.startsWith('discarded') && !held) {
      discard()
    }
    if (fate.endsWith('lost')) {
      throw new TypeError('connection reset')
    }
    return reply
  }

  return {
    applied,
    others,
    current: () => current,
    settles: () => left.splice(0),
    read: () => answer(() => current),
    send: (input: string, sent: Sent, key: string) =>
      answer((): OperatorOutcomeDto => {
        const request = canonicalRecord({ input, sent })
        const known = sent.preview ? undefined : replies.get(key)
        if (known) {
          if (known.request !== request) {
            throw new IntakeRequestError(409, 'payload_conflict')
          }
          return known.outcome
        }
        if (sent.expected_revision !== current.revision) {
          throw new IntakeRequestError(412, 'revision_conflict')
        }
        const does = {
          ...impact,
          affected_lot_ids: [a],
          invalidated_review_subject_ids: reviewed ? [a] : [],
        }
        if (sent.preview) {
          return { status: 'previewed', revision: current.revision, impact: does }
        }
        if (!same(does, sent.previewed)) {
          throw new IntakeRequestError(409, 'impact_changed')
        }
        applied.push({ input, revision: sent.expected_revision, key, impact: does })
        change(a)
        const outcome = { status: 'applied' as const, revision: current.revision, impact: does }
        replies.set(key, { request, outcome })
        return outcome
      }, !sent.preview),
  }
}

test('a change is only ever applied once, as it was previewed, whatever lands around it', async () => {
  await check(
    'frontend/previewed-changes',
    'overlapping',
    [fc.array(step, { minLength: 4, maxLength: 20 }), fc.array(call, { maxLength: 40 })],
    async (steps, calls) => {
      const live = server(calls, () => discard())
      const opened = live.current()
      const { result, unmount } = renderHook(() => {
        const form = useForm({ defaultValues: { text: '0' } })
        const previewed = usePreviewedCommand({
          batch: opened,
          opened,
          read: live.read,
          send: live.send,
          names: () => [a],
          watch: form.watch,
        })
        return { form, previewed }
      })

      const page = () => result.current.previewed

      const pending = () => page().command.pending

      let typed = 0
      let discards = 0

      function discard() {
        discards += 1
        typed += 1
        result.current.form.setValue('text', String(typed))
        page().clear()
      }

      const press = async (run: () => Promise<unknown>) => {
        let answered: unknown
        await act(async () => void (answered = await run()))
        return answered
      }

      const expectNothingLeft = () => expect([page().preview, page().problem]).toEqual([null, ''])

      async function preview() {
        const before = discards
        await press(() => page().show(String(typed)))
        if (discards === before) {
          expect(page().preview || page().problem).toBeTruthy()
        } else {
          expectNothingLeft()
        }
      }

      /** Applies or retries what is shown; anything but success says why. */
      async function apply() {
        const shown = page().preview!
        const before = live.applied.length
        const discarded = discards
        const done = await press(pending() ? page().retry : page().apply)
        for (const { input, revision, impact: does } of live.applied.slice(before)) {
          expect({ input, revision, does }).toEqual({
            input: shown.input,
            does: shown.impact,
            revision: shown.batch.revision,
          })
        }
        if (done) {
          // As both forms do.
          act(() => page().clear())
        } else if (discards > discarded) {
          expectNothingLeft()
        } else {
          expect(page().command.message || page().problem || page().note).toBeTruthy()
        }
        return done
      }

      for (const each of steps) {
        if (each === 'theirs' || each === 'elsewhere' || each === 'reviewed') {
          live.others[each]()
        } else if (each === 'give up') {
          // Both forms offer it only then.
          if (pending()) {
            act(() => page().giveUp())
            expect(page().preview).toBeNull()
          }
        } else if (each === 'apply') {
          if (page().preview) {
            await apply()
          }
        } else if (!pending()) {
          if (each === 'edit') {
            typed += 1
            act(() => result.current.form.setValue('text', String(typed)))
            expect(page().preview).toBeNull()
          } else {
            await preview()
          }
        }

        if (pending()) {
          expect(page().note).not.toMatch(/nothing was applied/)
        }
        const shown = page().preview
        if (shown) {
          expect(shown.input).toBe(String(typed))
          const moved =
            shown.batch.lots.find(({ id }) => id === a)!.revision !==
            opened.lots.find(({ id }) => id === a)!.revision
          expect(page().note.includes('Changed since you began: Packet A.')).toBe(moved)
        }
        const keys = live.applied.map(({ key }) => key)
        expect(new Set(keys).size).toBe(keys.length)
      }

      // Once nothing else changes, what is typed can always be applied.
      live.settles()
      act(() => page().command.discard())
      await preview()
      expect(page().preview!.batch.revision).toBe(live.current().revision)
      expect(await apply()).toBeTruthy()
      unmount()
    },
  )
})
