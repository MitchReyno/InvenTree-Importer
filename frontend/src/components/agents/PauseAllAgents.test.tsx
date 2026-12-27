import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import { createServerQueryClient } from '#/queries/client'
import { serverQueryKey } from '#/queries/scope'
import { S, sessionList, sessionRow } from '#/test/agent-sessions'
import { fixtureScope, render } from '#/test/render'
import { PauseAllAgents } from './PauseAllAgents'

type Props = Parameters<typeof PauseAllAgents>[0]

const names = () => screen.getAllByRole('button').map((button) => button.textContent)

const show = (props: Partial<Props>) =>
  render(
    <PauseAllAgents
      pauseAll={vi.fn(async () => undefined)}
      list={sessionList()}
      readyNow={() => true}
      {...props}
    />,
  )

test.each<[string, Props['list'], boolean]>([
  ['no list', undefined, false],
  ['nothing paused', sessionList({ sessions: [sessionRow()] }), false],
  ['a paused batch', sessionList({ paused_batch_ids: [S.batch(1)] }), true],
  ['a paused row', sessionList({ sessions: [sessionRow({ paused: true })] }), true],
  ['more paused batches than fit', sessionList({ paused_truncated: true }), true],
])('with %s, resuming is offered: %s', (_name, list, resume) => {
  show({ list })
  expect(names()).toEqual(['Pause all agents', ...(resume ? ['Resume all agents'] : [])])
})

test('a change is sent, then the sessions are read again', async () => {
  const cache = createServerQueryClient()
  const key = serverQueryKey(fixtureScope, 'agent-sessions', 'all')
  cache.setQueryData(key, sessionList())
  const pauseAll = vi.fn(async () => undefined)
  render(
    <PauseAllAgents
      pauseAll={pauseAll}
      list={sessionList({ paused_batch_ids: [S.batch(1)] })}
      readyNow={() => true}
    />,
    { cache },
  )
  await userEvent.click(screen.getByRole('button', { name: 'Resume all agents' }))
  await waitFor(() => expect(cache.getQueryState(key)?.isInvalidated).toBe(true))
  await userEvent.click(screen.getByRole('button', { name: 'Pause all agents' }))

  expect(pauseAll.mock.calls).toEqual([[false], [true]])
})

test('a press before the list has settled sends nothing', async () => {
  const pauseAll = vi.fn(async () => undefined)
  show({ pauseAll, readyNow: () => false })
  await userEvent.click(screen.getByRole('button', { name: 'Pause all agents' }))
  expect(pauseAll).not.toHaveBeenCalled()
})

test('a setup that can’t pause says so', () => {
  show({ pauseAll: undefined, list: sessionList({ paused_batch_ids: [S.batch(1)] }) })

  expect(screen.getAllByRole('button')).toHaveLength(1)
  expect(screen.getByRole('button')).toHaveAccessibleDescription(
    'Pausing is not available for this setup.',
  )
})
