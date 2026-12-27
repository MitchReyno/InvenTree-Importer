import { act, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import type { HeaderWorkDto } from '@invimport/contracts'
import type { ApiClients } from '#/context'
import { createServerQueryClient } from '#/queries/client'
import { freshReads } from '#/queries/fresh-reads'
import { serverQueryKey } from '#/queries/scope'
import { headerRead } from '#/test/header-work'
import { fixtureScope, render } from '#/test/render'
import { ResumeBatch } from './ResumeBatch'

const batch = '10000000-0000-4000-8000-000000000001'
const key = serverQueryKey(fixtureScope, 'header-work', batch)

const work = (paused: boolean, observedAt = new Date()): HeaderWorkDto =>
  headerRead({
    actor_id: fixtureScope.actorId,
    target_id: fixtureScope.targetId,
    target_context_id: fixtureScope.targetContextId,
    observed_at: observedAt.toISOString(),
    work: [],
    active_sessions: [],
    batch_steps: [],
    paused_batches: paused ? [{ batch_id: batch, title: 'Heyyy' }] : [],
    paused_truncated: false,
    work_truncated: false,
    sessions_truncated: false,
  })

async function show(
  shown = work(true),
  pause: ((id: string, paused: boolean) => Promise<unknown>) | null = vi.fn(async () => undefined),
  unavailable?: string,
) {
  const cache = createServerQueryClient()

  const read = (data: HeaderWorkDto) =>
    cache.fetchQuery({ queryKey: key, queryFn: freshReads(cache).track(key, async () => data) })

  const invalidate = vi.spyOn(cache, 'invalidateQueries')

  const control = (reason?: string) => (
    <ResumeBatch batchId={batch} readKey={key} unavailable={reason} />
  )

  const view = render(control(unavailable), {
    cache,
    clients: { agents: pause ? { pause } : {} } as unknown as ApiClients,
  })
  // The provider follows the cache once mounted, before any read starts.
  await act(async () => {
    await read(shown)
  })

  return { cache, pause, invalidate, read, update: (why: string) => view.rerender(control(why)) }
}

const resume = () => screen.getByRole('button', { name: 'Resume' })

test('Resume lifts the pause, then reads again everything that shows it', async () => {
  const { pause, invalidate } = await show()
  expect(screen.queryByRole('alert')).toBeNull()
  await userEvent.click(resume())
  expect(pause).toHaveBeenCalledExactlyOnceWith(batch, false)
  expect(invalidate.mock.calls.map(([filters]) => filters?.queryKey)).toEqual(
    ['header-work', 'processing', 'agent-sessions', 'attention'].map((resource) =>
      serverQueryKey(fixtureScope, resource as 'attention'),
    ),
  )
})

test('a lost reply is unconfirmed, and the reads are asked which it was', async () => {
  const { invalidate, update } = await show(
    work(true),
    vi.fn(async () => {
      throw new Error('lost')
    }),
  )
  await userEvent.click(resume())
  expect(await screen.findByRole('alert')).toHaveTextContent("Resume wasn't confirmed")
  expect(invalidate).toHaveBeenCalledTimes(4)
  // Still said once the read behind Resume fails too.
  update('Resume waits for a current workflow read.')
  expect(screen.getByRole('alert')).toBeVisible()
})

test.each([
  ['no longer paused', () => work(false)],
  ['read too long ago', () => work(true, new Date(Date.now() - 600_000))],
] as const)('nothing is sent for a batch %s', async (_case, shown) => {
  const { pause } = await show(shown())
  await userEvent.click(resume())
  expect(pause).not.toHaveBeenCalled()
})

test('a live hint holds Resume until a newer read lands', async () => {
  const { cache, pause, read } = await show()
  expect(resume()).not.toHaveAccessibleDescription()
  act(() => freshReads(cache).noteHint())
  expect(resume()).toHaveAccessibleDescription('Updating…')
  await userEvent.click(resume())
  expect(pause).not.toHaveBeenCalled()

  await act(async () => {
    await read(work(true))
  })
  await userEvent.click(resume())
  expect(pause).toHaveBeenCalledOnce()
})

test('Resume is disabled with its reason', async () => {
  await show(work(true), vi.fn(), 'Resume waits for a current workflow read.')
  expect(resume()).toBeDisabled()
  expect(screen.getByText('Resume waits for a current workflow read.')).toBeVisible()
  expect(screen.queryByRole('alert')).toBeNull()
})

test('and where nothing can lift a pause', async () => {
  await show(work(true), null)
  expect(resume()).toBeDisabled()
  expect(screen.getByText('Resume is not available in this setup.')).toBeVisible()
})
