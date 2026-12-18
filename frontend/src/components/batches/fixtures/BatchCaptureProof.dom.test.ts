import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'

const BATCH = '10000000-0000-4000-8000-000000000001'
/** The lead's question about the whole batch, answered in words. */
const REEL_LABEL = 'a0000000-0000-4000-8000-000000000002'
/** Packet B's question, answered with a number. */
const PACKET_B_COUNT = 'a0000000-0000-4000-8000-000000000001'

/** Moves the page to a hash route, as following one of its links does. */
async function follow(route: string) {
  await act(async () => {
    window.location.hash = `#${route}`
    window.dispatchEvent(new HashChangeEvent('hashchange'))
    await Promise.resolve()
  })
}

/** The quantity line of each resistor packet in Review's lot list. */
async function packetQuantities() {
  await follow(`${BATCH}/review/lots`)

  const quantityOf = (packet: HTMLElement) => packet.querySelector('strong + span')?.textContent

  const packetB = await screen.findByRole('button', { name: /^Show .* packet B$/ })
  const packetA = screen.getByRole('button', { name: /^Show .* packet A$/ })

  return { a: quantityOf(packetA), b: quantityOf(packetB) }
}

/** Opens a question from its link and sends the answer typed into the labelled input. */
async function answer(questionId: string, label: string, value: string) {
  await follow(`${BATCH}/processing/overview/${questionId}`)
  const form = await screen.findByRole('form', { name: 'Pinned application question' })
  fireEvent.change(within(form).getByLabelText(label), { target: { value } })
  const send = within(form).getByRole('button', { name: 'Send answer' })
  await waitFor(() => expect(send).toBeEnabled())
  fireEvent.click(send)
  // An accepted answer settles its question, so the pinned form goes.
  await waitFor(() => expect(form).not.toBeInTheDocument())
}

describe('the batch proof page with agents', () => {
  let proof: typeof import('./BatchCaptureProof')

  // The page reads `?agents` when its module loads. Loading it and mounting both tabs once here
  // keeps that cost out of the test's time.
  beforeAll(async () => {
    window.history.replaceState(null, '', `/?agents#${BATCH}/processing/overview`)
    vi.resetModules()
    proof = await import('./BatchCaptureProof')
    render(createElement(proof.BatchCaptureProof))
    await screen.findByRole('region', { name: 'Needs you' })
    await packetQuantities()
    cleanup()
    // The first load compiles the contract validators, which outruns the default under coverage.
  }, 30_000)

  afterEach(() => {
    cleanup()
    window.history.replaceState(null, '', '/')
  })

  it("sets the asked lot's quantity from a number answer, and no quantity from words", async () => {
    window.location.hash = `#${BATCH}/review/lots`
    render(createElement(proof.BatchCaptureProof))
    expect(await packetQuantities()).toEqual({ a: 'Explicitly unknown', b: 'Explicitly unknown' })

    await answer(REEL_LABEL, 'Your answer', 'The same part')
    expect(await packetQuantities()).toEqual({ a: 'Explicitly unknown', b: 'Explicitly unknown' })

    await answer(PACKET_B_COUNT, 'Quantity', '187')
    expect(await packetQuantities()).toEqual({ a: 'Explicitly unknown', b: '187 pieces · Human' })
  })
})
