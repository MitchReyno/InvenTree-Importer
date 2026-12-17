import { act, renderHook } from '@testing-library/react'
import { executedTuples, runs } from '@invimport/test-kit'
import { expect, test, vi } from 'vitest'
import type { AgentSettingsDto, AgentSettingsUpdateDto } from '@invimport/contracts'
import { IntakeRequestError } from '@invimport/contracts/client'
import { agentSettings } from '#/test/agent-settings'
import { agentSettingsServer } from '#/test/agent-settings-server'
import { holdId } from '#/test/credential-api'
import { credentialVm } from '#/test/credential-vm'
import type { BeforeLeave } from '#/navigation/useNavigationGuard'
import { changedElsewhere, draftFields, FIELD_KEYS, pageProblems } from './page-draft'
import { fieldValue, sameField } from './settings-fields'
import { useAgentsPage } from './useAgentsPage'

/*
 * Five rules, checked after every step of random sequences of edits, saves, lost answers, refusals,
 * other tabs' saves, pruned receipts, reloads, discards, leave prompts, and checked keys that are
 * used, replaced and run out:
 *
 * 1. Only evidence about one save changes what the page says of it. The page never says "saved" of
 *    a save the server didn't apply, never says "nothing changed" of one it did, and never starts
 *    a new save while an earlier one applied without the page having learned it.
 * 2. What the page shows describes the current draft: every mark is on a field still changed, and
 *    a save carries, for each field, the operator's own value or the one the server held.
 * 3. A held credential is the page's to release only once the draft has dropped it: the hold the
 *    draft names is never released, one dropped before any save named it always is, and "wasn't
 *    saved in time" is said only of a hold the draft still names.
 * 4. Save the rest is offered only for a page the server takes without the credential that ran
 *    out: the save it sends is never refused as an invalid page.
 * 5. Until another tab changes the key, the draft's key is never one "changed in both places":
 *    what this page's own saves put in use, settled or not, is accounted for.
 * 6. Once another tab has replaced or removed the key, and each of this page's saves of it has
 *    settled, the draft is marked exactly when saving it would overwrite what that tab did.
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
  // The agent VM has no Claude API key in use until a save adopts one, so a save that chooses
  // the method before then is refused.
  'providers.claude.authentication': ['subscription', 'api_key'],
} as const

const KEY = { provider: 'claude', authentication: 'api_key' } as const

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
  // The agent VM's credentials: the shared model, which cites the server code it follows.
  const vm = credentialVm({ inUse: { claude: { subscription: holdId(900) } } })
  const server = agentSettingsServer(
    agentSettings('7', claude, { stage_selections: { research: STEPS[1] } }),
    vm,
  )
  // The holds the operator used in the draft, and those whose hour the test ran out.
  const handed: string[] = []
  const ranOut = new Set<string>()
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
  let heldAt = 0
  // Saves the server answered, and those it refused outright: the page knows what each did.
  const answered = new Set<string>()
  const refused = new Set<string>()
  // The newest change another tab made to the key in use: when, and how many of this page's own
  // key changes had applied by then.
  let elsewhere: { at: number; ownApplied: number } | undefined
  // The key in use when the draft's key change was made.
  let draftOver: string | null = null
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
      answered.add(request.save_id)

      return answer
    } catch (caught) {
      if (caught instanceof DOMException) {
        late.push(request.save_id)
      }
      const problems = caught instanceof IntakeRequestError ? (caught.problems ?? []) : []
      if (
        caught instanceof IntakeRequestError &&
        ['revision_conflict', 'invalid_agent_settings'].includes(caught.code)
      ) {
        refused.add(request.save_id)
      }
      // Rule 4: Save the rest dropped the hold that ran out, so the rest must stand without it.
      if (fresh && lastAction === 'save the rest' && problems.length > 0) {
        broken.push(`Save the rest was refused: ${problems.map(({ code }) => code).join(', ')}`)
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
  const releaseCredential = vi.fn<(request: { hold_id: string }) => Promise<object>>(
    async ({ hold_id }) => {
      const state = vm.holdState(hold_id)
      if (state !== 'held' && state !== 'expired') {
        broken.push(`released a hold the server ${state ?? 'never had'}`)
      }

      return vm.release(hold_id)
    },
  )
  const client = {
    ...server.client,
    releaseCredential,
  } as unknown as Parameters<typeof useAgentsPage>[0]['client']
  const hook = renderHook(
    ({ loaded }: { loaded: AgentSettingsDto }) =>
      useAgentsPage({
        client,
        loaded,
        // As the page has it before it reads the agent VM: the server's check decides.
        presence: () => 'unknown',
        inPlace: (provider, method) => vm.inUse(provider, method) !== null,
        publish: (settings) => {
          queueMicrotask(() => act(() => hook.rerender({ loaded: settings })))
        },
        onSaved: () => {},
        onCredentialConflict: () => Promise.resolve(),
        onSavedAfterLeaving: () => undefined,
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
    const real = pageProblems(values, vm.facts.presence, ranOut).map((problem) => problem.key)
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
      expect(
        ['save', 'save the rest', 'try again', 'reload', 'answer'],
        `stale announcement; ${where}`,
      ).toContain(lastAction)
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
      const keyUsedSince = values.credentials.claude.api_key !== null && heldAt > frozenAt ? 1 : 0
      const sinceSent = [...mine].filter(([, edit]) => edit.at > frozenAt).length + keyUsedSince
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
    // Rule 3: the hold the draft names is kept, and one dropped unsent is released.
    const named = heldKey()
    const released = new Set(releaseCredential.mock.calls.map(([request]) => request.hold_id))
    const sentHolds = new Set(
      server.sent().map((request) => {
        const choice = request.credentials?.claude?.api_key

        return choice && 'hold_id' in choice ? choice.hold_id : undefined
      }),
    )
    if (named) {
      expect(released.has(named), `released the hold the draft names; ${where}`).toBe(false)
    }
    for (const id of handed) {
      if (id !== named && !sentHolds.has(id)) {
        expect(released.has(id), `a dropped hold was left held; ${where}`).toBe(true)
      }
    }
    const keyDraft = values.credentials.claude.api_key
    const keyInUse = vm.inUse('claude', 'api_key')
    const marked = changedElsewhere(keyDraft, keyInUse, page().ownVersions('claude', 'api_key'))
    if (elsewhere === undefined || elsewhere.ownApplied < ownKeySaves().applied) {
      // Rule 5.
      expect(marked, `its own save read as a change elsewhere; ${where}`).toBe(false)
    } else if (keyDraft && heldAt < elsewhere.at && ownKeySaves().inDoubt === 0) {
      // Rule 6: with every save of its own settled, the draft is marked when saving it would
      // overwrite what another tab put in use since. A key removed in both places overwrites
      // nothing, and neither does a draft over what is in use once more.
      const sameRemoval = keyDraft.kind === 'remove' && keyInUse === null
      const overwrites = keyInUse !== draftOver && !sameRemoval
      expect(marked, `a change elsewhere marked wrongly; ${where}`).toBe(overwrites)
    }
    if (status.kind === 'expired') {
      expect(status.key, `expired names another credential; ${where}`).toBe(
        'credentials.claude.api_key',
      )
      expect(named !== undefined && ranOut.has(named), `expired of a hold not held; ${where}`).toBe(
        true,
      )
    }
  }

  /** The hold the draft names for Claude's API key. */
  function heldKey() {
    const draft = page().values.credentials.claude.api_key

    return draft?.kind === 'hold' ? draft.hold.hold_id : undefined
  }

  /** This page's saves that named the key: those that applied, and those it can't know about. */
  function ownKeySaves() {
    const named = server.sent().filter((request) => request.credentials?.claude?.api_key)
    const ids = [...new Set(named.map((request) => request.save_id))]

    return {
      applied: ids.filter((id) => applied.has(id)).length,
      inDoubt: ids.filter((id) => !answered.has(id) && !refused.has(id)).length,
    }
  }

  /** The operator removes the Claude API key in use, as its dialog's Remove does. */
  function removeKey() {
    const inUse = vm.inUse('claude', 'api_key')
    if (inUse === null) {
      return
    }
    log.push('remove key')
    lastAction = 'edit'
    clock += 1
    heldAt = clock
    draftOver = inUse
    act(() => page().setCredential('claude', 'api_key', { kind: 'remove', seen: [inUse] }))
  }

  /** Another tab replaces the key in use with one it checked, or removes it, and saves. */
  function keyElsewhere() {
    const usesKey =
      server.saved.providers.claude.enabled &&
      server.saved.providers.claude.authentication === 'api_key'
    const remove = !usesKey && vm.inUse('claude', 'api_key') !== null && random() < 0.5
    let change: { remove: true } | { hold_id: string }
    if (remove) {
      change = { remove: true }
    } else {
      try {
        change = { hold_id: vm.check(KEY, `elsewhere-${clock}`, true, 3).hold_id }
      } catch {
        // Four keys already wait unsaved (`MAX_HELD_PER_KIND`).
        return
      }
    }
    log.push(remove ? 'other tab removes the key' : 'other tab replaces the key')
    clock += 1
    vm.apply({ credentials: { claude: { api_key: change } } })
    server.otherTab({})
    record()
    elsewhere = { at: clock, ownApplied: ownKeySaves().applied }
  }

  /** The operator checks a Claude API key in its dialog and uses it. */
  function takeKey() {
    let checked
    try {
      checked = vm.check(KEY, `check-${handed.length}`, true, 3)
    } catch {
      // Four keys already wait unsaved (`MAX_HELD_PER_KIND`): the dialog offers nothing to use.
      return
    }
    const { hold_id, checked_at, expires_at, model_count } = checked
    handed.push(hold_id)
    log.push(`use key ${handed.length}`)
    lastAction = 'edit'
    clock += 1
    heldAt = clock
    draftOver = vm.inUse('claude', 'api_key')
    act(() =>
      page().setCredential('claude', 'api_key', {
        kind: 'hold',
        hold: { hold_id, checked_at, expires_at, model_count },
        // As the card records it: the version in use when the key is used.
        seen: [draftOver],
      }),
    )
  }

  /** A fresh key setup: Claude signs in by API key, with only the checked key behind it. */
  function keyOnly() {
    edit('providers.claude.authentication', 'api_key')
    takeKey()
  }

  /** The hour of the hold the draft names runs out on the server. */
  function runOut() {
    const named = heldKey()
    if (named) {
      log.push('hold runs out')
      ranOut.add(named)
      vm.expire(named)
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

  async function press(action: 'save' | 'save the rest' | 'try again' | 'reload' | 'discard') {
    const sends = action === 'save' || action === 'save the rest' || action === 'try again'
    const how = sends ? ` (${arrange()})` : ''
    log.push(action + how)
    lastAction = action
    const sentBefore = seen.length
    const status = page().status.kind
    act(() => {
      if (action === 'save') {
        page().save()
      } else if (action === 'save the rest') {
        page().saveRest()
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

  /**
   * Once nothing is out, a value that is what is saved is no edit, whether it was set back
   * during a save or a conflict read newer settings that hold it: the field then follows newer
   * settings. Any other value set back during a save is an edit.
   */
  function resolveSoft() {
    if (page().unsettled) {
      return
    }
    for (const [key, own] of mine) {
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

  /** A removal is drafted and saved after another tab's change, which the save may conflict with. */
  async function removalAfterOtherTab() {
    if (page().unsettled || page().status.kind !== 'idle') {
      return
    }
    removeKey()
    otherTab()
    if (page().changes.length > 0) {
      await press('save')
    }
  }

  let reached = 0
  try {
    for (let step = 0; step < steps; step += 1) {
      reached = step + 1
      const { status, changes, unsettled } = page()
      const offered: (() => Promise<unknown> | void)[] = [
        edit,
        edit,
        otherTab,
        commitLate,
        takeKey,
        keyOnly,
        removeKey,
        keyElsewhere,
        keyElsewhere,
        removalAfterOtherTab,
        runOut,
        runOut,
      ]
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
        if (status.kind === 'expired' && status.canSaveRest) {
          // The bar offers it rarely, so it is taken most times it is there.
          offered.push(...Array.from({ length: 8 }, () => () => press('save the rest')))
        }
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
