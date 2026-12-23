import { act, cleanup } from '@testing-library/react'
import { executedTuples, runs } from '@invimport/test-kit'
import { useState } from 'react'
import { expect, test } from 'vitest'
import {
  BUILT_IN_MODEL_CATALOG,
  validate,
  type AgentModelCatalogDto,
  type AgentProviderCatalogDto,
  type AgentProviderId,
  type ProviderCheckDto,
  type ProviderCheckResultDto,
  type ProviderStatusDto,
} from '@invimport/contracts'
import { useProviderStatus, type ProviderStatusState } from '#/components/agents/useProviderStatus'
import { createServerQueryClient } from '#/queries/client'
import { serverQueryKey } from '#/queries/scope'
import { deferred } from '#/test/deferred'
import { builtinCatalog, CLAUDE_MODELS, CODEX_MODELS, providerCatalog } from '#/test/model-catalog'
import { fixtureScope, render } from '#/test/render'
import { useModelCatalog, type ModelCatalogState } from './useModelCatalog'

/*
 * One rule for both refusals a provider card says, Read again's and Check again's: after a press
 * is refused, its reason is said until that action's next press, a save that changes the
 * provider's sign-in, or the section closing. Whatever the lists and statuses read meanwhile say,
 * they end nothing. An answer to a press that one of those ended says nothing.
 */

const PROVIDERS = ['claude', 'codex'] as const
const METHODS = ['subscription', 'api_key'] as const
type Method = (typeof METHODS)[number]

const CHECK_REFUSED = 'Couldn’t check. Try again.'
const READ_REFUSED = 'Couldn’t start the read. Try again.'

function generator(seed: number) {
  let state = seed >>> 0

  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let value = state
    value = Math.imul(value ^ (value >>> 15), value | 1)
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61)

    return ((value ^ (value >>> 14)) >>> 0) / 4294967296
  }
}

const time = (tick: number) => new Date(Date.UTC(2026, 10, 26) + tick * 60_000).toISOString()

/**
 * Every kind of list the server answers: `catalogState` and `providerCatalog` in intake-server's
 * `agents/model-catalog/api.service.ts`. `read_at` moves when a list is published. `attempted_at`
 * moves with a read, and signed out also when the sign-in is only looked at (`projectVersion` in
 * `vm-catalog.service.ts`).
 */
const LISTS: Record<string, (id: AgentProviderId, now: string) => AgentProviderCatalogDto> = {
  current: (id, now) => providerCatalog(models(id), { read_at: now, attempted_at: now }),
  reading: (id) => providerCatalog(models(id), { state: 'reading' }),
  'first read': (id) => builtinCatalog(builtin(id), { state: 'reading' }),
  'never read': (id) => builtinCatalog(builtin(id)),
  failed: (id, now) => providerCatalog(models(id), { state: 'failed', attempted_at: now }),
  'signed out': (id, now) =>
    builtinCatalog(builtin(id), { failure: 'signed_out', attempted_at: now }),
  'earlier sign-in': (id) => providerCatalog(models(id), { state: 'stale_sign_in' }),
  'earlier sign-in, reading': (id) =>
    providerCatalog(models(id), { state: 'stale_sign_in', read_underway: true }),
  'not listed': (id, now) =>
    builtinCatalog(builtin(id), { state: 'not_listed', read_at: now, attempted_at: now }),
}

const models = (id: AgentProviderId) => (id === 'claude' ? CLAUDE_MODELS : CODEX_MODELS)

const builtin = (id: AgentProviderId) => [...BUILT_IN_MODEL_CATALOG[id]]

const LIST_KINDS = Object.keys(LISTS)

const unknown = (reason: 'checking' | 'timeout' | 'busy') =>
  ({ state: 'unknown', reason, last_sign_in_failure: null }) as const

/** Claude is read on every request; Codex may answer from a check before the press. */
const CLAUDE: ((now: string) => ProviderStatusDto['claude'])[] = [
  (now) => ({ state: 'saved', saved_at: null, checked_at: now, last_sign_in_failure: null }),
  (now) => ({ state: 'not_saved', checked_at: now, last_sign_in_failure: null }),
  () => unknown('timeout'),
  () => unknown('busy'),
]
const CODEX: ((now: string) => ProviderStatusDto['codex'])[] = [
  (now) => ({
    state: 'signed_in',
    checked_at: now,
    refreshing: false,
    last_sign_in_failure: null,
  }),
  (now) => ({
    state: 'signed_in',
    checked_at: now,
    refreshing: true,
    last_sign_in_failure: null,
  }),
  (now) => ({
    state: 'signed_out',
    checked_at: now,
    refreshing: false,
    last_sign_in_failure: null,
  }),
  () => unknown('checking'),
  () => unknown('timeout'),
]
const KEYS = ['saved', 'not_saved', 'refused', 'unknown'] as const

/** The version a provider has in use for a method; another tab's save moves it on. */
const versionOf = (provider: AgentProviderId, method: Method, turn: number) =>
  `8${PROVIDERS.indexOf(provider)}${METHODS.indexOf(method)}00000000040008000${String(turn).padStart(12, '0')}`

type Out = { refuse: () => void; accept: () => void; done: boolean }

// TODO(#1322): nothing lands inside a check, and two answers are ones the server never sends.
async function harness() {
  const catalogOf = (kind: string, now: string): AgentModelCatalogDto => {
    const catalog = { claude: LISTS[kind]!('claude', now), codex: LISTS[kind]!('codex', now) }
    validate('AgentModelCatalog', catalog)

    return catalog
  }

  let tick = 0
  let catalog: AgentModelCatalogDto | null = catalogOf('current', time(0))
  let status: ProviderStatusDto | null = null
  const reads: Out[] = []
  const checks: (Out & { of: string })[] = []

  function outcome<T>(answer: ReturnType<typeof deferred<T>>, accepted: T): Out {
    const out: Out = {
      done: false,
      refuse: () => {
        out.done = true
        answer.reject(new Error('offline'))
      },
      accept: () => {
        out.done = true
        answer.resolve(accepted)
      },
    }

    return out
  }

  const client = {
    modelCatalog: async () => {
      if (!catalog) {
        throw new Error('offline')
      }
      return catalog
    },
    refreshModelCatalog: ({ provider }: { provider: AgentProviderId }) => {
      const receipt = { provider, authentication: 'subscription' as const, stale_sign_in: false }
      const answer = deferred<typeof receipt>()
      reads.push(outcome(answer, receipt))

      return answer.promise
    },
    providerStatus: async () => {
      if (!status) {
        throw new Error('offline')
      }
      return status
    },
    checkProvider: (provider: AgentProviderId, check: ProviderCheckDto) => {
      const answer = deferred<ProviderCheckResultDto>()
      const out = outcome(answer, { provider, ...check, result: 'accepted' })
      checks.push(Object.assign(out, { of: check.version_id }))

      return answer.promise
    },
  }

  function setStatus(claude: number, codex: number, key: number, turn: number) {
    const now = time(tick)
    const state = KEYS[key]!

    const credentials = (provider: AgentProviderId) => ({
      subscription: versionOf(provider, 'subscription', turn),
      api_key: {
        state,
        version_id: versionOf(provider, 'api_key', turn),
        saved_at: null,
        checked_at: state === 'unknown' ? null : now,
      },
    })

    status = {
      claude: CLAUDE[claude]!(now),
      codex: CODEX[codex]!(now),
      credentials: {
        settings_revision: '7',
        claude: credentials('claude'),
        codex: credentials('codex'),
      },
      read_at: now,
    }
    validate('ProviderStatus', status)
  }

  setStatus(2, 4, 3, 0)

  const hooks: { catalog?: ModelCatalogState; status?: ProviderStatusState } = {}
  let show!: (shown: boolean) => void

  function Card() {
    hooks.catalog = useModelCatalog(client)
    hooks.status = useProviderStatus(client, '7')
    return null
  }

  function Section() {
    const [shown, setShown] = useState(true)
    show = setShown
    return shown ? <Card /> : null
  }

  const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 2)))

  const cache = createServerQueryClient()
  render(<Section />, { cache })
  await settle()

  /** What each action must say, and the answer its last press waits for. */
  const said = new Map<string, string>()
  const waiting = new Map<string, Out>()

  const name = (provider: AgentProviderId, method: Method | 'list') => `${provider} ${method}`

  function ended(...actions: string[]) {
    for (const action of actions) {
      said.delete(action)
      waiting.delete(action)
    }
  }

  async function poll(which: 'model-catalog' | 'provider-status') {
    await act(() =>
      cache.refetchQueries({ queryKey: serverQueryKey(fixtureScope, which), exact: true }),
    )
    await settle()
  }

  return {
    settle,
    out: () => [...reads, ...checks].filter((one) => !one.done),
    async pressRead(provider: AgentProviderId) {
      const action = name(provider, 'list')
      const before = reads.length
      act(() => void hooks.catalog!.refresh(provider))
      // While a read is still being asked for, a press is no new one.
      if (reads.length > before) {
        ended(action)
        waiting.set(action, reads.at(-1)!)
      }
      await settle()
    },
    async pressCheck(provider: AgentProviderId, method: Method) {
      const action = name(provider, method)
      const version = hooks.status!.inPlace[provider].version[method]
      act(() => void hooks.status!.checkAgain(provider, method))
      ended(action)
      await settle()
      const joined = checks.find((check) => !check.done && check.of === version)
      if (joined) {
        waiting.set(action, joined)
      }
    },
    async answer(one: Out, refused: boolean) {
      one[refused ? 'refuse' : 'accept']()
      for (const [action, awaited] of waiting) {
        if (awaited === one) {
          waiting.delete(action)
          if (refused) {
            said.set(action, action.endsWith('list') ? READ_REFUSED : CHECK_REFUSED)
          }
        }
      }
      await settle()
    },
    async pollList(kind: string | null) {
      tick += 1
      catalog = kind === null ? null : catalogOf(kind, time(tick))
      await poll('model-catalog')
    },
    async pollStatus(shape: [number, number, number, number] | null) {
      tick += 1
      if (shape) {
        setStatus(...shape)
      } else {
        status = null
      }
      await poll('provider-status')
    },
    async save(provider: AgentProviderId) {
      act(() => {
        void hooks.catalog!.signInsSaved([provider])
        hooks.status!.credentialsSaved([provider])
      })
      ended(name(provider, 'list'), ...METHODS.map((method) => name(provider, method)))
      await settle()
    },
    async reopen() {
      act(() => show(false))
      ended(...said.keys(), ...waiting.keys())
      await settle()
      act(() => show(true))
      await settle()
    },
    expectRule(log: string) {
      const views = hooks.catalog!.viewsFor()
      const shown = new Map<string, string>()
      for (const provider of PROVIDERS) {
        const list = views[provider].refused
        if (list !== null) {
          shown.set(name(provider, 'list'), list)
        }
        for (const method of METHODS) {
          const problem = hooks.status!.checkProblem(provider, method)
          if (problem !== null) {
            shown.set(name(provider, method), problem)
          }
        }
      }
      expect(Object.fromEntries(shown), log).toEqual(Object.fromEntries(said))
    },
  }
}

async function run(seed: number, steps: number) {
  const random = generator(seed)

  const upTo = (count: number) => Math.floor(random() * count)

  const pick = <T,>(items: readonly T[]) => items[upTo(items.length)] as T

  const section = await harness()
  const log: string[] = []

  const EVENTS: [string, () => Promise<void>][] = [
    ...PROVIDERS.map((id): [string, () => Promise<void>] => [
      `read ${id}`,
      () => section.pressRead(id),
    ]),
    ...PROVIDERS.flatMap((id) =>
      METHODS.map((method): [string, () => Promise<void>] => [
        `check ${id} ${method}`,
        () => section.pressCheck(id, method),
      ]),
    ),
    ...PROVIDERS.map((id): [string, () => Promise<void>] => [`save ${id}`, () => section.save(id)]),
    ['close and open', () => section.reopen()],
  ]

  for (let step = 0; step < steps; step += 1) {
    const kind = random()
    const out = section.out()
    if (out.length > 0 && kind < 0.4) {
      const refused = random() < 0.75
      const index = upTo(out.length)
      log.push(`${refused ? 'refuse' : 'accept'} ${index}`)
      await section.answer(out[index]!, refused)
    } else if (kind < 0.55) {
      const list = pick([...LIST_KINDS, null])
      log.push(`list ${list ?? 'unread'}`)
      await section.pollList(list)
    } else if (kind < 0.7) {
      const shape = pick([true, true, true, false])
        ? ([upTo(CLAUDE.length), upTo(CODEX.length), upTo(KEYS.length), upTo(2)] satisfies number[])
        : null
      log.push(`status ${shape?.join('/') ?? 'unread'}`)
      await section.pollStatus(shape as [number, number, number, number] | null)
    } else {
      const [label, act] = pick(EVENTS)
      log.push(label)
      await act()
    }
    section.expectRule(`seed ${seed}: ${log.join(', ')}`)
  }
  cleanup()

  return steps
}

test('nothing a list or status read says ends a refusal', async () => {
  const section = await harness()
  for (const provider of PROVIDERS) {
    await section.pressRead(provider)
    for (const method of METHODS) {
      await section.pressCheck(provider, method)
    }
  }
  const out = section.out()
  expect(out).toHaveLength(6)
  for (const one of out) {
    await section.answer(one, true)
  }
  section.expectRule('refused')

  for (const kind of [...LIST_KINDS, null, ...LIST_KINDS]) {
    await section.pollList(kind)
    section.expectRule(`list ${kind}`)
  }
  for (let claude = 0; claude < CLAUDE.length; claude += 1) {
    for (let codex = 0; codex < CODEX.length; codex += 1) {
      const shape: [number, number, number, number] = [
        claude,
        codex,
        codex % KEYS.length,
        codex % 2,
      ]
      await section.pollStatus(shape)
      section.expectRule(`status ${shape.join('/')}`)
    }
  }
  await section.pollStatus(null)
  section.expectRule('status unread')
})

test('random presses, answers, reads, saves and closings keep the rule', async () => {
  const seeds = runs('frontend/refused-actions')
  const executed = executedTuples('frontend/refused-actions', 'default')
  try {
    for (let seed = 1; seed <= seeds; seed += 1) {
      executed.add(seed, await run(seed, 24))
    }
  } finally {
    executed.report()
  }
}, 120_000)
