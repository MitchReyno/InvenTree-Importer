import { screen } from '@testing-library/react'
import { expect, test, vi } from 'vitest'
import type { HeaderClient } from '#/header/types'
import { render } from '#/test/render'
import {
  HeaderObservationsProvider,
  useSharedHeaderObservations,
} from './HeaderObservationsContext'

const Shown = () => <p>{useSharedHeaderObservations() ? 'Shared' : 'None'}</p>

function headerClient() {
  // Held in flight: only that the reads are shared matters here.
  const read = () => new Promise<never>(() => undefined)

  return { connection: vi.fn(read), work: vi.fn(read) }
}

test('every reader beneath shares one connection and one work read', () => {
  const client = headerClient()
  render(
    <HeaderObservationsProvider client={client as unknown as HeaderClient}>
      <Shown />
      <Shown />
    </HeaderObservationsProvider>,
  )
  expect(screen.getAllByText('Shared')).toHaveLength(2)
  expect(client.connection).toHaveBeenCalledOnce()
  expect(client.work).toHaveBeenCalledOnce()
})

test('before there is a client, and outside a provider, there is nothing to share', () => {
  render(
    <>
      <HeaderObservationsProvider client={null}>
        <Shown />
      </HeaderObservationsProvider>
      <Shown />
    </>,
  )
  expect(screen.getAllByText('None')).toHaveLength(2)
})
