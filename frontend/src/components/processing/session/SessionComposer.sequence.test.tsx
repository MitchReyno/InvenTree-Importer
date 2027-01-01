import { act, cleanup, fireEvent, screen } from '@testing-library/react'
import { expect, test } from 'vitest'
import type { ProcessingJobDto, SessionHistoryDto } from '@invimport/contracts'
import { IntakeRequestError } from '@invimport/contracts/client'
import { check, fc } from '@invimport/test-kit/sequence'
import { clearPending } from '#/processing/pending-messages'
import { clearPendingSends, pendingSendKey } from '#/processing/pending-sends'
import type { ProcessingClient } from '#/processing/types'
import { composerGate } from '#/test/composer'
import { render } from '#/test/render'
import { SessionComposer } from './SessionComposer'

const scope = { origin: 'o', actorId: 'a', targetId: 't', targetContextId: 'c' }

/** A request as it goes over the wire. */
interface Wire {
  attempt: string
  text: string
  key: string
  receiptOnly: boolean
}

/**
 * The inbox as `submitLocked` runs it (`intake-server/src/agents/tools/inbox.service.ts`): a
 * committed receipt replays first, a receipt-only miss writes nothing, and a new message needs the
 * lot's current session, not ended (`readsLot`), and a live batch.
 */
function inboxServer() {
  const state = { attempt: 1, ended: false, archived: false }
  const committed = new Map<string, Wire>()

  function submit(request: Wire) {
    if (committed.has(request.key)) {
      return
    }
    if (request.receiptOnly) {
      throw new IntakeRequestError(409, 'message_not_committed')
    }
    if (state.ended || request.attempt !== `attempt-${state.attempt}`) {
      throw new IntakeRequestError(409, 'session_not_reading')
    }
    if (state.archived) {
      throw new IntakeRequestError(409, 'batch_archived')
    }
    committed.set(request.key, request)
  }

  return { state, committed, submit }
}

const step = fc.oneof(
  { weight: 5, arbitrary: fc.constant({ kind: 'type' as const }) },
  { weight: 5, arbitrary: fc.constant({ kind: 'send' as const }) },
  { weight: 7, arbitrary: fc.constant({ kind: 'retry' as const }) },
  {
    weight: 6,
    arbitrary: fc.record({
      kind: fc.constant('answer' as const),
      // Lost before the server saw it, or after it was handled.
      lost: fc.constantFrom('no', 'request', 'answer'),
    }),
  },
  // What the server does, which the page learns only at its next read.
  { weight: 2, arbitrary: fc.constant({ kind: 'end' as const }) },
  { weight: 3, arbitrary: fc.constant({ kind: 'replace' as const }) },
  { weight: 1, arbitrary: fc.constant({ kind: 'archive' as const }) },
  { weight: 5, arbitrary: fc.constant({ kind: 'read' as const }) },
  { weight: 2, arbitrary: fc.constant({ kind: 'unpin' as const }) },
  { weight: 3, arbitrary: fc.constant({ kind: 'readdress' as const }) },
  // The history's own read, which can lag behind Processing's.
  { weight: 2, arbitrary: fc.constant({ kind: 'history' as const }) },
  // Another view of the lot, whose cached history shows the first session.
  { weight: 2, arbitrary: fc.constant({ kind: 'cached-view' as const }) },
  { weight: 1, arbitrary: fc.constant({ kind: 'turn' as const }) },
  { weight: 2, arbitrary: fc.constant({ kind: 'leave' as const }) },
  { weight: 1, arbitrary: fc.constant({ kind: 'discard' as const }) },
)

test('a chat message goes only to the session it was written for, and is never lost or sent twice', async () => {
  await check(
    'frontend/session-chat',
    'chat',
    [fc.array(step, { minLength: 4, maxLength: 40, size: 'max' })],
    async (steps) => {
      const server = inboxServer()
      let out: { wire: Wire; settle: (error?: Error) => void } | null = null
      let seen = { ...server.state }
      let pinned = true
      let written = 0
      /** Sent text whose outcome the page hasn't told. */
      let waiting: string | null = null
      /** The session the history on screen shows. */
      let visible: string | null = null
      /** The unshown session the operator last turned this box to. */
      let turned: string | null = null
      /** Each session's draft as the operator left it, and whose is in the box. */
      const drafts = new Map<string, string>()
      let boxOf = 'attempt-1'

      /** Text as the page shows it, where a line break is a space. */
      const oneLine = (text: string) => text.replace(/\s+/g, ' ')

      const words = () => oneLine(document.body.textContent ?? '')

      const shown = () => (pinned ? `attempt-${seen.attempt}` : null)

      /** The session the box is for: the one on screen, or the one it was turned to. */
      const session = () =>
        turned !== null && turned === shown() ? turned : (visible ?? shown() ?? 'unpinned')

      const draft = () => drafts.get(boxOf) ?? ''

      /** Puts text ahead of a session's draft. */
      const giveTo = (to: string, text: string) =>
        drafts.set(to, drafts.get(to) ? `${text}\n\n${drafts.get(to)}` : text)

      /** Anything new given to a session the box isn't for; thrown there, the page would catch it. */
      const misdirected: Wire[] = []

      const chat = (async (_batch, _job, body, key, query) => {
        const wire = {
          attempt: body.attempt_id!,
          text: body.text,
          key,
          receiptOnly: query?.receipt_only === 'true',
        }
        if (!wire.receiptOnly && (wire.attempt !== shown() || wire.attempt !== session())) {
          misdirected.push(wire)
        }
        return new Promise((resolve, reject) => {
          out = {
            wire,
            settle: (error) => (error ? reject(error) : resolve({ item_id: 'item', seq: '1' })),
          }
        })
      }) as NonNullable<ProcessingClient['chat']>

      const page = () => {
        const attemptId = pinned ? `attempt-${seen.attempt}` : undefined
        const job = {
          id: 'job',
          attempt_id: `attempt-${seen.attempt}`,
          session_state: seen.ended ? 'cancelling' : 'running',
          chat_eligible: !seen.ended && !seen.archived,
        } as ProcessingJobDto
        return (
          <SessionComposer
            {...composerGate()}
            storeKey={pendingSendKey(scope, 'batch', attemptId ?? 'unpinned')}
            batchId="batch"
            jobId="job"
            job={pinned ? job : undefined}
            attemptId={attemptId}
            label="Message"
            chat={chat}
            history={
              visible === null
                ? undefined
                : ({
                    session: { job_id: 'job', current_attempt_id: visible, attempts: [] },
                    entries: [],
                  } as unknown as SessionHistoryDto)
            }
            onScreen={visible ?? undefined}
            refresh={() => {}}
          />
        )
      }

      let view = render(page())

      const box = () => screen.getByLabelText<HTMLTextAreaElement>('Message')

      const press = (name: string) => {
        const button = screen.queryAllByRole<HTMLButtonElement>('button', { name }).at(0)
        const live = button !== undefined && !button.disabled
        if (live) {
          fireEvent.click(button)
        }
        return live
      }

      try {
        for (const { kind, ...rest } of steps) {
          if (kind === 'type') {
            drafts.set(boxOf, draft() ? `${draft()} more` : `Message ${(written += 1)}.`)
            fireEvent.change(box(), { target: { value: draft() } })
          } else if (kind === 'send' && !out) {
            const text = draft()
            await act(async () => void press('Send'))
            const sent = out as { wire: Wire } | null
            if (sent) {
              expect(sent.wire).toMatchObject({ text, attempt: boxOf, receiptOnly: false })
              waiting = text
              drafts.delete(boxOf)
            }
          } else if (kind === 'retry' && !out) {
            await act(async () => void press('Retry this message'))
          } else if (kind === 'answer' && out) {
            const { wire, settle } = out as { wire: Wire; settle: (error?: Error) => void }
            const lost = 'lost' in rest ? rest.lost : 'no'
            out = null
            let refusal: Error | undefined
            if (lost !== 'request') {
              try {
                server.submit(wire)
              } catch (error) {
                refusal = error as Error
              }
            }
            await act(async () => settle(lost === 'no' ? refusal : new TypeError('reset')))
            if (lost === 'no') {
              waiting = null
              if (refusal) {
                expect(server.committed.has(wire.key)).toBe(false)
                giveTo(wire.attempt, wire.text)
              }
            }
          } else if (kind === 'end') {
            server.state.ended = true
          } else if (kind === 'replace') {
            Object.assign(server.state, { attempt: server.state.attempt + 1, ended: false })
          } else if (kind === 'archive') {
            server.state.archived = !server.state.archived
          } else if (kind === 'read') {
            seen = { ...server.state }
            pinned = true
          } else if (kind === 'unpin') {
            pinned = false
          } else if (kind === 'readdress' && press('Use it for this session')) {
            const from =
              boxOf === session()
                ? [...drafts].find(
                    ([of, text]) =>
                      of !== boxOf && box().value === (draft() ? `${text}\n\n${draft()}` : text),
                  )?.[0]
                : boxOf
            expect(from).toBeDefined()
            giveTo(session(), drafts.get(from!)!)
            drafts.delete(from!)
            boxOf = session()
          } else if (kind === 'turn' && press('Write to that session')) {
            turned = shown()
          } else if (kind === 'turn' && press('Use this draft for that session')) {
            turned = shown()
            const text = draft()
            if (boxOf !== turned) {
              drafts.delete(boxOf)
              giveTo(turned!, text)
            }
            boxOf = turned!
          } else if (kind === 'history') {
            visible = `attempt-${server.state.attempt}`
          } else if (kind === 'leave') {
            view.unmount()
            turned = null
            boxOf = session()
            view = render(page())
          } else if (kind === 'cached-view') {
            view.unmount()
            visible = 'attempt-1'
            turned = null
            boxOf = session()
            view = render(page())
          } else if (kind === 'discard' && !out && press('Discard')) {
            waiting = null
          }
          view.rerender(page())
          if (!draft()) {
            boxOf = session()
          }
          expect(misdirected).toEqual([])
          expect(box().value).toBe(draft())
          // Every other draft of the lot is beside the box, whole.
          for (const [of, text] of drafts) {
            expect(of === boxOf || words().includes(`“${oneLine(text)}”`), `${of}: ${text}`).toBe(
              true,
            )
          }
          if (waiting && !out) {
            expect(words()).toContain(`Sending “${oneLine(waiting)}”`)
          }
          const texts = [...server.committed.values()].map(({ text }) => text)
          expect(new Set(texts).size).toBe(texts.length)
        }
      } finally {
        cleanup()
        act(() => {
          clearPending('')
          clearPendingSends()
        })
      }
    },
  )
})
