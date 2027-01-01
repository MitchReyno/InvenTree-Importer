import type { ReactNode } from 'react'
import { act, renderHook } from '@testing-library/react'
import { useForm } from 'react-hook-form'
import { expect, test, vi } from 'vitest'
import type { CaptureSnapshotDto, OperatorOutcomeDto } from '@invimport/contracts'
import { IntakeRequestError } from '@invimport/contracts/client'
import { captureNote, nextCapture } from '@invimport/contracts/testing'
import { WriteGateContext } from '#/context'
import { createWriteGate, type WriteGate } from '#/lifecycle/write-gate'
import { deferred } from '#/test/deferred'
import { applied, observedBatch } from '#/test/followed-batch'
import { a, b, impact } from '#/test/operator-review'
import { usePreviewedCommand, type Sent } from './usePreviewedCommand'

const NOT_APPLIED = /The batch changed, so nothing was applied/

/**
 * A change typed for two lots. The server refuses one sent for an older batch, before it measures
 * anything, and a preview saves nothing (`measuredCommand` in
 * `intake-server/src/operator-review/operator-review.service.ts`). No case here gets to apply one.
 */
function mountTyped({ opened = observedBatch, gate }: Partial<Mounted> = {}) {
  let current = opened
  const read = vi.fn(async () => current)
  const send = vi.fn(async (_input: string, sent: Sent): Promise<OperatorOutcomeDto> => {
    if (sent.expected_revision !== current.revision) {
      throw new IntakeRequestError(412, 'revision_conflict')
    }
    if (!sent.preview) {
      throw new Error('an apply went through')
    }
    return { status: 'previewed', revision: current.revision, impact }
  })

  const wrapper = ({ children }: { children: ReactNode }) => (
    <WriteGateContext.Provider value={gate}>{children}</WriteGateContext.Provider>
  )

  const { result } = renderHook(
    () => {
      const form = useForm({ defaultValues: { text: '' } })

      const names = () => [a, b]

      const options = { batch: opened, opened, read, send, names, watch: form.watch }
      return { form, previewed: usePreviewedCommand(options) }
    },
    { wrapper },
  )

  act(() => result.current.form.setValue('text', '12'))

  const page = () => result.current.previewed

  const typed = () => result.current.form.getValues('text')

  /** Each form disables its buttons while any of these holds. */
  function expectReady() {
    const { previewing, command } = page()
    expect([previewing, command.busy, command.pending]).toEqual([false, false, false])
  }

  return {
    read,
    send,
    page,
    typed,
    expectReady,
    preview: async () => {
      expectReady()
      await act(() => page().show(typed()))
      expectReady()
    },
    apply: async () => {
      expect(page().preview).not.toBeNull()
      await act(async () => void (await page().apply()))
      expectReady()
    },
    /** Another client's change. */
    change(update: (read: CaptureSnapshotDto) => CaptureSnapshotDto = (value) => value) {
      current = nextCapture(current, { events: 1, batch: 1 }, update)
      return current
    },
  }
}

interface Mounted {
  opened: CaptureSnapshotDto
  gate: WriteGate
}

test('a lot given a note since a change was previewed is named as changed', async () => {
  const { page, preview, apply, change } = mountTyped()
  await preview()
  expect(page().note).toBe('')
  // A note raises the batch's revision, not its lot's (`capture/capture.service.ts`).
  change((read) => {
    const note = { subject_id: b, actor_id: read.actor_id, created_at: read.updated_at }
    return { ...read, notes: [...read.notes, captureNote(note)] }
  })
  await apply()
  expect(page().note).toMatch(NOT_APPLIED)
  expect(page().note).toContain('Changed since you began: Packet B.')
})

test('a lot whose reading was moved on its photo since a change was previewed is named as changed', async () => {
  // Already to be looked at again, so moving the reading changes nothing of the lot itself.
  const { page, preview, apply, change } = mountTyped({
    opened: {
      ...observedBatch,
      lots: observedBatch.lots.map((lot) =>
        lot.id === a ? { ...lot, reexamine: true, operator_edited: lot.origin === 'agent' } : lot,
      ),
    },
  })
  await preview()
  change((read) => {
    const [reading] = read.evidence_observations
    return applied(read, {
      kind: 'observation',
      observation_id: reading.id,
      evidence_version_id: reading.evidence_version_id,
      region: { ...reading.region, x: 25 } as typeof reading.region,
    })
  })
  await apply()
  expect(page().note).toMatch(NOT_APPLIED)
  expect(page().note).toContain('Changed since you began: Packet A.')
})

test('a change discarded while it is previewed asks for no newer batch', async () => {
  const { expectReady, page, read, send, typed, change } = mountTyped()
  const answer = deferred<never>()
  send.mockReturnValueOnce(answer.promise)
  let shown: Promise<void>
  await act(async () => void (shown = page().show(typed())))
  expect(send).toHaveBeenCalledOnce()
  expect(page().previewing).toBe(true)
  act(() => page().clear())
  change()
  await act(async () => {
    answer.reject(new IntakeRequestError(412, 'revision_conflict'))
    await shown
  })
  expect(read).not.toHaveBeenCalled()
  expectReady()
  expect([page().preview, page().problem]).toEqual([null, ''])
})

test('a batch that never stops changing keeps the typed change and says to try again', async () => {
  const { page, send, typed, preview, change } = mountTyped()
  const real = send.getMockImplementation()!
  send.mockImplementation((...sent) => {
    change()
    return real(...sent)
  })
  await preview()
  expect(page().problem).toMatch(/The batch keeps changing/)
  expect(typed()).toBe('12')
  expect(send.mock.calls.every(([, sent]) => sent.preview)).toBe(true)
})

test('a change is not previewed again by itself once access has lapsed', async () => {
  const gate = createWriteGate()
  const { page, read, send, preview, apply, change } = mountTyped({ gate })
  await preview()
  const now = change()
  read.mockImplementationOnce(async () => {
    gate.setAccess(false)
    gate.setAccess(true)
    return now
  })
  const sent = send.mock.calls.length
  await apply()
  expect(page().problem).toMatch(NOT_APPLIED)
  expect(page().problem).toContain('can’t confirm your access')
  // The apply itself, and nothing after it.
  expect(send).toHaveBeenCalledTimes(sent + 1)

  await preview()
  expect(page().preview).not.toBeNull()
  expect(page().note).not.toMatch(NOT_APPLIED)
})
