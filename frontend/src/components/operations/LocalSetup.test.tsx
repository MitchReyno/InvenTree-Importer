import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import type { useReadiness } from '#/debug/useReadiness'
import { render } from '#/test/render'
import { LocalSetup } from './LocalSetup'

type Readiness = ReturnType<typeof useReadiness>

function show(
  read: { phase: Readiness['phase']; data?: object; isFetching?: boolean },
  compact?: boolean,
) {
  const refetch = vi.fn()
  const readiness = {
    phase: read.phase,
    data: read.data,
    query: { isFetching: read.isFetching ?? false, refetch },
  } as unknown as Readiness
  render(<LocalSetup readiness={readiness} compact={compact} />)

  return refetch
}

const facts = () =>
  screen
    .getAllByRole('term')
    .map((term) => [term.textContent, term.nextElementSibling!.textContent])

test('the settings page lists the whole setup, and can check it again', async () => {
  const refetch = show({
    phase: 'current',
    data: { status: 'ready', media: 'configured', web: 'available' },
  })
  expect(facts()).toEqual([
    ['Saved state', 'Reachable · compatible application version'],
    ['Media', 'Configured'],
    ['Inventory execution', 'Supervised runner only'],
    ['Web access', 'Available in VM sessions'],
    ['Deployment', 'Restricted local development'],
  ])
  expect(screen.getByText(/^Single-operator development mode/)).toBeVisible()
  await userEvent.click(screen.getByRole('button', { name: 'Check again' }))
  expect(refetch).toHaveBeenCalledOnce()
})

test('the menu keeps to what matters there', () => {
  show({ phase: 'current', data: { status: 'ready', media: 'disabled', web: 'unavailable' } }, true)
  expect(facts()).toEqual([
    ['Saved state', 'Reachable'],
    ['Media', 'Disabled'],
    ['Web access', 'Unavailable'],
  ])
  expect(screen.queryByRole('button')).toBeNull()
  expect(screen.queryByText(/^Single-operator development mode/)).toBeNull()
})

test('a failed check says so rather than showing an earlier one', () => {
  show({
    phase: 'failed',
    data: { status: 'ready', media: 'configured', web: 'available' },
  })
  expect(screen.getByRole('alert')).toHaveTextContent('Local setup checks are unavailable.')
  expect(screen.queryByRole('term')).toBeNull()
})

test('a check under way isn’t started twice', () => {
  show({ phase: 'empty', isFetching: true })
  expect(screen.getByRole('button', { name: 'Check again' })).toBeDisabled()
})

test.each([
  ['available', true, 'Available'],
  ['unavailable', false, 'Unavailable for this profile'],
] as const)('web access that is %s says so at each length', (web, compact, words) => {
  show({ phase: 'current', data: { status: 'ready', media: 'configured', web } }, compact)
  expect(facts()).toContainEqual(['Web access', words])
})
