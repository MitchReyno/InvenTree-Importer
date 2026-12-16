import { act, renderHook } from '@testing-library/react'
import { executedTuples, runs } from '@invimport/test-kit'
import { expect, test, vi } from 'vitest'
import type {
  AgentSettingsDto,
  AgentSettingsUpdateDto,
  CredentialFacts,
} from '@invimport/contracts'
import { IntakeRequestError } from '@invimport/contracts/client'
import { agentSettings } from '#/test/agent-settings'
import { agentSettingsServer } from '#/test/agent-settings-server'
import type { BeforeLeave } from '#/navigation/useNavigationGuard'
import { draftFields, FIELD_KEYS, pageProblems } from './page-draft'
import { fieldValue, sameField } from './settings-fields'
import { useAgentsPage } from './useAgentsPage'

/*
 * Two rules, checked after every step of random sequences of edits, saves, lost answers, refusals,
 * other tabs' saves, pruned receipts, reloads, discards and leave prompts:
 *
 * 1. Only evidence about one save changes what the page says of it. The page never says "saved" of
 *    a save the server didn't apply, never says "nothing changed" of one it did, and never starts
 *    a new save while an earlier one applied without the page having learned it.
 * 2. What the page shows describes the current draft: every mark is on a field still changed, and
 *    a save carries, for each field, the operator's own value or the one the server held.
 */

const claude = { provider: 'claude', authentication: 'subscription', model: 'opus' } as const

// PostgreSQL's jsonb answers a step's keys in its own order, which is not the page's.
const STEPS = [
  undefined,
  { model: 'opus', provider: 'claude' },
  { model: 'opus', effort: 'high', provider: 'claude' },
] as const

const EDITS = {
  session_concurrency: [1, 2, 3, 4, 5],
  auto_tags_default: [true, false],
  new_batch_instructions: ['', 'Datasheets first.', 'Count twice.'],
  // The agent VM holds no Claude API key, so a save that chooses it is refused.
  'providers.claude.authentication': ['subscription', 'api_key'],
} as const

const PRESENCE: CredentialFacts['presence'] = (_provider, method) =>
  method === 'api_key' ? 'missing' : 'present'

type Edited = keyof typeof EDITS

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

function fieldsOf({ revision: _revision, ...fields }: AgentSettingsDto) {
  return fields
}

async function run(seed: number, steps: number) {
  const random = generator(seed)

  const pick = <T>(items: readonly T[]) => items[Math.floor(random() * items.length)] as T

  const log: string[] = []
  const server = agentSettingsServer(
    agentSettings('7', claude, { stage_selections: { research: STEPS[1] } }),
  )
  // What the server held at each revision, to check what a save was built on.
  server.credentials({ presence: PRESENCE })
  const history = new Map<string, AgentSettingsDto>([[server.saved.revision, server.saved]])

  const record = () => history.set(server.saved.revision, server.saved)

  // Saves the server applied, and those the page was told of by an answer, a replay or a read.
  const applied = new Set<string>()
  const learned = new Set<string>()
  const seen: string[] = []
  // The operator's own unsaved value of each field they edited.
  // `soft` is a value set back to what was saved while a save was out: whether it is an edit
  // depends on how that save settles, so the settings' own value is as good.
  const mine = new Map<Edited, { value: unknown; at: number; soft?: boolean }>()
  let frozenAt = 0
  let clock = 0
  let lastAction = ''
  // What a request broke, noted where it was seen and asserted outside the client the hook calls.
  const broken: string[] = []
  // Saves the browser gave up on, which the server may still apply.
  const late: string[] = []

  const inner = server.client.saveSettings.getMockImplementation()!
  server.client.saveSettings.mockImplementation(async (request: AgentSettingsUpdateDto) => {
    const fresh = !seen.includes(request.save_id)
    if (fresh) {
      // Rule 1: no new save while an earlier one applied without the page knowing.
      if (seen.some((earlier) => applied.has(earlier) && !learned.has(earlier))) {
        broken.push('new save over one that applied unknown to the page')
      }
      // Rule 2: each field is the operator's own value, or else what the server held then.
      const base = history.get(request.expected_revision)
      if (!base) {
        broken.push('save built on a revision the server never held')
      }
      for (const key of base ? FIELD_KEYS : []) {
        const own = mine.get(key as Edited)
        const carried =
          own && JSON.stringify(own.value) === JSON.stringify(fieldValue(request, key))
        const asHeld = sameField(request, fieldsOf(base!), key)
        const ok = own ? carried || (own.soft === true && asHeld) : asHeld
        if (!ok) {
          broken.push(`save carries a value nobody set for ${key}`)
        }
      }
      seen.push(request.save_id)
      frozenAt = clock
    }
    const before = server.saved
    try {
      const answer = await inner(request)
      learned.add(request.save_id)

      return answer
    } catch (caught) {
      if (caught instanceof DOMException) {
        late.push(request.save_id)
      }
      throw caught
    } finally {
      if (server.saved !== before) {
        applied.add(request.save_id)
        record()
      }
    }
  })

  let leave: BeforeLeave | undefined
  let dirty = false
  const client = {
    ...server.client,
    releaseCredential: vi.fn(async () => ({})),
  } as unknown as Parameters<typeof useAgentsPage>[0]['client']
  const hook = renderHook(
    ({ loaded }: { loaded: AgentSettingsDto }) =>
      useAgentsPage({
        client,
        loaded,
        // As the page has it before it reads the agent VM: the server's check decides.
        presence: () => 'unknown',
        publish: (settings) => {
          queueMicrotask(() => act(() => hook.rerender({ loaded: settings })))
        },
        onSaved: () => {},
        onDirtyChange: (value, beforeLeave) => {
          dirty = value
          leave = beforeLeave
        },
      }),
    { initialProps: { loaded: server.saved } },
  )

  const page = () => hook.result.current

  const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)))

  function forget(request: AgentSettingsUpdateDto, since = Infinity) {
    for (const [key, own] of mine) {
      if (
        own.at <= since &&
        JSON.stringify(own.value) === JSON.stringify(fieldValue(request, key))
      ) {
        mine.delete(key)
      }
    }
  }

  function check() {
    const { status, changes, both, announced, unsettled, leaving, problems, values } = page()
    const where = `seed ${seed} after: ${log.join(' → ')}`
    const changed = new Set(changes.map((change) => change.key))
    const last = seen.at(-1)
    const unknown = last !== undefined && applied.has(last) && !learned.has(last)
    expect(broken, where).toEqual([])
    // Rule 2: every problem shown is a problem of the draft as it is now.
    const real = pageProblems(values, PRESENCE).map((problem) => problem.key)
    expect(
      problems.filter((problem) => !real.includes(problem.key)),
      `stale problem; ${where}`,
    ).toEqual([])
    // Rule 2: marks and the conflict message describe fields still changed.
    expect(
      both.every((key) => changed.has(key)),
      `stale conflict mark; ${where}`,
    ).toBe(true)
    expect(status.kind === 'conflict' && changes.length === 0, `empty conflict; ${where}`).toBe(
      false,
    )
    expect(dirty, `guard out of step; ${where}`).toBe(changes.length > 0 || unsettled)
    // Rule 1: what is said of the last save is what the server did with it.
    if (announced) {
      expect(last !== undefined && applied.has(last), `announced unapplied; ${where}`).toBe(true)
      expect(['save', 'try again', 'reload', 'answer'], `stale announcement; ${where}`).toContain(
        lastAction,
      )
    }
    if (status.kind === 'failed') {
      expect(unknown, `said nothing changed of an applied save; ${where}`).toBe(false)
    }
    if (status.kind === 'idle' && !unsettled) {
      expect(unknown, `settled over an unknown save; ${where}`).toBe(false)
    }
    if (leaving) {
      expect(dirty, `prompt over nothing to lose; ${where}`).toBe(true)
    }
    if (status.kind === 'savedUnread') {
      // Rule 1: a save known to have applied leaves none of its own edits marked unsaved.
      const sinceSent = [...mine].filter(([, edit]) => edit.at > frozenAt).length
      expect(changes.length, `applied edits marked unsaved; ${where}`).toBeLessThanOrEqual(
        sinceSent,
      )
    }
    // An edit is the operator's until a save of it is confirmed, Reload reads past it, or Discard.
    const draft = draftFields(values)
    for (const [key, own] of mine) {
      expect(JSON.stringify(fieldValue(draft, key)), `edit to ${key} lost; ${where}`).toBe(
        JSON.stringify(own.value),
      )
    }
    if (changes.length === 0 && !unsettled) {
      // Rule 2: with no change and no save out, nothing is left to report.
      expect(status.kind, `bar outlives the draft; ${where}`).toBe('idle')
      expect(problems, `marks outlive the draft; ${where}`).toEqual([])
    }
    if (leaving?.sent === 'none') {
      expect(unknown, `prompt offers to discard a sent save; ${where}`).toBe(false)
      expect(leaving.count, `prompt discards nothing; ${where}`).toBeGreaterThan(0)
    }
  }

  function edit(key = pick(Object.keys(EDITS) as Edited[]), value = pick<unknown>(EDITS[key])) {
    log.push(`edit ${key}=${JSON.stringify(value)}`)
    lastAction = 'edit'
    clock += 1
    // Setting a field to what is saved is no edit: the field then follows newer settings.
    const asSaved = JSON.stringify(fieldValue(page().saved, key)) === JSON.stringify(value)
    const held = JSON.stringify(fieldValue(draftFields(page().values), key))
    const out = page().unsettled ? server.sent().at(-1) : undefined
    // Back to what is saved, and to what the save that is out carries: no edit either way.
    const asSent = !out || JSON.stringify(fieldValue(out, key)) === JSON.stringify(value)
    if (asSaved && asSent) {
      mine.delete(key)
    } else if (out && asSent) {
      // Back to what the save that is out carries: that save's edit again, not a later one.
      // TODO(#964): the page tells edits by value, so the model does too.
      mine.set(key, { value, at: frozenAt })
    } else if (held !== JSON.stringify(value)) {
      // Setting the value it already has is no new edit.
      mine.set(key, { value, at: clock, soft: asSaved })
    }
    act(() => {
      page().form.setValue(key as never, value as never, { shouldDirty: true })
      page().edited()
    })
  }

  /** A save the browser gave up on reaches the server after all. */
  function commitLate() {
    const id = late.shift()
    if (!id) {
      return
    }
    log.push('late save lands')
    const before = server.saved
    try {
      server.commitLate()
    } catch {
      // Refused by then: it applied nothing.
    }
    if (server.saved !== before) {
      applied.add(id)
      record()
    }
  }

  /** While a save is out, a field it carries is set back, and another tab then changes it. */
  function setBack() {
    const key = (['session_concurrency', 'auto_tags_default'] as const).find(
      (name) =>
        mine.has(name) &&
        JSON.stringify(mine.get(name)!.value) !== JSON.stringify(fieldValue(page().saved, name)),
    )
    if (!key || !page().unsettled) {
      return
    }
    const saved = fieldValue(page().saved, key)
    edit(key, saved)
    const theirs = EDITS[key].find((value) => value !== saved && value !== mine.get(key)?.value)
    if (theirs !== undefined) {
      log.push(`other tab ${JSON.stringify({ [key]: theirs })}`)
      server.otherTab({ [key]: theirs })
      record()
    }
  }

  function otherTab() {
    const key = pick(['session_concurrency', 'auto_tags_default', 'step'] as const)
    const change =
      key === 'step'
        ? { stage_selections: pick(STEPS.map((step) => (step ? { research: step } : {}))) }
        : { [key]: pick<unknown>(EDITS[key]) }
    log.push(`other tab ${JSON.stringify(change)}`)
    server.otherTab(change)
    record()
  }

  /** How the next save is answered, as the operator's network and server would. */
  function arrange() {
    const how = pick([
      'answer',
      'answer',
      'lost-before-commit',
      'lost-after-commit',
      'late-commit',
      'denied',
    ])
    if (how === 'denied') {
      // The `onRequest` hook in intake-server/src/api/server.ts refuses before the route's handler.
      server.client.saveSettings.mockImplementationOnce(async (request) => {
        if (!seen.includes(request.save_id)) {
          seen.push(request.save_id)
          frozenAt = clock
        }
        throw new IntakeRequestError(403, 'access_denied')
      })
    } else if (how !== 'answer') {
      server.deliver(how as 'lost-before-commit')
    }
    if (random() < 0.15) {
      server.client.settings.mockRejectedValueOnce(new TypeError('network_failed'))

      return `${how}, next read fails`
    }

    return how
  }

  async function press(action: 'save' | 'try again' | 'reload' | 'discard') {
    const how = action === 'save' || action === 'try again' ? ` (${arrange()})` : ''
    log.push(action + how)
    lastAction = action
    const sentBefore = seen.length
    const status = page().status.kind
    act(() => {
      if (action === 'save') {
        page().save()
      } else if (action === 'try again') {
        page().tryAgain()
      } else if (action === 'reload') {
        page().reload()
      } else {
        page().discard()
      }
    })
    if (action === 'save' && random() < 0.3 && page().busy) {
      // An edit lands before the answer does.
      edit()
      lastAction = 'save'
    }
    // The operator follows a link while the save is on its way, and the prompt waits.
    const asked = how && leave && random() < 0.25 ? leave() : undefined
    await settle()
    await settle()
    if (asked) {
      log.push('asked to leave meanwhile')
      if (!page().leaving) {
        // Everything was saved, so the prompt let the navigation go.
        await expect(asked).resolves.toBe(true)
        expect(dirty, `left with unsaved work; seed ${seed}: ${log.join(' → ')}`).toBe(false)
      } else {
        check()
        act(() => page().leaving?.answer(false))
        await expect(asked).resolves.toBe('stay')
      }
    }
    const request = server.sent().at(-1)
    if (action === 'discard') {
      mine.clear()
    } else if (action === 'reload' && page().status.kind !== status) {
      // The read shows what is saved; edits made before the save was sent are not kept.
      for (const id of seen) {
        learned.add(id)
      }
      for (const [key, own] of mine) {
        if (own.at <= frozenAt) {
          mine.delete(key)
        }
      }
    } else if (request && learned.has(request.save_id) && (sentBefore < seen.length || how)) {
      forget(request, frozenAt)
    }
    resolveSoft()
    check()
  }

  /** Once nothing is out, a value set back during a save is an edit unless it is what is saved. */
  function resolveSoft() {
    if (page().unsettled) {
      return
    }
    for (const [key, own] of mine) {
      if (!own.soft) {
        continue
      }
      if (JSON.stringify(fieldValue(page().saved, key)) === JSON.stringify(own.value)) {
        mine.delete(key)
      } else {
        own.soft = false
      }
    }
  }

  async function askToLeave() {
    if (!leave) {
      return false
    }
    const answer = leave()
    await settle()
    check()
    const go = random() < 0.3
    log.push(go ? 'leave' : 'keep editing')
    act(() => page().leaving?.answer(go))
    await expect(answer).resolves.toBe(go ? true : 'stay')

    return go
  }

  let reached = 0
  try {
    for (let step = 0; step < steps; step += 1) {
      reached = step + 1
      const { status, changes, unsettled } = page()
      const offered: (() => Promise<unknown> | void)[] = [edit, edit, otherTab, commitLate]
      if (status.kind === 'unconfirmed') {
        offered.push(
          setBack,
          setBack,
          () => press('try again'),
          () => press('try again'),
        )
      } else if (status.kind === 'unprovable' || status.kind === 'savedUnread') {
        offered.push(
          () => press('reload'),
          () => press('reload'),
        )
      } else if (status.kind === 'failed') {
        offered.push(
          () => press('try again'),
          () => press('discard'),
        )
      } else if (changes.length > 0 && !unsettled) {
        offered.push(
          () => press('save'),
          () => press('save'),
          () => press('discard'),
        )
      }
      if (random() < 0.1) {
        log.push('prune')
        server.prune()
      }
      if (random() < 0.12 && (await askToLeave())) {
        break
      }
      await pick(offered)()
      await settle()
      check()
    }
  } catch (caught) {
    throw new Error(`seed ${seed}: ${log.join(' → ')}`, { cause: caught })
  } finally {
    hook.unmount()
  }

  return reached
}

test('random sequences of edits, saves, lost answers, refusals and other tabs keep both rules', async () => {
  const seeds = runs('frontend/agents-page')
  const executed = executedTuples('frontend/agents-page', 'default')
  try {
    for (let seed = 1; seed <= seeds; seed += 1) {
      executed.add(seed, await run(seed, 14))
    }
  } finally {
    executed.report()
  }
}, 300_000)
