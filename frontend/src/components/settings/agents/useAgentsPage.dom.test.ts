import { act, renderHook } from '@testing-library/react'
import { executedTuples, fullCorpus, runs } from '@invimport/test-kit'
import { expect, test, vi } from 'vitest'
import type { AgentSettingsDto, AgentSettingsUpdateDto } from '@invimport/contracts'
import { IntakeRequestError } from '@invimport/contracts/client'
import { agentSettings } from '#/test/agent-settings'
import { agentSettingsServer } from '#/test/agent-settings-server'
import { holdId } from '#/test/credential-api'
import { credentialVm } from '#/test/credential-vm'
import { deferred } from '#/test/deferred'
import type { BeforeLeave } from '#/navigation/useNavigationGuard'
import { credentialButton, removable } from './credential-view'
import { credentialKey, draftFields, FIELD_KEYS, METHODS, pageProblems } from './page-draft'
import { PROVIDERS } from './provider-form'
import { fieldValue, sameField } from './settings-fields'
import { useAgentsPage } from './useAgentsPage'

/*
 * Nine rules, checked after every step of random sequences of edits, saves, lost answers, refusals,
 * other tabs' saves, the notices of them, pruned receipts, reloads, discards, leave prompts, and
 * checked keys that are used, replaced and run out:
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
 * 5. The page says its settings changed elsewhere only when another tab saved, never of its own
 *    saves, and sends no new save while it says so.
 * 6. A draft another tab saved under says so once the page has been told, with no save unsettled.
 * 7. One view of each credential: the Save bar counts a credential change exactly when its card
 *    shows one pending, and the leave prompt names no other. Every pending change can be taken
 *    back with the page's other edits kept.
 * 8. No hold is released twice.
 * 9. A status counts only when it and the settings shown are both at least as new as the newest
 *    revision the page knows of, which the page reports as it learns them: from a save's answer, and from a refusal for the
 *    revision. With an older status, a failed read or none, the key's presence is unknown, its
 *    button waits and no removal is offered. A status new enough is shown as it is. Status reads
 *    are stamped when sent, and land late or fail.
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
/** One status answer: whether Claude's key is in use, and the settings revision it is as new as. */
type StatusAnswer = { revision: string; key: boolean }

// The ways the page comes to say its settings changed elsewhere, and its way out, as reached.
const reach = {
  sawNotice: false,
  sawRefusedSave: false,
  sawReload: false,
  sawUndo: false,
  sawButtonWait: false,
  sawStatusFail: false,
  sawStatusBehind: false,
  sawLateStatus: false,
  sawRevisionRefusal: false,
  sawSentNotUndoable: false,
  sawUndoRestore: false,
}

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
  // The settings the page's shared read shows: the newest it was told of.
  let shown = server.saved
  // Whether another tab has saved, and whether it saved under a draft still unsaved since.
  let foreign = false
  let staleDraft = false
  // Whether the page said so as the last action was taken.
  let saidElsewhere = false
  let clock = 0
  let lastAction = ''

  // The agent VM's status as `useProviderStatus` hands it to the page. Each answer carries the
  // settings revision the server read before the credentials in use
  // (intake-server/src/agents/credentials/credential-status.service.ts `credentialStatus`), so a
  // read sent before a save can land after it, with the older stamp.
  const statusNow = (): StatusAnswer => ({
    revision: server.saved.revision,
    key: vm.inUse('claude', 'api_key') !== null,
  })

  let landed: StatusAnswer | undefined = statusNow()
  let statusFailed = false
  // The read sent and not yet answered: a newer one replaces it, as a refetch cancels the last.
  let statusOut: StatusAnswer | null = null
  // The newest revision a save's answer gave the page.
  let answered = '0'
  // The newest revision the page reported, and the newest a save was refused for expecting.
  let raised = '0'
  let refusedAt = '0'

  /**
   * As `useProviderStatus` decides it: the status counts only when stamped at least as new as
   * the settings shown and every revision the page reported.
   */
  function statusCurrent() {
    // The settings shown must be as new as every revision reported, and the status as new as both.
    const settingsCurrent = BigInt(shown.revision) >= BigInt(raised)

    return (
      settingsCurrent && landed !== undefined && BigInt(landed.revision) >= BigInt(shown.revision)
    )
  }

  // The key change the unsettled save carries, as its request named it.
  let sentKey: { hold_id: string } | { remove: true } | null = null
  // What a request broke, noted where it was seen and asserted outside the client the hook calls.
  const broken: string[] = []
  // Saves the browser gave up on, which the server may still apply.
  const late: string[] = []

  /** Each credential's presence in the agent VM, as it stands now. */
  function credentialsNow(): typeof vm.facts.presence {
    const now = new Map<string, ReturnType<typeof vm.facts.presence>>()
    for (const provider of PROVIDERS) {
      for (const method of METHODS) {
        now.set(`${provider}.${method}`, vm.facts.presence(provider, method))
      }
    }

    return (provider, method) => now.get(`${provider}.${method}`) ?? 'unknown'
  }

  // The presence the server last judged a save of this page by.
  let judged = credentialsNow()

  const inner = server.client.saveSettings.getMockImplementation()!
  server.client.saveSettings.mockImplementation(async (request: AgentSettingsUpdateDto) => {
    const fresh = !seen.includes(request.save_id)
    if (fresh) {
      // Rule 1: no new save while an earlier one applied without the page knowing.
      if (seen.some((earlier) => applied.has(earlier) && !learned.has(earlier))) {
        broken.push('new save over one that applied unknown to the page')
      }
      // Rule 5: nothing is saved over a change elsewhere.
      if (saidElsewhere) {
        broken.push('new save while the page said its settings changed elsewhere')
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
      sentKey = request.credentials?.claude?.api_key ?? null
      frozenAt = clock
    }
    const before = server.saved
    // What the server reads as it answers; another tab may change it before the page hears more.
    judged = credentialsNow()
    try {
      const answer = await inner(request)
      learned.add(request.save_id)
      if (BigInt(answer.revision) > BigInt(answered)) {
        answered = answer.revision
      }

      return answer
    } catch (caught) {
      if (caught instanceof DOMException) {
        late.push(request.save_id)
      }
      if (caught instanceof IntakeRequestError && caught.code === 'revision_conflict') {
        reach.sawRevisionRefusal = true
        refusedAt = request.expected_revision
        // Refused for its revision, the save never applied: a value set back, while it was out,
        // to what was saved is no edit, whatever the newer settings then hold
        // (`afterConflict` in `useAgentsPage.ts` judges the draft before it reads them).
        for (const [key, own] of mine) {
          if (own.soft) {
            mine.delete(key)
          }
        }
      }
      const problems = caught instanceof IntakeRequestError ? (caught.problems ?? []) : []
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
        credentialStatus: {
          failed: statusFailed,
          inPlace: (provider, method) => {
            if (provider !== 'claude' || method !== 'api_key') {
              return vm.inUse(provider, method) !== null
            }

            return statusCurrent() ? landed?.key : undefined
          },
        },
        // As `useProviderStatus.settingsAt`: the revision needed only grows.
        onRevisionKnown: (revision) => {
          if (BigInt(revision) > BigInt(raised)) {
            raised = revision
          }
        },
        publish: (settings) => {
          queueMicrotask(() => act(() => show(settings)))
        },
        // As `AgentsSection.readAfterSave`: a save that changed a credential starts a fresh read.
        onSaved: (changes) => {
          if (changes.includes('credentials.claude.api_key')) {
            statusOut = statusNow()
          }
        },
        onNewerSettings: () => undefined,
        // As `AgentsSection` passes it: what the page reported, as of this render.
        knownRevision: raised,
        onDirtyChange: (value, beforeLeave) => {
          dirty = value
          leave = beforeLeave
        },
      }),
    { initialProps: { loaded: server.saved } },
  )

  const page = () => hook.result.current

  /** The shared read takes settings it is given, and never goes back to older ones. */
  function show(settings: AgentSettingsDto) {
    if (BigInt(settings.revision) > BigInt(shown.revision)) {
      shown = settings
    }
    hook.rerender({ loaded: shown })
  }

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

  const KEY_SUBJECT = { provider: 'claude', method: 'api_key', host: false } as const

  /** Rule 7: every part of the page shows one view of each credential. */
  function checkCredentials(where: string) {
    const { changes, leaving, credential } = page()
    for (const provider of PROVIDERS) {
      for (const method of METHODS) {
        const key = credentialKey(provider, method)
        const pending = credential(provider, method).pending !== 'none'
        expect(
          changes.some((change) => change.key === key),
          `Save bar and card disagree on ${key}; ${where}`,
        ).toBe(pending)
        if (leaving?.dropped.includes(key)) {
          expect(pending, `leave prompt names ${key}, which no card shows; ${where}`).toBe(true)
        }
      }
    }
    const view = credential('claude', 'api_key')
    const button = credentialButton(view, KEY_SUBJECT)
    // Rule 9.
    // What the page has been told: the settings shown, a save's answer, or past a refusal.
    const told = [
      shown.revision,
      answered,
      refusedAt === '0' ? '0' : String(BigInt(refusedAt) + 1n),
    ]
    const known = told.reduce((most, one) => (BigInt(one) > BigInt(most) ? one : most))
    // The pair rule: the settings shown and the status are both as new as what is known.
    const current =
      shown.revision === known && landed !== undefined && BigInt(landed.revision) >= BigInt(known)
    if (current && landed) {
      expect(view.inPlace, `differs from the status read; ${where}`).toBe(landed.key ? 'yes' : 'no')
    } else {
      reach.sawButtonWait = true
      reach.sawStatusBehind ||= landed !== undefined
      expect(view.inPlace, `uses a status older than its settings; ${where}`).toBe('unknown')
      expect(button.does, `the button acts on an unknown credential; ${where}`).toBe('wait')
      expect(removable(view), `removal offered for an unknown credential; ${where}`).toBe(false)
    }
    // A save refused for its revision proves the server is past it: the page says so.
    expect(
      refusedAt === '0' || BigInt(raised) > BigInt(refusedAt),
      `a revision refusal left the needed revision at ${raised}; ${where}`,
    ).toBe(true)
    // A change the unsettled save carries may already be saved: it can't be taken back.
    const draft = page().values.credentials.claude.api_key
    const carried =
      sentKey !== null &&
      draft !== null &&
      ('remove' in sentKey
        ? draft.kind === 'remove'
        : draft.kind === 'hold' && draft.hold.hold_id === sentKey.hold_id)
    if (page().unsettled && page().status.kind !== 'savedUnread' && carried) {
      reach.sawSentNotUndoable = true
      expect(view.undoable, `Undo offered for a change a sent save carries; ${where}`).toBe(false)
    }
  }

  function check() {
    // The status model's values reach the page at its next render.
    hook.rerender({ loaded: shown })
    const { status, changes, announced, unsettled, leaving, problems, values } = page()
    const where = `seed ${seed} after: ${log.join(' → ')}`
    checkCredentials(where)
    const last = seen.at(-1)
    const unknown = last !== undefined && applied.has(last) && !learned.has(last)
    expect(broken, where).toEqual([])
    // Rule 2: every problem shown is a problem of the draft as it is now.
    // A refusal stands as the server judged it until the page hears of a change elsewhere.
    const real = [
      ...pageProblems(values, vm.facts.presence, ranOut),
      ...pageProblems(values, judged, ranOut),
    ].map((problem) => problem.key)
    expect(
      problems.filter((problem) => !real.includes(problem.key)),
      `stale problem; ${where}`,
    ).toEqual([])
    // Rule 5: its own saves are never a change elsewhere, and the message is about a draft.
    if (page().changedElsewhere) {
      reach.sawNotice ||= lastAction === 'notice'
      reach.sawRefusedSave ||= lastAction === 'save'
      expect(foreign, `its own save read as a change elsewhere; ${where}`).toBe(true)
      expect(changes.length > 0 && !unsettled, `changed elsewhere with no draft; ${where}`).toBe(
        true,
      )
    }
    if (changes.length === 0) {
      staleDraft = false
    }
    // Rule 6: told of another tab's save under its draft, the page says so.
    if (staleDraft && !unsettled && shown === server.saved) {
      expect(page().changedElsewhere, `a change elsewhere not said; ${where}`).toBe(true)
    }
    expect(dirty, `guard out of step; ${where}`).toBe(changes.length > 0 || unsettled)
    // Rule 1: what is said of the last save is what the server did with it.
    if (announced) {
      expect(last !== undefined && applied.has(last), `announced unapplied; ${where}`).toBe(true)
      expect(
        ['save', 'save the rest', 'try again', 'reload', 'answer', 'notice'],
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
    // Rule 8.
    expect(releaseCredential.mock.calls.length, `a hold released twice; ${where}`).toBe(
      released.size,
    )
    for (const id of handed) {
      if (id !== named && !sentHolds.has(id)) {
        expect(released.has(id), `a dropped hold was left held; ${where}`).toBe(true)
      }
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

  /** Whether the card's button opens the key's dialog now. */
  function dialogOpens() {
    return credentialButton(page().credential('claude', 'api_key'), KEY_SUBJECT).does === 'open'
  }

  /** A status read is sent: it will answer with what the server holds now. */
  function sendStatus() {
    log.push('status read sent')
    statusOut = statusNow()
  }

  /** The read that is out lands or fails; with none out, a poll is sent and answers at once. */
  function readStatus(lands = random() < 0.8) {
    const answer = statusOut ?? statusNow()
    statusOut = null
    log.push(lands ? `status read of revision ${answer.revision}` : 'status read fails')
    reach.sawStatusFail ||= !lands
    reach.sawLateStatus ||= lands && BigInt(answer.revision) < BigInt(server.saved.revision)
    landed = lands ? answer : undefined
    statusFailed = !lands
    act(() => hook.rerender({ loaded: shown }))
  }

  /** The operator takes back the key change its card shows pending, as the card's Undo does. */
  function undoKey() {
    const before = page()
    if (!before.credential('claude', 'api_key').undoable) {
      return
    }
    const others = before.changes
      .map((change) => change.key)
      .filter((key) => key !== 'credentials.claude.api_key')
    log.push('undo key')
    reach.sawUndo = true
    lastAction = 'edit'
    clock += 1
    // Under a save of unknown outcome, Undo goes back to the key change that save carries.
    const unsettled = before.unsettled && before.status.kind !== 'savedUnread'
    const carried = unsettled ? sentKey : null
    act(() => page().undoCredential('claude', 'api_key'))
    const where = `seed ${seed} after: ${log.join(' → ')}`
    const after = page().values.credentials.claude.api_key
    const restored =
      carried === null
        ? after === null
        : 'remove' in carried
          ? after?.kind === 'remove'
          : after?.kind === 'hold' && after.hold.hold_id === carried.hold_id
    reach.sawUndoRestore ||= carried !== null
    expect(
      restored,
      `Undo left ${JSON.stringify(after)}, not what the save carries; ${where}`,
    ).toBe(true)
    // The restored change counts as unsaved again; nothing else moves.
    expect(
      page()
        .changes.map((change) => change.key)
        .filter((key) => key !== 'credentials.claude.api_key'),
      `Undo dropped another edit; ${where}`,
    ).toEqual(others)
  }

  /** The operator removes the Claude API key in use, as its dialog's Remove does. */
  function removeKey() {
    const inUse = vm.inUse('claude', 'api_key')
    if (inUse === null || !dialogOpens() || !removable(page().credential('claude', 'api_key'))) {
      return
    }
    log.push('remove key')
    lastAction = 'edit'
    clock += 1
    heldAt = clock
    act(() => page().setCredential('claude', 'api_key', { kind: 'remove' }))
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
    savedElsewhere({})
  }

  /** The operator checks a Claude API key in its dialog and uses it. */
  function takeKey() {
    if (!dialogOpens()) {
      return
    }
    let checked
    try {
      checked = vm.check(KEY, `check-${handed.length}`, true, 3)
    } catch {
      // Four keys already wait unsaved (`MAX_HELD_PER_KIND`): the dialog offers nothing to use.
      return
    }
    const { hold_id, checked_at, expires_at, model_count, models } = checked
    handed.push(hold_id)
    log.push(`use key ${handed.length}`)
    lastAction = 'edit'
    clock += 1
    heldAt = clock
    act(() =>
      page().setCredential('claude', 'api_key', {
        kind: 'hold',
        hold: { hold_id, checked_at, expires_at, model_count, models },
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
      savedElsewhere({ [key]: theirs })
    }
  }

  /** While a save is out, the operator makes a new edit and another tab then saves. */
  function editThenOtherTab() {
    const out = server.sent().at(-1)
    if (!out || !page().unsettled) {
      return
    }
    const value = EDITS.new_batch_instructions.find(
      (text) => text !== fieldValue(out, 'new_batch_instructions'),
    )
    edit('new_batch_instructions', value)
    otherTab()
  }

  function otherTab() {
    const key = pick(['session_concurrency', 'auto_tags_default', 'step'] as const)
    const change =
      key === 'step'
        ? { stage_selections: pick(STEPS.map((step) => (step ? { research: step } : {}))) }
        : { [key]: pick<unknown>(EDITS[key]) }
    log.push(`other tab ${JSON.stringify(change)}`)
    savedElsewhere(change)
  }

  /** Another tab's save, which this page hears of only by a notice or a refused save. */
  function savedElsewhere(change: Parameters<typeof server.otherTab>[0]) {
    server.otherTab(change)
    record()
    foreign = true
    if (page().changes.length > 0 && !page().unsettled) {
      staleDraft = true
    }
  }

  /** The live socket's notice lands, and the shared read shows what is saved. */
  function notice() {
    log.push('notice')
    lastAction = 'notice'
    act(() => show(server.saved))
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
    saidElsewhere = page().changedElsewhere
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
    if (
      action === 'discard' ||
      (action === 'reload' && saidElsewhere && !page().changedElsewhere)
    ) {
      // Reload after a change elsewhere drops the draft, as Discard does.
      mine.clear()
      staleDraft = false
      reach.sawReload ||= action === 'reload'
    } else if (action === 'reload' && page().status.kind !== status) {
      // The read shows what is saved; edits made before the save was sent are not kept.
      // Later ones sit on that read, so nothing saved elsewhere is under them.
      staleDraft = false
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
        notice,
        notice,
        () => readStatus(),
        () => readStatus(),
        sendStatus,
        undoKey,
        removalAfterOtherTab,
        runOut,
        runOut,
      ]
      if (status.kind === 'unconfirmed') {
        offered.push(
          setBack,
          setBack,
          editThenOtherTab,
          editThenOtherTab,
          () => press('try again'),
          () => press('try again'),
        )
        if (sentKey !== null) {
          // Rare otherwise: a key drafted over the one a sent save carries, then taken back.
          offered.push(takeKey, takeKey, undoKey, undoKey, undoKey)
        }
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
      } else if (page().changedElsewhere) {
        offered.push(
          () => press('reload'),
          () => press('reload'),
          () => press('discard'),
          // Sends nothing: the save mock records one that is sent.
          () => press('save'),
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
      if (landed === undefined || landed.revision !== server.saved.revision) {
        // Rare otherwise: the read the page waits on fails, or lands.
        offered.push(
          ...Array.from({ length: 6 }, () => () => readStatus(false)),
          ...Array.from({ length: 3 }, () => () => readStatus(true)),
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

const NO_STATUS = { failed: false, inPlace: () => undefined }

/**
 * A page over a server at revision 7 whose first save applies and loses its answer. `status` is
 * the agent VM's status as the page holds it.
 */
function pageWithLostSave() {
  const asked = vi.fn()
  const saved = vi.fn()
  const newer = vi.fn()
  const server = agentSettingsServer(agentSettings('7', claude), credentialVm())
  const hook = renderHook(
    ({ loaded }: { loaded: AgentSettingsDto }) =>
      useAgentsPage({
        client: server.client as unknown as Parameters<typeof useAgentsPage>[0]['client'],
        loaded,
        presence: () => 'unknown',
        credentialStatus: NO_STATUS,
        onRevisionKnown: asked,
        publish: (settings) => {
          queueMicrotask(() => act(() => hook.rerender({ loaded: settings })))
        },
        onSaved: saved,
        onNewerSettings: newer,
        knownRevision: '0',
        onDirtyChange: () => {},
      }),
    { initialProps: { loaded: server.saved } },
  )

  const page = () => hook.result.current

  const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)))

  function set(key: 'session_concurrency' | 'new_batch_instructions', value: number | string) {
    act(() => {
      page().form.setValue(key, value as never, { shouldDirty: true })
      page().edited()
    })
  }

  const rerender = () => act(() => hook.rerender({ loaded: server.saved }))

  return {
    server,
    page,
    settle,
    set,
    asked,
    saved,
    newer,
    rerender,
    unmount: () => hook.unmount(),
  }
}

test('a lost save settled as saved, with another save after it and an edit since, asks for a reload', async () => {
  const { server, page, settle, set, unmount } = pageWithLostSave()
  set('session_concurrency', 5)
  server.deliver('lost-after-commit')
  act(() => page().save())
  await settle()
  expect(page().status.kind).toBe('unconfirmed')

  set('new_batch_instructions', 'Count twice.')
  server.otherTab({ auto_tags_default: false })
  act(() => page().tryAgain())
  await settle()
  await settle()

  // The page's own save is accounted for; the other tab's is the change elsewhere.
  expect(page().changedElsewhere).toBe(true)
  expect(page().changes.map((change) => change.key)).toEqual(['new_batch_instructions'])
  expect(page().values.new_batch_instructions).toBe('Count twice.')
  const sent = server.sent().length
  act(() => page().save())
  await settle()
  expect(server.sent()).toHaveLength(sent)

  act(() => page().reload())
  await settle()
  await settle()
  expect(page().changedElsewhere).toBe(false)
  expect(page().changes).toEqual([])
  expect(page().values.auto_tags_default).toBe(false)
  expect(page().values.session_concurrency).toBe(5)
  unmount()
})

test('a lost save settled as saved, with another save after it and no edit since, shows the newer settings', async () => {
  const { server, page, settle, set, unmount } = pageWithLostSave()
  set('session_concurrency', 5)
  server.deliver('lost-after-commit')
  act(() => page().save())
  await settle()
  server.otherTab({ auto_tags_default: false })
  act(() => page().tryAgain())
  await settle()
  await settle()

  expect(page().changedElsewhere).toBe(false)
  expect(page().changes).toEqual([])
  expect(page().values.auto_tags_default).toBe(false)
  unmount()
})

test('the page reports the revision of a save known to have applied, though its settings are unread', async () => {
  const { server, page, settle, set, asked, unmount } = pageWithLostSave()
  expect(asked).toHaveBeenLastCalledWith('7')
  set('session_concurrency', 5)
  server.deliver('lost-after-commit')
  act(() => page().save())
  await settle()
  // The replay proves the save applied as revision 8; the read of what it left fails.
  server.client.settings.mockRejectedValueOnce(new TypeError('network_failed'))
  act(() => page().tryAgain())
  await settle()
  await settle()

  expect(page().status.kind).toBe('savedUnread')
  expect(asked).toHaveBeenLastCalledWith('8')
  unmount()
})

test('a replay reports its revision and starts the reads once, before its settings are read', async () => {
  const { server, page, settle, set, asked, saved, unmount } = pageWithLostSave()
  set('session_concurrency', 5)
  server.deliver('lost-after-commit')
  act(() => page().save())
  await settle()
  saved.mockClear()
  // The replay answers; the read of the settings it left is still out.
  const read = deferred<AgentSettingsDto>()
  server.client.settings.mockReturnValueOnce(read.promise)
  act(() => page().tryAgain())
  await settle()

  expect(page().status.kind).toBe('saving')
  expect(asked).toHaveBeenLastCalledWith('8')
  expect(saved).toHaveBeenCalledTimes(1)

  read.resolve(server.saved)
  await settle()
  expect(page().status.kind).toBe('idle')
  expect(saved).toHaveBeenCalledTimes(1)
  unmount()
})

test('a save refused for its revision reports a revision past the one it expected', async () => {
  const { server, page, settle, set, asked, unmount } = pageWithLostSave()
  set('session_concurrency', 5)
  server.otherTab({ auto_tags_default: false })
  // The read of the newer settings is still out when the refusal lands.
  const read = deferred<AgentSettingsDto>()
  server.client.settings.mockReturnValueOnce(read.promise)
  act(() => page().save())
  await settle()

  expect(asked).toHaveBeenCalledWith('8')
  read.resolve(server.saved)
  await settle()
  unmount()
})

test('a save that answers after the page was left still reports its revision', async () => {
  const { server, page, settle, set, asked, unmount } = pageWithLostSave()
  set('session_concurrency', 5)
  const release = server.hold()
  act(() => page().save())
  unmount()
  asked.mockClear()
  release()
  await settle()

  expect(asked).toHaveBeenCalledWith('8')
})

test('a save refused for its revision after the page was left has the settings read again', async () => {
  const { server, page, settle, set, asked, newer, unmount } = pageWithLostSave()
  set('session_concurrency', 5)
  const release = server.hold()
  act(() => page().save())
  unmount()
  server.otherTab({ auto_tags_default: false })
  release()
  await settle()

  expect(asked).toHaveBeenCalledWith('8')
  expect(newer).toHaveBeenCalledTimes(1)
})

test('random sequences of edits, saves, lost answers, refusals and other tabs keep the rules', async () => {
  const seeds = runs('frontend/agents-page')
  const executed = executedTuples('frontend/agents-page', 'default')
  try {
    for (let seed = 1; seed <= seeds; seed += 1) {
      executed.add(seed, await run(seed, 14))
    }
  } finally {
    executed.report()
  }
  // The quick profile runs too few seeds to reach every case.
  if (!fullCorpus()) {
    return
  }
  // A lost save with another after it is too rare to require here; the tests above walk it.
  expect(reach).toEqual({
    sawNotice: true,
    sawRefusedSave: true,
    sawReload: true,
    sawUndo: true,
    sawButtonWait: true,
    sawStatusFail: true,
    sawStatusBehind: true,
    sawLateStatus: true,
    sawRevisionRefusal: true,
    sawSentNotUndoable: true,
    sawUndoRestore: true,
  })
}, 300_000)
