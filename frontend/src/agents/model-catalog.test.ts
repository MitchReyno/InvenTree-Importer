import { expect, test } from 'vitest'
import { BUILT_IN_MODEL_CATALOG, type AgentProviderCatalogDto } from '@invimport/contracts'
import { builtinCatalog, CLAUDE_MODELS, modelCatalog, providerCatalog } from '#/test/model-catalog'
import { eventTimeText } from '#/components/ui'
import {
  catalogLine,
  catalogViews,
  listRead,
  listStanding,
  type CatalogReads,
} from './model-catalog'

const NOW = new Date(2026, 10, 26, 10, 0).getTime()
const YESTERDAY_1640 = new Date(2026, 10, 25, 16, 40).toISOString()
const NONE = { claude: false, codex: false }
const refused = { claude: null, codex: null }
const ASKED: CatalogReads = { asked: { claude: true, codex: false }, overdue: NONE, refused }
const OVERDUE: CatalogReads = { asked: NONE, overdue: { claude: true, codex: false }, refused }

function claude(fields: Partial<AgentProviderCatalogDto>, reads?: CatalogReads) {
  const catalog = modelCatalog({ claude: providerCatalog(CLAUDE_MODELS, fields) })

  return catalogViews(catalog, true, undefined, reads).claude
}

function builtin(fields: Partial<AgentProviderCatalogDto>, reads?: CatalogReads) {
  const catalog = modelCatalog({
    claude: builtinCatalog([...BUILT_IN_MODEL_CATALOG.claude], fields),
  })

  return catalogViews(catalog, true, undefined, reads).claude
}

test('a list that is fine is read again; one that failed or never worked is tried again', () => {
  expect(listRead(claude({}))).toEqual({
    name: 'Read again',
    busy: false,
    warn: false,
    offered: true,
  })
  expect(listRead(claude({ state: 'failed', failure: 'timeout' }))).toEqual({
    name: 'Try again',
    busy: false,
    warn: true,
    offered: true,
  })
  expect(listRead(builtin({ state: 'never_read', failure: 'timeout' }))).toEqual({
    name: 'Try again',
    busy: false,
    warn: true,
    offered: true,
  })
})

test('a list from an earlier sign-in keeps its state through its reread: busy while that runs, tried again once it failed', () => {
  // As the server answers it: the state names the list shown, `reading` the read (`catalogState`
  // and `readUnderway` in `intake-server/src/agents/model-catalog/api.service.ts`).
  const rereading = claude({ state: 'stale_sign_in', read_underway: true })
  expect(listRead(rereading)).toEqual({
    name: 'Read again',
    busy: true,
    warn: false,
    offered: true,
  })
  const failed = claude({ state: 'stale_sign_in', read_underway: false, failure: 'timeout' })
  expect(listRead(failed)).toEqual({ name: 'Try again', busy: false, warn: true, offered: true })
  const retried = claude({ state: 'stale_sign_in', read_underway: true, failure: 'timeout' })
  expect(listRead(retried)).toEqual({ name: 'Try again', busy: true, warn: true, offered: true })
})

test('a setup token’s built-in list is the provider’s answer, so it is read again without a warning', () => {
  const view = builtin({ state: 'not_listed', failure: 'not_listed' })
  expect(listRead(view)).toEqual({ name: 'Read again', busy: false, warn: false, offered: true })
})

test('one read at a time: a read the server runs, or one just asked for, is busy', () => {
  expect(listRead(claude({ state: 'reading' })).busy).toBe(true)
  expect(listRead(claude({}, ASKED)).busy).toBe(true)
  expect(listRead(claude({ state: 'failed' }, ASKED))).toEqual({
    name: 'Try again',
    busy: true,
    warn: true,
    offered: true,
  })
  // The other provider's read leaves this one free.
  expect(catalogViews(modelCatalog(), true, undefined, ASKED).codex.asked).toBe(false)
  const codexOverdue = { asked: NONE, overdue: { claude: false, codex: true }, refused }
  expect(listRead(builtin({ state: 'reading' }, codexOverdue)).busy).toBe(true)
})

test('a first read that has run long can be started over, and is busy again once asked', () => {
  const first = builtin({ state: 'reading' })
  expect(first.waiting).toBe(true)
  expect(listRead(first)).toEqual({ name: 'Read again', busy: true, warn: false, offered: true })

  const overdue = builtin({ state: 'reading' }, OVERDUE)
  expect(listRead(overdue)).toEqual({ name: 'Read again', busy: false, warn: false, offered: true })
  expect(catalogLine(overdue, NOW)).toBe(
    'Reading Claude’s models… This is taking longer than usual.',
  )
  const asked = builtin({ state: 'reading' }, { ...OVERDUE, asked: ASKED.asked })
  expect(listRead(asked).busy).toBe(true)
})

test('a reread of a list already shown is never overdue', () => {
  const view = claude({ state: 'reading' }, OVERDUE)
  expect(view.overdue).toBe(false)
  expect(listRead(view).busy).toBe(true)
})

test('the list help says what is shown in place of a read that failed', () => {
  const shown = eventTimeText(YESTERDAY_1640, NOW)!.replace('Yesterday', 'yesterday')
  expect(
    catalogLine(claude({ state: 'failed', failure: 'timeout', read_at: YESTERDAY_1640 }), NOW),
  ).toBe(`Couldn’t read Claude’s models just now. Showing the list from ${shown}.`)
  expect(catalogLine(builtin({ state: 'never_read', failure: 'timeout' }), NOW)).toBe(
    'Couldn’t read Claude’s models. Showing the built-in list, which may be out of date. Effort offers Default only.',
  )
  expect(catalogLine(builtin({ state: 'never_read' }), NOW)).toBe(
    'Built-in list, may be out of date',
  )
})

test.each([
  ['current', claude({})],
  ['unavailable', claude({ state: 'failed', failure: 'timeout' })],
  ['updating', claude({ state: 'reading' })],
  ['updating', claude({ state: 'stale_sign_in' })],
  ['unavailable', claude({ state: 'stale_sign_in', failure: 'timeout' })],
  ['updating', claude({ state: 'stale_sign_in', failure: 'timeout', read_underway: true })],
  ['current', builtin({ state: 'never_read' })],
  ['unavailable', builtin({ state: 'never_read', failure: 'timeout' })],
  ['current', builtin({ state: 'not_listed', failure: 'not_listed' })],
] as const)('what a list says of a model is %s, by its own state', (standing, view) => {
  expect(listStanding(view)).toBe(standing)
})
