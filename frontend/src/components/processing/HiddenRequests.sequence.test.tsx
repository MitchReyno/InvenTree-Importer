import { act, cleanup, fireEvent, screen } from '@testing-library/react'
import { expect, test } from 'vitest'
import { IntakeRequestError } from '@invimport/contracts/client'
import { check, fc } from '@invimport/test-kit/sequence'
import type { AgentRequest, RecordAsk } from '#/processing/agent-requests'
import { clearDrafts, clearPending, pendingMessage } from '#/processing/pending-messages'
import { render } from '#/test/render'
import { AskControl } from '#/components/review/records/AskControl'
import { HiddenRequests } from './HiddenRequests'

const KEY = 'batch:ask:part:1:category'

/**
 * The inbox as `submitLocked` runs it (`intake-server/src/agents/tools/inbox.service.ts`): a
 * committed receipt replays first, a receipt-only miss writes nothing, and a new message needs the
 * current session and the record at the batch's revision.
 */
function inboxServer() {
  const state = { attempt: 1, ended: false, revision: 1 }
  const committed = new Map<string, AgentRequest>()

  function submit(request: AgentRequest, receiptOnly: boolean) {
    const saved = committed.get(request.key)
    if (saved) {
      if (JSON.stringify(saved) !== JSON.stringify(request)) {
        throw new IntakeRequestError(409, 'idempotency_conflict')
      }
      return
    }
    if (receiptOnly) {
      throw new IntakeRequestError(409, 'message_not_committed')
    }
    if (state.ended || request.attemptId !== `attempt-${state.attempt}`) {
      throw new IntakeRequestError(409, 'session_not_reading')
    }
    if (request.source?.captureRevision !== String(state.revision)) {
      throw new IntakeRequestError(409, 'ask_source_changed')
    }
    committed.set(request.key, request)
  }

  return { state, committed, submit }
}

/** A request the page is waiting on. */
interface Out {
  request: AgentRequest
  receiptOnly: boolean
  settle: (error?: Error) => void
}

const step = fc.oneof(
  { weight: 4, arbitrary: fc.constant({ kind: 'send' as const }) },
  { weight: 4, arbitrary: fc.constant({ kind: 'retry' as const }) },
  {
    weight: 6,
    arbitrary: fc.record({
      kind: fc.constant('answer' as const),
      // Lost before the server saw it, or after it was handled.
      lost: fc.constantFrom('no', 'request', 'answer'),
    }),
  },
  { weight: 3, arbitrary: fc.constant({ kind: 'toggle' as const }) },
  { weight: 2, arbitrary: fc.constant({ kind: 'end' as const }) },
  { weight: 2, arbitrary: fc.constant({ kind: 'replace' as const }) },
  { weight: 2, arbitrary: fc.constant({ kind: 'edit-record' as const }) },
  { weight: 2, arbitrary: fc.constant({ kind: 'discard-drafts' as const }) },
  { weight: 1, arbitrary: fc.constant({ kind: 'discard-message' as const }) },
)

test('a sent message stays in sight until its outcome has been told, and is never queued twice', async () => {
  await check(
    'frontend/agent-messages',
    'ask',
    [fc.array(step, { minLength: 4, maxLength: 30 })],
    async (steps) => {
      const server = inboxServer()
      const sent = new Map<string, string>()
      const wire: { out: Out | null } = { out: null }
      let shown = true
      let written = 0
      // The message whose outcome the operator hasn't been told.
      let waiting: string | null = null

      const ask = (): RecordAsk => ({
        ...(server.state.ended
          ? {}
          : { recipient: { jobId: 'job', attemptId: `attempt-${server.state.attempt}` } }),
        source: { recordKey: 'part:1', captureRevision: String(server.state.revision) },
        readyNow: () => true,
        send: (request, receiptOnly) => {
          const body = JSON.stringify(request)
          expect(sent.get(request.key) ?? body).toBe(body)
          sent.set(request.key, body)
          return new Promise<void>((resolve, reject) => {
            wire.out = {
              request,
              receiptOnly,
              settle: (error) => (error ? reject(error) : resolve()),
            }
          })
        },
      })

      const page = () => (
        <>
          <HiddenRequests prefix="batch:ask:" send={ask().send} />
          {shown && <AskControl step="Research" value="x" prefill="" storeKey={KEY} ask={ask()} />}
        </>
      )

      const view = render(page())

      const press = (name: string) => {
        const button = screen.queryByRole('button', { name })
        if (button) {
          fireEvent.click(button)
        }
        return button !== null
      }

      /** Everything the page says, with what its box holds. */
      const words = () => {
        const box = screen.queryByLabelText<HTMLTextAreaElement>('Message to Research')
        return `${document.body.textContent} ${box?.value ?? ''}`
      }

      try {
        for (const { kind, ...rest } of steps) {
          if (kind === 'send' && !wire.out && !waiting) {
            press('Ask Research')
            const box = screen.queryByLabelText<HTMLTextAreaElement>('Message to Research')
            if (box && !box.disabled) {
              // A refused message is sent again as it stands; otherwise a new one is written.
              const text = box.value || `Message ${(written += 1)}.`
              fireEvent.change(box, { target: { value: text } })
              await act(async () => void press('Send to Research'))
              waiting = wire.out ? text : null
            }
          } else if (kind === 'retry' && !wire.out) {
            await act(async () => void press('Retry this message'))
          } else if (kind === 'answer' && wire.out) {
            const { request, receiptOnly, settle } = wire.out
            const lost = 'lost' in rest ? rest.lost : 'no'
            wire.out = null
            let refusal: Error | undefined
            if (lost !== 'request') {
              try {
                server.submit(request, receiptOnly)
              } catch (error) {
                refusal = error as Error
              }
            }
            await act(async () => settle(lost === 'no' ? refusal : new TypeError('reset')))
            if (lost === 'no') {
              // The answer is told, and truly.
              expect(words()).toMatch(refusal ? /wasn’t sent|no record of it/ : /queued|Asked/)
              if (refusal) {
                expect(words()).toContain(request.text)
                expect(server.committed.has(request.key)).toBe(false)
              }
              waiting = null
            }
          } else if (kind === 'toggle') {
            shown = !shown
          } else if (kind === 'end') {
            server.state.ended = true
          } else if (kind === 'replace') {
            server.state.ended = false
            server.state.attempt += 1
          } else if (kind === 'edit-record') {
            server.state.revision += 1
          } else if (kind === 'discard-drafts') {
            act(() => clearDrafts('batch:ask:'))
          } else if (kind === 'discard-message' && !wire.out && waiting && press('Discard')) {
            waiting = null
          }
          view.rerender(page())
          if (waiting) {
            expect(words()).toContain(waiting)
            expect(pendingMessage(KEY).request?.text).toBe(waiting)
          }
          const texts = [...server.committed.values()].map(({ text }) => text)
          expect(new Set(texts).size).toBe(texts.length)
        }
      } finally {
        cleanup()
        act(() => clearPending(''))
      }
    },
  )
})
