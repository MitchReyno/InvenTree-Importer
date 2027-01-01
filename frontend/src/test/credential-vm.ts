import type {
  AgentCatalogModelDto,
  AgentCredentialMethod,
  AgentProviderId,
  AgentSettingsUpdateDto,
  CodexHoldStatusDto,
  CredentialFacts,
  CredentialHoldDto,
} from '@invimport/contracts'
import { IntakeRequestError } from '@invimport/contracts/client'
import {
  apiError,
  apiJson,
  CODEX_HOLD_STATUS,
  CODEX_HOLDS,
  DEVICE_URL,
  holdId,
  HOLDS,
  loginId,
  RELEASE,
  type SentCall,
} from './credential-api'

/*
 * The agent VM's unsaved credentials as the intake server keeps them. Every frontend fake that
 * answers the hold routes or a page save's credential changes uses this one model, so a rule is
 * written once. Each rule names the code it follows, under intake-server/src/agents:
 *
 * - holds: credentials/credential-holds.service.ts and credential-holds.repository.ts
 * - receipts: credentials/credential-commands.service.ts, credential-receipt.service.ts and
 *   credential-command-channel.ts
 * - logins: shared-vm/credentials/codex-login.ts and credential-versions.ts
 * - saves: agent-page.service.ts
 *
 * Left out: the replay key of a release or a poll and a key resent with another payload (the
 * dialogs send a new key each time, and one payload a key), the guest's limit on versions
 * (`version_limit`) and one database's logins being hidden from another's.
 */

/** `HOLD_MS`: how long a checked credential waits for a save. */
export const HOLD_MS = 60 * 60_000

/** `MAX_HELD_PER_KIND`: live holds of one provider and sign-in method. */
export const MAX_HELD_PER_KIND = 4

/** `LOGIN_LIFETIME_MS`: how long a device code is usable and a completed login's answer is kept. */
export const LOGIN_LIFETIME_MS = 15 * 60_000

type Kind = { provider: AgentProviderId; authentication: AgentCredentialMethod }

type Recorded = CredentialHoldDto & { state: 'held' | 'released' | 'adopted' }

type Login = { id: string; operator: 'waiting' | 'approved' | 'declined'; expires: number }

/** Per sign-in method: the version in use, null for none, undefined with nothing chosen yet. */
type InUse = Record<AgentProviderId, Partial<Record<AgentCredentialMethod, string | null>>>

type Options = {
  /** The server's clock, in epoch milliseconds. */
  now?: () => number
  /** The versions in use at the start. A method left out has nothing chosen: no row. */
  inUse?: Partial<InUse>
}

const refusal = (code: string, status: number) => new IntakeRequestError(status, code)

export function credentialVm({ now = () => Date.now(), inUse = {} }: Options = {}) {
  const holds = new Map<string, Recorded>()
  const selected: InUse = { claude: { ...inUse.claude }, codex: { ...inUse.codex } }
  // The answer kept for each command key, with the hold a check committed beside it, and the keys
  // the worker sent to the guest.
  const receipts = new Map<string, unknown>()
  const heldBy = new Map<string, string>()
  const dispatched = new Set<string>()
  // The providers the worker is running a command for.
  const running = new Set<AgentProviderId>()
  // The guest's one pending login, and the version each completed login became.
  let pending: Login | undefined
  const completed = new Map<string, { version: string; until: number }>()
  let versions = 0
  let logins = 0

  /** `activeHolds`: held and not run out. */
  const live = (hold: Recorded | undefined): hold is Recorded =>
    hold !== undefined && hold.state === 'held' && Date.parse(hold.expires_at) > now()

  const sameKind = (hold: Recorded, kind: Kind) =>
    hold.provider === kind.provider && hold.authentication === kind.authentication

  /** `checkCapacity`. */
  function checkCapacity(kind: Kind) {
    const matching = [...holds.values()].filter((hold) => live(hold) && sameKind(hold, kind))
    if (matching.length >= MAX_HELD_PER_KIND) {
      throw refusal('credential_hold_limit', 409)
    }
  }

  function record(
    kind: Kind,
    id: string,
    modelCount: number | null,
    models: AgentCatalogModelDto[] | null = null,
  ) {
    const at = now()
    const hold: Recorded = {
      ...kind,
      hold_id: id,
      checked_at: new Date(at).toISOString(),
      expires_at: new Date(at + HOLD_MS).toISOString(),
      // Every check asks the provider (`checkedHold`; a sign-in in `rememberSignIn`).
      checked: 'provider',
      model_count: modelCount,
      // Only a Claude check sends its list (`storeCheckList`, credentials/check-list.service.ts).
      models: kind.provider === 'claude' ? models : null,
      state: 'held',
    }
    holds.set(id, hold)

    return dto(hold)
  }

  function dto({ state: _state, ...hold }: Recorded): CredentialHoldDto {
    return hold
  }

  /** `perform` in the command channel: one command a provider, refused before anything is kept. */
  function refuseBusy(provider: AgentProviderId) {
    if (running.has(provider)) {
      throw refusal('credential_busy', 409)
    }
  }

  /**
   * One keyed command (`mutateCredential`, `checkCredential`): a key with a receipt is answered
   * with it. The worker (`perform`) refuses a provider it is busy with, keeping nothing, and
   * sends a key to the guest once, so a key sent on with no receipt kept is refused. A refusal
   * keeps no receipt.
   */
  function once<T>(
    provider: AgentProviderId,
    key: string,
    beforeSend: () => void,
    run: () => T,
  ): T {
    if (receipts.has(key)) {
      return receipts.get(key) as T
    }
    beforeSend()
    refuseBusy(provider)
    if (dispatched.has(key)) {
      throw refusal('credential_command_dispatched', 409)
    }
    dispatched.add(key)
    const result = run()
    receipts.set(key, result)

    return result
  }

  /** `performPending`: any action that finds the login's code run out ends it first. */
  function endExpired() {
    if (pending && now() >= pending.expires) {
      pending = undefined

      return true
    }

    return false
  }

  /** `rememberSignIn`: a completed login's hold, which a late poll never extends or brings back. */
  function rememberSignIn(version: string) {
    const prior = holds.get(version)
    if (live(prior)) {
      return dto(prior)
    }
    if (prior) {
      throw refusal('credential_hold_unavailable', 409)
    }
    const kind = { provider: 'codex', authentication: 'subscription' } as const
    checkCapacity(kind)

    return record(kind, version, null)
  }

  return {
    /** `checkCredential`: the provider accepted or refused the pasted text. */
    check(
      kind: Kind,
      key: string,
      accepted: boolean,
      modelCount: number,
      models: AgentCatalogModelDto[] | null = null,
    ): CredentialHoldDto {
      return once(
        kind.provider,
        key,
        () => checkCapacity(kind),
        () => {
          if (!accepted) {
            throw refusal('credential_refused', 422)
          }
          // Another check can have finished meanwhile: capacity is checked again at the insert.
          checkCapacity(kind)
          versions += 1
          heldBy.set(key, holdId(versions))

          return record(kind, holdId(versions), modelCount, models)
        },
      )
    },

    /** `releaseCredential`, `releaseLiveHold`: only a live hold is released. */
    release(id: string) {
      const hold = holds.get(id)
      if (!live(hold)) {
        throw refusal('credential_hold_unavailable', 409)
      }
      hold.state = 'released'

      return { hold_id: id, released: true as const }
    },

    /**
     * `codexHoldCommand` start: one login at a time, and a start replaces this database's pending
     * one, run out or not (`performPending` reaches `replaceLogin` before its expiry check, in the
     * guest's `codex-login.ts`; `codexAcknowledgement`).
     */
    startLogin(key: string) {
      return once(
        'codex',
        key,
        () => checkCapacity({ provider: 'codex', authentication: 'subscription' }),
        () => {
          // Replaced before its expiry is looked at: this database's login, run out or not.
          logins += 1
          pending = { id: loginId(logins), operator: 'waiting', expires: now() + LOGIN_LIFETIME_MS }

          return {
            state: 'pending' as const,
            login_id: pending.id,
            verification_url: DEVICE_URL,
          }
        },
      )
    },

    /**
     * `codexHoldCommand` cancel: ends the login it names. With none pending, or for a login this
     * database replaced or ended, it has what it asked and the pending one is left alone
     * (`performPending`; `codexAcknowledgement` answers the guest's `expired` as disconnected).
     */
    cancelLogin(key: string, login: string) {
      return once(
        'codex',
        key,
        () => undefined,
        () => {
          // The login it names is looked at first: another login's cancel never ends this one.
          if (pending?.id === login) {
            pending = undefined
          }

          return { state: 'disconnected' as const, login_id: login }
        },
      )
    },

    /** `codexHoldStatus`: a completed login is looked up first (`perform`, `completedLogin`). */
    pollLogin(login: string, userCode = 'TEST-CODE'): CodexHoldStatusDto {
      refuseBusy('codex')
      const earlier = completed.get(login)
      if (earlier && earlier.until > now()) {
        return { state: 'held', hold: rememberSignIn(earlier.version) }
      }
      // A poll of a login this database replaced or ended reads as expired and leaves the pending
      // one alone, run out or not; only a poll of the pending login ends it (`performPending`).
      if (pending?.id !== login || endExpired()) {
        return { state: 'disconnected' }
      }
      if (pending.operator === 'waiting') {
        return {
          state: 'pending',
          login_id: login,
          verification_url: DEVICE_URL,
          user_code: userCode,
        }
      }
      const { operator, expires } = pending
      pending = undefined
      if (operator === 'declined') {
        return { state: 'denied' }
      }
      // `complete`: the login becomes a version before the server records its hold.
      versions += 1
      completed.set(login, { version: holdId(versions), until: expires })

      return { state: 'held', hold: rememberSignIn(holdId(versions)) }
    },

    /** What the operator does with the pending login's code in ChatGPT. */
    operator(does: 'approved' | 'declined') {
      if (pending?.operator !== 'waiting') {
        return false
      }
      pending.operator = does

      return true
    },

    /** `pageFacts`: what a page save's check reads. With no row for a method, it is unknown. */
    facts: {
      presence(provider, method) {
        const version = selected[provider][method]
        if (version === undefined) {
          return 'unknown'
        }

        return version === null ? 'missing' : 'present'
      },
      hold(provider, method, id) {
        const hold = holds.get(id)
        if (!hold || !sameKind(hold, { provider, authentication: method })) {
          return 'invalid'
        }
        if (hold.state === 'held' && !live(hold)) {
          return 'expired'
        }

        return hold.state === 'held' ? 'held' : 'invalid'
      },
    } satisfies CredentialFacts,

    /**
     * `applyCredentialChanges`, after the caller's page check passed: a hold is adopted and put in
     * use, and a removal leaves nothing in use. One refused change leaves every change undone, as
     * the save's transaction does (`saveAgentSettings` in settings.service.ts). Returns the kinds
     * changed, each with the list an adopted hold's check read and its check time.
     */
    apply(input: Pick<AgentSettingsUpdateDto, 'credentials'>) {
      const changes: { kind: Kind; hold: Recorded | null }[] = []
      for (const provider of ['claude', 'codex'] as const) {
        for (const authentication of ['subscription', 'api_key'] as const) {
          const change = input.credentials?.[provider]?.[authentication]
          if (!change) {
            continue
          }
          const kind = { provider, authentication }
          if (!('hold_id' in change)) {
            changes.push({ kind, hold: null })
            continue
          }
          const hold = holds.get(change.hold_id)
          // `adoptHold`: held, of this kind and not run out.
          if (!live(hold) || !sameKind(hold, kind)) {
            throw new IntakeRequestError(422, 'invalid_agent_settings', undefined, undefined, [
              { field: `credentials.${provider}.${authentication}`, code: 'expired_hold' },
            ])
          }
          changes.push({ kind, hold })
        }
      }
      for (const { kind, hold } of changes) {
        if (hold) {
          hold.state = 'adopted'
        }
        selected[kind.provider][kind.authentication] = hold?.hold_id ?? null
      }

      return changes.map(({ kind, hold }) => ({
        ...kind,
        models: hold?.models ?? null,
        checkedAt: hold?.checked_at ?? null,
      }))
    },

    /** Whether a receipt is kept for this key, so a resend is answered with it. */
    answered: (key: string) => receipts.has(key),

    /**
     * The API lost the worker's answer to this key before committing it. A check's hold row and
     * its receipt commit together (`checkCredential`'s last transaction), so neither exists: what
     * the guest stored is no hold. A login the guest started stays pending. Only for a key just
     * dispatched: a kept receipt is never lost.
     */
    loseAnswer(key: string) {
      receipts.delete(key)
      const held = heldBy.get(key)
      if (held !== undefined) {
        holds.delete(held)
        heldBy.delete(key)
      }
    },

    /**
     * The worker starts a command for this provider, such as a status check or another tab's
     * check, and is busy with it until the returned function is called.
     */
    occupy(provider: AgentProviderId) {
      running.add(provider)

      return () => {
        running.delete(provider)
      }
    },

    /** A hold's hour runs out now. */
    expire(id: string) {
      const hold = holds.get(id)
      if (hold) {
        hold.expires_at = new Date(now()).toISOString()
      }
    },

    /** Where a hold stands: `expired` is a hold whose hour ran out before a save or release. */
    holdState(id: string) {
      const hold = holds.get(id)
      if (!hold) {
        return undefined
      }

      return hold.state === 'held' && !live(hold) ? 'expired' : hold.state
    },

    /** The version in use: null for none, chosen or not. */
    inUse: (provider: AgentProviderId, method: AgentCredentialMethod) =>
      selected[provider][method] ?? null,

    get pendingLogin() {
      return pending?.id
    },
  }
}

export type CredentialVm = ReturnType<typeof credentialVm>

/** The API's reply to a call on the model: its answer, or its refusal as the error body. */
export function reply(call: () => unknown): Response {
  try {
    return apiJson(call())
  } catch (error) {
    if (error instanceof IntakeRequestError) {
      return apiError(error.code, error.status)
    }
    throw error
  }
}

/** What the provider said of a pasted credential, for a check the model answers. */
/** What the provider answers a pasted credential: its models when the check listed them. */
export type Pasted = { accepted: boolean; modelCount: number; models?: AgentCatalogModelDto[] }

/**
 * Answers one hold-route request from the model, as the routes in
 * `credentials/credential-routes.ts` do: a refusal goes out as the API's error body.
 */
export function holdRouteReply(
  vm: CredentialVm,
  { path, body = {} }: Pick<SentCall, 'path' | 'body'>,
  pasted: Pasted = { accepted: true, modelCount: 14 },
): Response {
  const key = String(body.idempotency_key)
  if (path === HOLDS) {
    const kind = { provider: body.provider, authentication: body.authentication } as Kind

    return reply(() => vm.check(kind, key, pasted.accepted, pasted.modelCount, pasted.models))
  }
  if (path === RELEASE) {
    return reply(() => vm.release(String(body.hold_id)))
  }
  if (path === CODEX_HOLD_STATUS) {
    return reply(() => vm.pollLogin(String(body.login_id)))
  }
  if (path === CODEX_HOLDS) {
    const login = String(body.login_id)

    return reply(() => (body.action === 'start' ? vm.startLogin(key) : vm.cancelLogin(key, login)))
  }
  throw new Error(`unrouted_hold_request ${path}`)
}
