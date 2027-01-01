import { afterEach, describe, expect, it, vi } from 'vitest'
import check from './check-request-targets.cjs'

const { isIntakeTarget, loadRoute, offendingRequests } = check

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

describe('loading a route', () => {
  afterEach(() => vi.useRealTimers())

  /** A browser whose page is there when `shown` says so, given the time since it was loaded. */
  async function load(shown) {
    vi.useFakeTimers()
    const startedAt = Date.now()
    const cdp = {
      send: async (method) =>
        method === 'Runtime.evaluate' ? { result: { value: shown(Date.now() - startedAt) } } : {},
    }
    const loaded = loadRoute(cdp, `${ORIGIN}/`, 'page')
    await vi.runAllTimersAsync()
    return { shown: await loaded, tookMs: Date.now() - startedAt }
  }

  it('waits for a page that a cold server takes long to compile, then lets it settle', async () => {
    const { shown, tookMs } = await load((ms) => ms >= 20_000)
    expect(shown).toBe(true)
    expect(tookMs).toBeGreaterThanOrEqual(24_000)
  })

  it('reports a page that never shows, shows too late, or is gone once it settles', async () => {
    expect((await load(() => false)).shown).toBe(false)
    expect((await load((ms) => ms >= 62_000)).shown).toBe(false)
    expect((await load((ms) => ms < 2_000)).shown).toBe(false)
  })
})
