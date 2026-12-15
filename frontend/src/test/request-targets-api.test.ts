import { expect, test } from 'vitest'

import { requestTargetsApi } from './request-targets-api'

const origin = 'http://intake.test'

async function read(path: string) {
  const api = requestTargetsApi()
  const settled = await api.fetch(`${origin}${path}`).then(
    (response) => response.status,
    () => 'rejected' as const,
  )
  return { api, settled }
}

test('a session query the server accepts is answered, echoing its filter', async () => {
  const api = requestTargetsApi()
  const response = await api.fetch(`${origin}/api/v1/agent-sessions?filter=needs_attention`)

  expect(await response.json()).toMatchObject({ filter: 'needs_attention', paused_batch_ids: [] })
  api.check()
})

test.each([
  ['a value its contract refuses', '/api/v1/agent-sessions?include_display=false'],
  ['done today without day bounds', '/api/v1/agent-sessions?filter=done_today'],
  [
    'day bounds out of order',
    '/api/v1/agent-sessions?day_start=2026-11-25T00:00:00.000Z&day_end=2026-11-24T00:00:00.000Z',
  ],
  ['a repeated key', '/api/v1/batches?archived=include&archived=exclude'],
  ['an unknown key', '/api/v1/inbox?page=2'],
])('a query the server refuses fails the check: %s', async (_name, path) => {
  const { api, settled } = await read(path)

  expect(settled).toBe('rejected')
  expect(() => api.check()).toThrow(/refused_query/)
})
