import { describe, expect, it } from 'vitest'

import check from './check-request-targets.cjs'

const { isIntakeTarget, offendingRequests } = check

const ORIGIN = 'http://127.0.0.1:4173'

describe('request-target check', () => {
  it('accepts the page origin under /api/v1, and its live socket', () => {
    expect(isIntakeTarget(`${ORIGIN}/api/v1/bootstrap`, ORIGIN)).toBe(true)
    expect(isIntakeTarget('ws://127.0.0.1:4173/api/v1/live', ORIGIN)).toBe(true)
  })

  it('refuses another host, another path and the Vite socket', () => {
    expect(isIntakeTarget('http://127.0.0.1:5000/api/v1/bootstrap', ORIGIN)).toBe(false)
    expect(isIntakeTarget(`${ORIGIN}/personal-runner/claude`, ORIGIN)).toBe(false)
    expect(isIntakeTarget(`${ORIGIN}/api/v10/x`, ORIGIN)).toBe(false)
    expect(isIntakeTarget('ws://127.0.0.1:4173/?token=x', ORIGIN)).toBe(false)
  })

  it('counts scripted loads and sockets outside the API, and any load of the Vite client', () => {
    const events = [
      { kind: 'request', type: 'Script', url: `${ORIGIN}/assets/index.js` },
      { kind: 'request', type: 'Stylesheet', url: `${ORIGIN}/assets/index.css` },
      { kind: 'request', type: 'Fetch', url: `${ORIGIN}/api/v1/bootstrap` },
      { kind: 'request', type: 'Fetch', url: `${ORIGIN}/assets/chunk.js` },
      { kind: 'request', type: 'Script', url: `${ORIGIN}/@vite/client` },
      { kind: 'request', type: 'Ping', url: 'https://elsewhere.test/beacon' },
      { kind: 'socket', url: 'ws://127.0.0.1:4173/api/v1/live' },
      { kind: 'socket', url: 'ws://127.0.0.1:4173/?token=x' },
    ]
    expect(offendingRequests(events, ORIGIN)).toEqual([
      `Fetch ${ORIGIN}/assets/chunk.js`,
      `Script ${ORIGIN}/@vite/client`,
      'Ping https://elsewhere.test/beacon',
      'WebSocket ws://127.0.0.1:4173/?token=x',
    ])
  })
})
