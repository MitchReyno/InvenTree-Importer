import { join } from 'node:path'

import { expect, test } from 'vitest'

import { requestApiUses, requestApiUsesUnder } from '#/test/request-apis'

const SRC = join(__dirname, '..')

/** The only modules that may send a request or open a socket, and the APIs each may use. */
const ALLOWED: Record<string, string[]> = {
  'lifecycle/write-gate.ts': ['fetch'],
  'components/operations/LiveUpdates.tsx': ['WebSocket'],
}

test('only the intake transport and the live-socket module call a request API', () => {
  const outside = requestApiUsesUnder(SRC).filter(
    (use) => !(ALLOWED[use.file] ?? []).includes(use.api),
  )
  expect(outside).toEqual([])
})

test('the check finds each request API however it is reached', () => {
  const source = [
    'fetch("/x")',
    'window.fetch("/x")',
    'globalThis["fetch"]("/x")',
    'new XMLHttpRequest()',
    'navigator.sendBeacon("/x")',
    'new WebSocket("ws://x")',
    'new EventSource("/x")',
    'const send = fetch',
  ].join('\n')
  expect(requestApiUses('planted.ts', source).map((use) => use.api)).toEqual([
    'fetch',
    'fetch',
    'fetch',
    'XMLHttpRequest',
    'sendBeacon',
    'WebSocket',
    'EventSource',
    'fetch',
  ])
})

test('types, property keys and other objects’ methods are not request API uses', () => {
  const source = [
    'type Send = typeof fetch',
    'const client = { fetch: send }',
    'gate.fetch("/api/v1/x")',
    'let socket: WebSocket | undefined',
    '// fetch("/x") in a comment',
  ].join('\n')
  expect(requestApiUses('quiet.ts', source)).toEqual([])
})
