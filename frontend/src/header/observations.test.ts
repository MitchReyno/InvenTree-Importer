import type { ConnectionStatusDto } from '@invimport/contracts'
import { describe, expect, it } from 'vitest'
import { targetStatus, targetSummary, unobserved } from './observations'

type Target = NonNullable<ConnectionStatusDto['target']>

const now = Date.parse('2026-11-06T10:00:00Z')
const fresh = '2026-11-06T09:59:50Z'

function target(overrides: Partial<Target>): Target {
  return {
    state: 'reachable',
    freshness: 'fresh',
    observed_at: fresh,
    navigation_url: 'https://inventory.example.test/',
    kind: 'configured',
    ...overrides,
  } as Target
}

describe('targetStatus', () => {
  it.each([
    [
      'reachable and fresh',
      target({}),
      false,
      'inventory.example.test',
      'ok',
      'inventory.example.test',
    ],
    [
      'reachable without a safe URL',
      target({ navigation_url: null }),
      false,
      'InvenTree connected',
      'ok',
      'Connected',
    ],
    ['stale', target({ freshness: 'stale' }), false, 'InvenTree status stale', 'warn', 'Stale'],
    [
      'old observation',
      target({ observed_at: '2026-11-06T09:00:00Z' }),
      false,
      'InvenTree status stale',
      'warn',
      'Stale',
    ],
    [
      'target unavailable',
      target({ state: 'unavailable' }),
      false,
      'InvenTree unreachable',
      'bad',
      'Offline',
    ],
    ['API unavailable', target({}), true, 'Intake service degraded', 'warn', 'Degraded'],
    [
      'unconfigured',
      target({ state: 'unconfigured' }),
      false,
      'InvenTree target unconfigured',
      'muted',
      'Not set up',
    ],
    [
      'unobserved',
      target({ freshness: 'unobserved' }),
      false,
      'InvenTree status unknown',
      'muted',
      'Unknown',
    ],
    ['not read yet', undefined, false, 'Reading connection…', 'muted', 'Reading…'],
  ] as const)('%s', (_case, value, unavailable, summary, tone, short) => {
    expect(targetStatus(value, unavailable, now)).toEqual({ summary, tone, short })
    expect(targetSummary(value, unavailable, now)).toBe(summary)
  })
})

describe('owned test target', () => {
  it('reads Test InvenTree in the info tone while fresh, and keeps warnings otherwise', () => {
    const owned = (overrides: Partial<Target>) =>
      target({ kind: 'owned_test', ...overrides } as Partial<Target>)

    expect(targetStatus(owned({}), false, now)).toEqual({
      summary: 'Test InvenTree',
      tone: 'info',
      short: 'Test',
    })
    expect(targetStatus(owned({ freshness: 'stale' }), false, now).tone).toBe('warn')
    expect(targetStatus(owned({ state: 'unavailable' }), false, now).tone).toBe('bad')
    expect(targetStatus(target({ kind: 'configured' } as Partial<Target>), false, now).tone).toBe(
      'ok',
    )
  })
})

it('a target before any probe with a new token keeps nothing the old probe found', () => {
  const target = unobserved({
    state: 'unavailable',
    freshness: 'fresh',
    observed_at: '2026-11-20T00:00:00.000Z',
    failure_code: 'unauthorized',
    navigation_url: 'https://inventory.example.test/',
    kind: 'configured',
    label: 'Bench target',
    version: '1.1.0',
  })

  expect(target).toMatchObject({
    state: 'unknown',
    freshness: 'unobserved',
    observed_at: null,
    failure_code: null,
    version: null,
    label: 'Bench target',
  })
})
