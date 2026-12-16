import type {
  ClaudeProviderStatusDto,
  CodexProviderStatusDto,
  KeyStatusDto,
  ProviderStatusUnknownReason,
} from '@invimport/contracts'
import type { PillTone } from '#/components/ui'

/** One provider's answer from the read-only status, or what a confirmed sign-in change showed. */
export type ProviderState = ClaudeProviderStatusDto['state'] | CodexProviderStatusDto['state']

/** What a provider card's pill says: only what the agent VM can report. */
export type ProviderPill = { word: string; tone: PillTone; glyph: string }

const CHECKING: ProviderPill = { word: 'Checking…', tone: 'outline', glyph: '⟳' }

const STATE_PILL: Record<Exclude<ProviderState, 'unknown'>, ProviderPill> = {
  saved: { word: 'Token saved', tone: 'ok', glyph: '✓' },
  not_saved: { word: 'No token', tone: 'outline', glyph: '–' },
  signed_in: { word: 'Signed in', tone: 'ok', glyph: '✓' },
  signing_in: { word: 'Signing in', tone: 'acc', glyph: '⟳' },
  signed_out: { word: 'Not signed in', tone: 'outline', glyph: '–' },
}

/** A Codex check the card waited for didn't finish before it stopped waiting. */
export const TIMED_OUT: ProviderPill = { word: 'Status timed out', tone: 'warn', glyph: '!' }

/** Each reason the status couldn't be read; none of them means signed out. */
const UNKNOWN_WORD: Record<Exclude<ProviderStatusUnknownReason, 'checking'>, string> = {
  vm_unreachable: 'Can’t reach the agent VM',
  guest_outdated: 'Agent VM needs an update',
  busy: 'Agent VM busy',
  timeout: TIMED_OUT.word,
  service_unavailable: 'Sign-in service not running',
  worker_unavailable: 'Session worker not answering',
  not_configured: 'No agent VM in this profile',
}

/** The status route itself failed, so nothing is known about either provider. */
export const READ_FAILED: ProviderPill = { word: 'Status unavailable', tone: 'warn', glyph: '!' }

/** The pill for "Checking…": a read under way, or one the VM hasn't finished yet. */
export function checkingPill() {
  return CHECKING
}

/** The pill for one provider's answer. A reason not known to this build reads as unavailable. */
export function providerPill(
  status: ClaudeProviderStatusDto | CodexProviderStatusDto,
): ProviderPill {
  if (status.state !== 'unknown') {
    return STATE_PILL[status.state]
  }
  // A VM still working on its first answer is checking, not failing.
  if (status.reason === 'checking') {
    return CHECKING
  }
  const word = UNKNOWN_WORD[status.reason] ?? READ_FAILED.word
  return { word, tone: 'warn', glyph: '!' }
}

/** A confirmed state the card shows until the VM's own status catches up. */
export function confirmedPill(state: Exclude<ProviderState, 'unknown'>) {
  return STATE_PILL[state]
}

const KEY_PILL: Record<Exclude<KeyStatusDto['state'], 'unknown'>, ProviderPill> = {
  saved: { word: 'Key saved', tone: 'ok', glyph: '✓' },
  not_saved: { word: 'No key', tone: 'outline', glyph: '–' },
  refused: { word: 'Key rejected', tone: 'bad', glyph: '×' },
}

/** The agent VM holds a key in use but couldn't say whether its provider takes it. */
export const KEY_NOT_CHECKED: ProviderPill = { word: 'Key not checked', tone: 'warn', glyph: '!' }

/**
 * The reasons that mean the VM or its worker can't be asked at all. The others (a busy or stalled
 * sign-in service, a check still running) belong to the subscription sign-in alone.
 */
const VM_WIDE: ReadonlySet<ProviderStatusUnknownReason> = new Set([
  'vm_unreachable',
  'guest_outdated',
  'worker_unavailable',
  'not_configured',
])

/** No key was chosen for the method: the server has no version to ask the VM about. */
export const KEY_NONE_CHOSEN: ProviderPill = { word: 'No key chosen', tone: 'outline', glyph: '–' }

/** No agent VM holds this profile's keys, and the status can't say whether the host has one. */
export const KEY_ELSEWHERE: ProviderPill = {
  word: 'Host key not checked',
  tone: 'outline',
  glyph: '–',
}

/**
 * The pill for a provider's API key. `key` is absent where no agent VM holds keys. A key with no
 * answer takes the provider's reason only when that reason is the VM's own.
 */
export function keyPill(
  key: KeyStatusDto | undefined,
  provider: ClaudeProviderStatusDto | CodexProviderStatusDto,
): ProviderPill {
  if (!key) {
    return KEY_ELSEWHERE
  }
  if (key.state !== 'unknown') {
    return KEY_PILL[key.state]
  }
  // Only a reason that puts the whole VM out of reach says anything of the key.
  if (provider.state === 'unknown' && VM_WIDE.has(provider.reason)) {
    return providerPill(provider)
  }
  // Nothing was chosen for this method through the app, so there was no version to check.
  return key.version_id === null ? KEY_NONE_CHOSEN : KEY_NOT_CHECKED
}

/** Whether a pill reports a check that failed, where the card offers Check again. */
export function checkFailed(pill: ProviderPill) {
  return pill.tone === 'warn'
}
