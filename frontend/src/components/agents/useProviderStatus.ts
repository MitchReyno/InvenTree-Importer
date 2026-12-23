import { useEffect, useRef, useState } from 'react'
import {
  isCancelledError,
  useIsFetching,
  useQuery,
  useQueryClient,
  type Query,
} from '@tanstack/react-query'
import type {
  AgentProviderId,
  ProviderCheckDto,
  ProviderCheckResultDto,
  ProviderSignInFailuresDto,
  ProviderStatusDto,
} from '@invimport/contracts'
import { useServerScope } from '#/context'
import { serverQueryKey } from '#/queries/scope'
import { NOT_CHECKED, requestProblem } from './credential-failure'
import {
  checkFailed,
  checkingPill,
  keyPill,
  providerPill,
  READ_FAILED,
  TIMED_OUT,
  type ProviderPill,
  type ProviderState,
} from './provider-status'

/** How often the status is read while the VM's Codex check runs. */
export const POLL_MS = 1000

/**
 * How long a run of reads waits for a Codex check: the VM stops a check after 10 s, so this is
 * that and a margin. The first read asked for after it ends the run.
 */
export const POLL_LIMIT_MS = 15_000

const CHECKING_CODEX = 'Checking Codex sign-in…'

/** What a provider card shows of its sign-in. */
export type ProviderCardStatus = {
  pill: ProviderPill
  /** When the Claude token was saved, where the VM recorded it. */
  savedAt: string | null
  /** When the VM last checked Codex's sign-in; Claude is read on every request. */
  checkedAt: string | null
  /** A check the card is waiting for is running. */
  refreshing: boolean
  /** What a screen reader hears of the check: that it runs, then its outcome. */
  announcement: string
  /** When the provider's latest session couldn't sign in, if it was the latest. */
  failedAt: string | null
}

/** What a provider card shows of the API key in use. */
export type KeyCardStatus = {
  pill: ProviderPill
  /** When the agent VM stored the key, where it says. */
  savedAt: string | null
  /** When the VM last asked the provider about the key. */
  checkedAt: string | null
  /** When that check found the provider refusing the key. */
  refusedAt: string | null
}

/** The credential version in use for a sign-in method: null for none, undefined while unknown. */
export type VersionInUse = string | null | undefined

/**
 * Whether each sign-in method's credential is in place, undefined until the agent VM has said,
 * and which version of it is in use.
 */
export type CredentialsInPlace = {
  subscription: boolean | undefined
  api_key: boolean | undefined
  version: { subscription: VersionInUse; api_key: VersionInUse }
}

/** The sign-in method a card shows, which Check again names. */
type CheckedMethod = ProviderCheckDto['authentication']

/** The states that say a subscription sign-in is in place, and those that say none is. */
const SUBSCRIPTION_IN_PLACE: Partial<Record<ProviderState, boolean>> = {
  saved: true,
  signed_in: true,
  not_saved: false,
  signed_out: false,
}

/**
 * A saved credential change the card shows as checking until the run of reads its own fresh read
 * starts has an answer, or a read fails. `freshAt` identifies that run.
 */
type Settling = { at: number; freshAt: number; settled: boolean }

type SettlingState = {
  changes: Partial<Record<AgentProviderId, Settling>>
  /** The newest fresh read asked for; each one gets a larger number, even within a millisecond. */
  latestFresh: number
  /** Fresh reads still out, kept with the scope so a remounted section still sees them. */
  freshOut: number
}

/** The last check of a version that was refused or got no answer, and what the card says of it. */
type RefusedCheck = { version: string; text: string }

/** Each provider's refused checks, by the sign-in method checked. */
type RefusedChecks = Record<AgentProviderId, Partial<Record<CheckedMethod, RefusedCheck>>>

const NONE_REFUSED: RefusedChecks = { claude: {}, codex: {} }

/** Whether a status still has the checked version in use and still can't say how it stands. */
function refusalStands(
  status: ProviderStatusDto,
  provider: AgentProviderId,
  method: CheckedMethod,
  version: string,
) {
  const answer = status[provider]
  const inUse = status.credentials?.[provider]
  if (method === 'api_key') {
    return inUse?.api_key.version_id === version && checkFailed(keyPill(inUse.api_key, answer))
  }

  // `checking` is no answer yet: the check it reports may still fail.
  return inUse?.subscription === version && answer.state === 'unknown'
}

const NONE_SETTLING: SettlingState = { changes: {}, latestFresh: 0, freshOut: 0 }

/** Fresh reads a cancellation or a joined older read cost before they give up. */
const FRESH_ATTEMPTS = 3

type StatusSource = {
  providerStatus: (options?: { credentials?: boolean }) => Promise<ProviderStatusDto>
  /** Checks the version in use again; the server refuses a version no longer in use. */
  checkProvider?: (
    provider: AgentProviderId,
    check: ProviderCheckDto,
  ) => Promise<ProviderCheckResultDto>
  /** The last-session lines from stored state alone, so live updates can refresh them. */
  signInFailures?: () => Promise<ProviderSignInFailuresDto>
}

/**
 * The reads waiting for one Codex check: started by a fresh read, or by a first read that found
 * a check running. `from` identifies it; `until` is its monotonic deadline.
 */
type Run = { from: number; until: number; ended: boolean; expired: boolean; failed?: boolean }

/** A status read, with when it was asked for, since an answer can't be newer than its request. */
type StatusRead = { status: ProviderStatusDto; requestedAt: number; run?: Run }

/** Whether the VM has no Codex check running that the card waits for. */
function codexSettled(status: ProviderStatusDto) {
  const codex = status.codex
  if (codex.state === 'unknown') {
    return codex.reason !== 'checking'
  }
  return !codex.refreshing
}

/** The run this read belongs to: a fresh read's own, the one it carries on, or a new one. */
function runFor(
  status: ProviderStatusDto,
  previous: StatusRead | undefined,
  asked: { at: number; monotonic: number; freshAt?: number },
): Run | undefined {
  const settled = codexSettled(status)
  const carried = previous?.run && !previous.run.ended ? previous.run : undefined
  if (asked.freshAt !== undefined) {
    const until = asked.monotonic + POLL_LIMIT_MS
    return { from: asked.freshAt, until, ended: settled, expired: false }
  }
  if (carried) {
    const expired = asked.monotonic >= carried.until
    return { ...carried, ended: settled || expired, expired }
  }
  if (settled) {
    return undefined
  }
  return { from: asked.at, until: asked.monotonic + POLL_LIMIT_MS, ended: false, expired: false }
}

async function readStatus(
  client: StatusSource,
  previous: StatusRead | undefined,
  freshAt?: number,
): Promise<StatusRead> {
  const asked = { at: Date.now(), monotonic: performance.now(), freshAt }
  // The credentials in use come with every read, so a card can show its API key's status.
  const status = await client.providerStatus({ credentials: true })
  return { status, requestedAt: asked.at, run: runFor(status, previous, asked) }
}

/** Reads again each second while a run waits; a failed read ends it. */
function pollInterval(query: Pick<Query<StatusRead>, 'state'>) {
  const run = query.state.data?.run
  if (query.state.status === 'error' || !run || run.ended) {
    return false
  }
  return POLL_MS
}

/**
 * The read-only sign-in status of both providers: read when Settings › Agents opens, freshly after
 * Check again's check and after a saved credential change, and again each second while the VM's Codex check runs.
 */
/** The newer of two agent-settings revisions. */
function newer(one: string, other: string) {
  return BigInt(one) >= BigInt(other) ? one : other
}

/**
 * `settingsRevision` is the agent-settings read the caller shows, where it has one. A status
 * whose credentials were read under older settings is handed out as not read yet.
 */
export function useProviderStatus(client: StatusSource, settingsRevision?: string) {
  const scope = useServerScope()
  const queryClient = useQueryClient()
  const queryKey = serverQueryKey(scope, 'provider-status')
  const settleKey = serverQueryKey(scope, 'provider-status', 'settling')
  // Each fresh read's own key, below the status read's, so cancelling that cancels them too.
  const freshKey = serverQueryKey(scope, 'provider-status', 'fresh')
  const freshFetching = useIsFetching({ queryKey: freshKey }) > 0
  // A check's own key, apart from the status read's, so nothing that cancels a read ends it. It
  // is kept with the scope: a section left and opened again still sees a check that is out.
  const checkKey = serverQueryKey(scope, 'provider-check')
  const checkOut = {
    claude: useIsFetching({ queryKey: [...checkKey, 'claude'] }) > 0,
    codex: useIsFetching({ queryKey: [...checkKey, 'codex'] }) > 0,
  }
  const query = useQuery({
    queryKey,
    queryFn: () => {
      const asked = neededNow()

      // Once its own answer is the status, this read was asked under the revision needed as it
      // started, whatever started it. A read discarded for a fresh read's answer was not.
      return readAndRecord(undefined, () => {
        askedFor.current = asked
      })
    },
    retry: false,
    // A fresh read owns the status while it runs; plain polling resumes once it lands.
    refetchInterval: (current) => (freshOut() > 0 ? false : pollInterval(current)),
    // A read can start a Codex account check in the VM, so only this UI refreshes it.
    meta: { liveReconcile: false },
  })
  // Sign-in changes are kept with the status read, not this section, so a change made just
  // before leaving still holds when Settings › Agents opens again.
  const settlingQuery = useQuery({
    queryKey: settleKey,
    queryFn: () => NONE_SETTLING,
    enabled: false,
    initialData: NONE_SETTLING,
    staleTime: Infinity,
    gcTime: Infinity,
  })
  const settling = settlingQuery.data
  // The newest settings revision a save told this browser of. Kept with the status read, so it
  // holds while the section is closed and a save still out answers.
  const neededKey = serverQueryKey(scope, 'provider-status', 'needed')
  const learned = useQuery({
    queryKey: neededKey,
    queryFn: () => '0',
    enabled: false,
    initialData: '0',
    staleTime: Infinity,
    gcTime: Infinity,
  }).data
  const needed = newer(settingsRevision ?? '0', learned)
  // Kept with the scope as the checks are: one refused while the section is closed is still said.
  const refusedKey = serverQueryKey(scope, 'provider-check', 'refused')
  const refusedChecks = useQuery({
    queryKey: refusedKey,
    queryFn: () => NONE_REFUSED,
    enabled: false,
    initialData: NONE_REFUSED,
    staleTime: Infinity,
    gcTime: Infinity,
  }).data
  const shown = useRef(settingsRevision)
  useEffect(() => {
    shown.current = settingsRevision
  })
  // The newest plain status read was asked for this revision.
  const askedFor = useRef<string | null>(null)

  /** The revision needed as it stands now, which a read started before the next render uses. */
  function neededNow() {
    return newer(shown.current ?? '0', queryClient.getQueryData<string>(neededKey) ?? '0')
  }

  const failures = useQuery({
    queryKey: serverQueryKey(scope, 'provider-sign-in-failures'),
    queryFn: () => client.signInFailures!(),
    enabled: client.signInFailures !== undefined,
    retry: false,
  })
  // How many Check agains of each provider are still reading.
  const [reading, setReading] = useState({ claude: 0, codex: 0 })
  const [knownNoVm, setKnownNoVm] = useState<boolean>()

  /** The newest fresh read asked for. */
  function latestFresh() {
    return queryClient.getQueryData<SettlingState>(settleKey)?.latestFresh ?? 0
  }

  /** How many fresh reads are out. */
  function freshOut() {
    return queryClient.getQueryData<SettlingState>(settleKey)?.freshOut ?? 0
  }

  function updateSettling(update: (current: SettlingState) => SettlingState) {
    queryClient.setQueryData<SettlingState>(settleKey, (current = NONE_SETTLING) => update(current))
  }

  function setRefusedCheck(
    provider: AgentProviderId,
    method: CheckedMethod,
    refused: RefusedCheck | undefined,
  ) {
    queryClient.setQueryData<RefusedChecks>(refusedKey, (held = NONE_REFUSED) => ({
      ...held,
      [provider]: { ...held[provider], [method]: refused },
    }))
  }

  /** Drops each refused check this status answers: another version is in use, or a known state. */
  function dropAnsweredRefusals(status: ProviderStatusDto) {
    const held = queryClient.getQueryData<RefusedChecks>(refusedKey) ?? NONE_REFUSED
    for (const provider of ['claude', 'codex'] as const) {
      for (const method of ['subscription', 'api_key'] as const) {
        const refused = held[provider][method]
        if (refused && !refusalStands(status, provider, method, refused.version)) {
          setRefusedCheck(provider, method, undefined)
        }
      }
    }
  }

  /** Settles each change this read answers: its own run's read, ended for Codex. */
  function settleBy(read: StatusRead) {
    const run = read.run
    if (!run) {
      return
    }
    updateSettling((current) => {
      const changes = { ...current.changes }
      for (const provider of ['claude', 'codex'] as const) {
        const change = changes[provider]
        const answered = change && !change.settled && run.from >= change.freshAt
        if (answered && (provider === 'claude' || run.ended)) {
          changes[provider] = { ...change, settled: true }
        }
      }
      return { ...current, changes }
    })
  }

  /**
   * A failed read ends the wait for every change asked for up to `generation`, the newest fresh
   * read asked for when it was sent, and the run it was in.
   */
  function settleByFailure(generation: number) {
    updateSettling((current) => {
      const changes = { ...current.changes }
      for (const provider of ['claude', 'codex'] as const) {
        const change = changes[provider]
        if (change && !change.settled && change.freshAt <= generation) {
          changes[provider] = { ...change, settled: true }
        }
      }
      return { ...current, changes }
    })
    queryClient.setQueryData<StatusRead>(queryKey, (current) => {
      if (!current?.run) {
        return current
      }
      return { ...current, run: { ...current.run, ended: true, failed: true } }
    })
  }

  /**
   * A status read that records what it settles, or that it failed. A read a newer fresh read
   * overtook records nothing: a plain read that started while a fresh read was out, or before a
   * newer one was asked for, ends as the status read stands, its answer or its failure, since it
   * may carry the run that fresh read replaced; an older fresh read leaves its outcome to the
   * newer.
   */
  async function readAndRecord(freshAt?: number, adopted?: () => void) {
    const freshBefore = latestFresh()
    const startedDuringFresh = freshOut() > 0

    const overtakenRead = () =>
      freshAt === undefined ? startedDuringFresh || latestFresh() > freshBefore : overtaken(freshAt)

    const held = () => queryClient.getQueryData<StatusRead>(queryKey)

    /** How an overtaken plain read ends: as the status read stands, never with its own result. */
    function asStanding(own: { read: StatusRead } | { error: unknown }): StatusRead {
      const standing = queryClient.getQueryState<StatusRead>(queryKey)
      if (standing?.status === 'error') {
        throw standing.error
      }
      if (standing?.data) {
        return standing.data
      }
      if ('read' in own) {
        return own.read
      }
      throw own.error
    }

    try {
      const read = await readStatus(client, held(), freshAt)
      if (overtakenRead()) {
        return freshAt === undefined ? asStanding({ read }) : read
      }
      settleBy(read)
      dropAnsweredRefusals(read.status)
      adopted?.()
      return read
    } catch (error) {
      if (overtakenRead()) {
        if (freshAt === undefined) {
          return asStanding({ error })
        }
        throw error
      }
      if (!isCancelledError(error)) {
        settleByFailure(freshAt ?? freshBefore)
      }
      throw error
    }
  }

  /** The next fresh read's number: now, or one more than the newest when that is later. */
  function nextFresh() {
    const freshAt = Math.max(Date.now(), latestFresh() + 1)
    updateSettling((current) => ({ ...current, latestFresh: freshAt }))
    return freshAt
  }

  /** Whether a fresh read newer than `freshAt` has been asked for. */
  function overtaken(freshAt: number) {
    return latestFresh() > freshAt
  }

  /**
   * A fresh read, identified by `freshAt`: one asked for after a check or a save, whose answer
   * can't be from before it. It runs under its own key, so no refetch of the status read can
   * repeat it, and its answer becomes the status read unless a newer fresh read was asked for. A plain read still
   * running may have been asked for before it, so it is cancelled; when this read is cancelled
   * itself (by another fresh read or a sign-in change) it asks again, unless a newer fresh read has
   * taken over. It runs through the query client, so it completes after leaving too.
   */
  async function readAfresh(freshAt: number) {
    updateSettling((current) => ({ ...current, freshOut: current.freshOut + 1 }))
    try {
      await readAfreshAttempts(freshAt)
    } finally {
      updateSettling((current) => ({ ...current, freshOut: Math.max(0, current.freshOut - 1) }))
    }
  }

  /**
   * Makes a fresh read's outcome the status read's, unless a newer fresh read was asked for. A
   * plain read still out started before this outcome, so it is cancelled first: its result, even
   * one it took from the cache, is never published after this one.
   */
  async function publishFresh(freshAt: number, publish: () => void) {
    if (overtaken(freshAt)) {
      return
    }
    await queryClient.cancelQueries({ queryKey, exact: true })
    if (!overtaken(freshAt)) {
      publish()
    }
  }

  async function readAfreshAttempts(freshAt: number) {
    for (let attempt = 0; attempt < FRESH_ATTEMPTS; attempt++) {
      await queryClient.cancelQueries({ queryKey, exact: true })
      try {
        const read = await queryClient.fetchQuery({
          queryKey: [...freshKey, String(freshAt)],
          queryFn: () => readAndRecord(freshAt),
          retry: false,
          gcTime: 0,
          meta: { liveReconcile: false },
        })
        await publishFresh(freshAt, () => queryClient.setQueryData(queryKey, read))
        return
      } catch (error) {
        if (!isCancelledError(error)) {
          // The status read takes the failure, which the cards show.
          await publishFresh(freshAt, () =>
            queryClient
              .getQueryCache()
              .find<StatusRead>({ queryKey, exact: true })
              ?.setState({ status: 'error', error: error as Error, errorUpdatedAt: Date.now() }),
          )
          return
        }
      }
      if (overtaken(freshAt)) {
        return
      }
    }
  }

  /**
   * One Check again of a version, from its first read to the read that shows its result. It is
   * kept with the scope under the provider, method and version, so a second press, or the section
   * left and opened again, joins it and sends no second check.
   *
   * The status is read first, to its end: a check can wait on a worker or VM that isn't
   * answering, and a status read's look at a key takes the one command the worker runs for a
   * provider, which would refuse the check as busy. The server asks for the checked version's
   * model list itself, so the list is only read again here.
   */
  function checkThenRead(provider: AgentProviderId, check: ProviderCheckDto) {
    const send = client.checkProvider
    if (!send) {
      return readAfresh(nextFresh())
    }
    const catalogKey = serverQueryKey(scope, 'model-catalog')

    return queryClient.fetchQuery({
      queryKey: [...checkKey, provider, check.authentication, check.version_id],
      // TODO(#1029): runs on after the scope resets.
      queryFn: async () => {
        const { authentication: method, version_id: version } = check
        await readAfresh(nextFresh())
        let refused: RefusedCheck | undefined
        try {
          await send(provider, check)
          // A read of the list sent before the check can't say the read it started.
          await queryClient.cancelQueries({ queryKey: catalogKey })
          void queryClient.invalidateQueries({ queryKey: catalogKey })
        } catch (error) {
          refused = { version, text: requestProblem(NOT_CHECKED, error, 'sign-ins') }
        }
        // Asked for only now, so its answer can't be from before the check.
        await readAfresh(nextFresh())
        const read = queryClient.getQueryState<StatusRead>(queryKey)
        const answered =
          read?.status === 'success' &&
          read.data !== undefined &&
          !refusalStands(read.data.status, provider, method, version)
        if (refused && !answered) {
          setRefusedCheck(provider, method, refused)
        }
        return true
      },
      retry: false,
      gcTime: 0,
      meta: { liveReconcile: false },
    })
  }

  /**
   * Check again for the sign-in method a card shows: the version in use is checked, then the
   * status is read afresh, and read until the VM's check lands. With no version known (nothing
   * chosen, or the status unread) only the status is read.
   */
  async function checkAgain(provider: AgentProviderId, authentication: CheckedMethod) {
    const version = inPlace(provider).version[authentication]
    // With no version to check too: this press is the next attempt.
    setRefusedCheck(provider, authentication, undefined)

    const count = (by: number) =>
      setReading((current) => ({ ...current, [provider]: current[provider] + by }))

    count(1)
    try {
      await (typeof version === 'string'
        ? checkThenRead(provider, { authentication, version_id: version })
        : readAfresh(nextFresh()))
    } catch {
      // Only a cancelled wait: the reads record their own failures.
    } finally {
      count(-1)
    }
  }

  /**
   * A save put credentials in use or removed them. One fresh read answers for every provider, so
   * the save's providers share it: a read each would have the VM check twice at once.
   */
  function credentialsSaved(providers: readonly AgentProviderId[]) {
    if (providers.length === 0) {
      return
    }
    const freshAt = nextFresh()
    updateSettling((current) => {
      const changes = { ...current.changes }
      for (const provider of providers) {
        changes[provider] = { at: Date.now(), freshAt, settled: false }
      }
      return { ...current, changes }
    })
    // What was said of the credentials before the save says nothing of those it put in use.
    queryClient.setQueryData<RefusedChecks>(refusedKey, (held = NONE_REFUSED) => ({
      ...held,
      ...Object.fromEntries(providers.map((provider) => [provider, {}])),
    }))
    void readAfresh(freshAt)
  }

  const held = query.data
  const stamp = query.isError ? undefined : held?.status.credentials?.settings_revision
  // The one freshness decision: the pill, the key and each credential's presence all follow it.
  const behind = stamp !== undefined && BigInt(stamp) < BigInt(needed)
  // TODO(#1008): a status stamped above the settings on screen is shown beside them.
  // The settings on screen are older than a save told of: nothing is shown beside them until
  // they are read, so no part of a card runs ahead of another.
  const settingsBehind =
    settingsRevision !== undefined && BigInt(settingsRevision) < BigInt(learned)
  const read = behind || settingsBehind ? undefined : held
  const freshIsOut = settling.freshOut > 0
  const plainIsOut = query.isFetching
  const { refetch } = query
  // Syncs the status read with the server's settings: a status older than the settings is read
  // again, once for each revision. A read already out is waited for, and judged when it lands.
  useEffect(() => {
    if (!behind || freshIsOut || plainIsOut || askedFor.current === needed) {
      return
    }
    void refetch()
  }, [behind, freshIsOut, plainIsOut, needed, stamp, refetch])

  /** A save told the caller of this settings revision; a refusal for the revision, of one above. */
  function settingsAt(revision: string) {
    queryClient.setQueryData<string>(neededKey, (current = '0') => newer(revision, current))
  }

  // A fresh read runs under its own key, so the status read alone doesn't say a check is out.
  const fetching = query.isFetching || freshFetching
  // Check again runs for a provider while its check, reads included, is out.
  const checkingNow = {
    claude: checkOut.claude || (reading.claude > 0 && fetching),
    codex: checkOut.codex || (reading.codex > 0 && fetching),
  }
  const waiting = read?.run !== undefined && !read.run.ended && !query.isError

  /**
   * A change is shown until the run its own fresh read starts answers (ended, for Codex), or a
   * read fails. A later Check again starts another run, which never brings it back.
   */
  function changeShown(provider: AgentProviderId) {
    const change = settling.changes[provider]
    return change && !change.settled ? change : undefined
  }

  /** Codex's outcome once a run of reads ends: what the VM said, or that the check timed out. */
  function codexPill(answer: ProviderStatusDto['codex']) {
    const unfinished = answer.state === 'unknown' && answer.reason === 'checking'
    return unfinished && read?.run?.expired ? TIMED_OUT : providerPill(answer)
  }

  /**
   * The last-session line: from its own read once that answers, shown whatever the status read
   * did and hidden while its latest refresh failed; until then, from the status read.
   */
  function failedAtFor(
    provider: AgentProviderId,
    answer: ProviderStatusDto[AgentProviderId] | undefined,
  ) {
    if (failures.isError) {
      return null
    }
    if (failures.data) {
      return failures.data[provider]?.failed_at ?? null
    }
    return query.isError ? null : (answer?.last_sign_in_failure?.failed_at ?? null)
  }

  /**
   * The worker's answer for a provider's subscription, unless the server's records say it was
   * removed: the records are as new as the settings, and the worker's answer may come from a
   * read that began before them.
   */
  function subscriptionAnswer(provider: AgentProviderId) {
    const answer = read?.status[provider]
    const removed = read?.status.credentials?.[provider].subscription === null
    if (!answer || !removed || answer.state === 'unknown') {
      return answer
    }
    const { checked_at, last_sign_in_failure } = answer

    return provider === 'codex'
      ? { state: 'signed_out' as const, checked_at, refreshing: false, last_sign_in_failure }
      : { state: 'not_saved' as const, checked_at, last_sign_in_failure }
  }

  function cardStatus(provider: AgentProviderId): ProviderCardStatus {
    const answer = subscriptionAnswer(provider)
    const failedAt = failedAtFor(provider, answer)
    const savedAt = answer?.state === 'saved' ? answer.saved_at : null
    // Only Codex has a check that runs in the VM; Claude is read on every request.
    const checks = provider === 'codex'
    const quiet = { savedAt: null, checkedAt: null, announcement: '', failedAt }
    if (changeShown(provider)) {
      // The outcome of a saved change is the VM's to report.
      return { ...quiet, pill: checkingPill(), refreshing: false, announcement: '' }
    }
    if (query.isError || !answer) {
      const pill = query.isError && !fetching ? READ_FAILED : checkingPill()
      const announcement = announce(checks, false, pill)
      return { ...quiet, pill, refreshing: false, announcement }
    }
    const pill = checks ? codexPill(answer as ProviderStatusDto['codex']) : providerPill(answer)
    const known = answer.state !== 'unknown'
    const checkedAt = checks && known ? answer.checked_at : null
    // Check again keeps the known pill and says beside it that a check runs.
    const refreshing = checks && known && (checkingNow[provider] || waiting)
    return {
      pill,
      savedAt,
      checkedAt,
      refreshing,
      announcement: announce(checks, refreshing, pill),
      failedAt,
    }
  }

  /**
   * Codex's check, as a screen reader hears it: that it runs, then the outcome its card shows,
   * including a failed read or a run that stopped waiting.
   */
  function announce(checks: boolean, refreshing: boolean, pill: ProviderPill) {
    if (!checks) {
      return ''
    }
    if (query.isError) {
      return `Codex: ${READ_FAILED.word}`
    }
    if (refreshing || waiting) {
      return CHECKING_CODEX
    }
    if (read?.run?.expired) {
      return 'Codex check didn’t finish in time'
    }
    return read?.run?.ended ? `Codex checked: ${pill.word}` : ''
  }

  /** The API key in use for a provider, as the last read's VM answer describes it. */
  function keyStatus(provider: AgentProviderId): KeyCardStatus {
    const answer = read?.status[provider]
    const quiet = { savedAt: null, checkedAt: null, refusedAt: null }
    if (changeShown(provider)) {
      // A save changed this provider's credentials: the last read describes the key before it.
      return { ...quiet, pill: checkingPill() }
    }
    if (query.isError || !answer) {
      return { ...quiet, pill: query.isError && !fetching ? READ_FAILED : checkingPill() }
    }
    const key = read?.status.credentials?.[provider].api_key
    const pill = keyPill(key, answer)
    if (!key) {
      return { ...quiet, pill }
    }
    const refusedAt = key.state === 'refused' ? key.checked_at : null
    return { pill, savedAt: key.saved_at, checkedAt: key.checked_at, refusedAt }
  }

  /** What is in place for a provider, by the credentials the server has in use, else its status. */
  function inPlace(provider: AgentProviderId): CredentialsInPlace {
    if (query.isError || !read) {
      return {
        subscription: undefined,
        api_key: undefined,
        version: { subscription: undefined, api_key: undefined },
      }
    }
    const inUse = read.status.credentials?.[provider]
    const subscription =
      inUse?.subscription === undefined
        ? SUBSCRIPTION_IN_PLACE[read.status[provider].state]
        : inUse.subscription !== null

    return {
      subscription,
      api_key: inUse ? inUse.api_key.version_id !== null : undefined,
      version: { subscription: inUse?.subscription, api_key: inUse?.api_key.version_id },
    }
  }

  // What kind of profile this is doesn't depend on how new the status is.
  const claude = held?.status.claude
  // A worker that gave no answer says nothing of the profile; any other answer is the worker's.
  const answered =
    claude !== undefined && !(claude.state === 'unknown' && claude.reason === 'worker_unavailable')
  const hostAnswer = answered
    ? claude.state === 'unknown' && claude.reason === 'not_configured'
    : undefined
  // The server sends its credential records only for a profile with an agent VM
  // (`readProviderStatus` in the intake server's provider status service).
  const noVmNow = held?.status.credentials ? false : hostAnswer
  // The profile doesn't change while the server runs, so the last answer stands through reads
  // that say nothing of it.
  if (noVmNow !== undefined && noVmNow !== knownNoVm) {
    setKnownNoVm(noVmNow)
  }

  return {
    claude: cardStatus('claude'),
    codex: cardStatus('codex'),
    keys: { claude: keyStatus('claude'), codex: keyStatus('codex') },
    inPlace: { claude: inPlace('claude'), codex: inPlace('codex') },
    /** The last status read failed: nothing is reading what is unknown. */
    readFailed: query.isError,
    /** The newest settings revision a save told this browser of. */
    knownRevision: learned,
    /**
     * This profile has no agent VM: its agents run on the host. Unknown until the worker has
     * answered a status read, and then kept from the last answer.
     */
    noVm: noVmNow ?? knownNoVm,
    /** Check again is running for the provider. */
    checking: checkingNow,
    checkAgain,
    /** Why the last check of the version in use for a method didn't run, until it is answered. */
    checkProblem: (provider: AgentProviderId, method: CheckedMethod) =>
      refusedChecks[provider][method]?.text ?? null,
    settingsAt,
    credentialsSaved,
  }
}

export type ProviderStatusState = ReturnType<typeof useProviderStatus>
