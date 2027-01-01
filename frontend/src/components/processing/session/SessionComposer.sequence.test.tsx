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
  { weight: 2, arbitrary: fc.constant({ kind: 'put-back' as const }) },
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
      /** The session the operator last gave the draft, or null before one was named. */
      let addressed: string | null = null
      /** Sent text whose outcome the page hasn't told. */
      let waiting: string | null = null
      /** Refused messages kept apart from a draft for another session. */
      let returned: string[] = []
      /** The session the history on screen shows. */
      let visible: string | null = null
      /** The session not on screen that the operator last agreed to send to. */
      let agreed: string | null = null
      /** The draft as the operator left it. */
      let draft = ''

      /** Text as the page shows it, where a line break is a space. */
      const oneLine = (text: string) => text.replace(/\s+/g, ' ')

      const words = () => oneLine(document.body.textContent ?? '')

      const shown = () => (pinned ? `attempt-${seen.attempt}` : null)

      /** Anything new given to a session not on screen; thrown there, the page would catch it. */
      const misdirected: Wire[] = []

      const chat = (async (_batch, _job, body, key, query) => {
        const wire = {
          attempt: body.attempt_id!,
          text: body.text,
          key,
          receiptOnly: query?.receipt_only === 'true',
        }
        const onScreen = wire.attempt === (visible ?? shown()) || wire.attempt === agreed
        if (!wire.receiptOnly && (wire.attempt !== shown() || !onScreen)) {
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
            if (draft === '') {
              addressed = visible ?? shown()
            }
            draft = draft ? `${draft} more` : `Message ${(written += 1)}.`
            fireEvent.change(box(), { target: { value: draft } })
          } else if (kind === 'send' && !out) {
            const text = draft
            await act(async () => void press('Send'))
            const sent = out as { wire: Wire } | null
            if (sent) {
              expect(sent.wire).toMatchObject({ text, attempt: addressed, receiptOnly: false })
              waiting = text
              draft = ''
              agreed = null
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
                if (draft && addressed !== wire.attempt) {
                  returned.push(wire.text)
                } else {
                  // Ahead of what was typed since, for the session it was sent to.
                  draft = draft ? `${wire.text}\n\n${draft}` : wire.text
                  addressed = wire.attempt
                  expect(document.body).toHaveTextContent('is back in the message box')
                }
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
          } else if (
            kind === 'readdress' &&
            press(
              visible && visible !== shown()
                ? 'Use it for the newer session'
                : 'Use it for this session',
            )
          ) {
            addressed = shown()
            agreed = shown()
          } else if (kind === 'history') {
            visible = `attempt-${server.state.attempt}`
          } else if (kind === 'put-back' && press('Put it in the message box')) {
            const put = returned.find(
              (text) => box().value === (draft ? `${text}\n\n${draft}` : text),
            )
            expect(put).toBeDefined()
            returned = returned.filter((text) => text !== put)
            draft = box().value
            addressed = visible ?? shown()
          } else if (kind === 'leave') {
            view.unmount()
            agreed = null
            view = render(page())
          } else if (kind === 'cached-view') {
            view.unmount()
            visible = 'attempt-1'
            agreed = null
            view = render(page())
          } else if (kind === 'discard' && !out && press('Discard')) {
            // The unconfirmed message is listed first.
            if (waiting) {
              waiting = null
            } else {
              returned = returned.filter((text) => words().includes(`“${oneLine(text)}”`))
            }
          }
          view.rerender(page())
          expect(misdirected).toEqual([])
          returned.forEach((text) => expect(words()).toContain(`“${oneLine(text)}”`))
          expect(box().value).toBe(draft)
          if (draft && pinned && !seen.ended && !seen.archived) {
            // The page asks exactly while the draft's destination isn't the one on screen.
            const note = screen.queryByText(/written for another session|(isn’t|is) for it/)
            const unseen = visible !== null && visible !== shown() && agreed !== shown()
            expect(note !== null, `addressed to ${addressed}, shown ${shown()}`).toBe(
              addressed !== shown() || unseen,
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
