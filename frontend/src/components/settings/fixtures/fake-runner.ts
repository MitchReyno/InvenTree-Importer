import { IntakeRequestError } from '@invimport/contracts/client'

/**
 * The fixture's stand-in for the agent VM: the read-only provider status, and the credential
 * commands the sign-in dialogs send through the intake API. Staged for the demo: a Claude token
 * saves when its shape is right, and a ChatGPT sign-in is confirmed on the third status read after a start.
 */
export const fakeVm = {
  claudeSaved: true,
  claudeSavedAt: '2026-11-24T02:10:00.000Z' as string | null,
  claudeRevision: 1,
  codex: 'disconnected' as 'disconnected' | 'pending' | 'connected',
  polls: 0,
  /** When the VM last checked Codex, and when a check it is running finishes. */
  codexCheckedAt: Date.now() - 4 * 60_000,
  codexCheckEndsAt: 0,
  /** A sign-in change forgot the last check, and none has finished since. */
  codexForgotten: false,
}

/** How long the fake VM's Codex check takes, like `account/read` on the real one. */
const CODEX_CHECK_MS = 1500

/** Check again: the fake VM starts a Codex check unless one is running. */
export function fakeCodexCheck() {
  if (Date.now() >= fakeVm.codexCheckEndsAt) {
    fakeVm.codexCheckEndsAt = Date.now() + CODEX_CHECK_MS
  }
}

/** The read-only status the intake API reports, from the fake VM's state. */
export function fakeProviderStatus() {
  const now = Date.now()
  if (fakeVm.codexCheckEndsAt && now >= fakeVm.codexCheckEndsAt) {
    fakeVm.codexCheckedAt = fakeVm.codexCheckEndsAt
    fakeVm.codexCheckEndsAt = 0
    fakeVm.codexForgotten = false
  }
  const checkedAt = new Date(now).toISOString()
  const codexState = { disconnected: 'signed_out', pending: 'signing_in', connected: 'signed_in' }[
    fakeVm.codex
  ] as 'signed_out' | 'signing_in' | 'signed_in'
  const codexChecking = fakeVm.codexForgotten && fakeVm.codex === 'connected'
  return {
    claude: fakeVm.claudeSaved
      ? {
          state: 'saved' as const,
          saved_at: fakeVm.claudeSavedAt,
          checked_at: checkedAt,
          last_sign_in_failure: {
            attempt_id: '70000000-0000-4000-8000-000000000007',
            failure_id: '71000000-0000-4000-8000-000000000007',
            failed_at: '2026-11-23T21:40:00.000Z',
          },
        }
      : { state: 'not_saved' as const, checked_at: checkedAt, last_sign_in_failure: null },
    codex: codexChecking
      ? { state: 'unknown' as const, reason: 'checking' as const, last_sign_in_failure: null }
      : {
          state: codexState,
          // A pending login is read from memory, so it is as of now.
          checked_at: new Date(fakeVm.codex === 'pending' ? now : fakeVm.codexCheckedAt).toISOString(),
          refreshing: fakeVm.codexCheckEndsAt > now,
          last_sign_in_failure: null,
        },
    read_at: checkedAt,
  }
}

const LOGIN_ID = '6d1f2a40-0000-4000-8000-000000000001'
const DEVICE_URL = 'https://auth.openai.com/codex/device'

/** How long the fake VM takes over a credential command. */
const COMMAND_MS = 500

const commandDelay = () => new Promise((resolve) => setTimeout(resolve, COMMAND_MS))

/** The revision as the intake API names it: an id, never the token. */
function revisionId() {
  return `7a000000-0000-4000-8000-${String(fakeVm.claudeRevision).padStart(12, '0')}`
}

/** The dialogs' credential commands, as the in-memory agents client answers them. */
export const fakeCredentialCommands = {
  claudeCredential: async () => {
    await commandDelay()
    return { saved: fakeVm.claudeSaved, revision: revisionId() }
  },
  changeClaudeCredential: async (input: { action: 'save' | 'remove'; revision: string }) => {
    await commandDelay()
    if (input.revision !== revisionId()) {
      throw new IntakeRequestError(409, 'credential_revision_conflict')
    }
    fakeVm.claudeSaved = input.action === 'save'
    if (input.action === 'save') {
      fakeVm.claudeSavedAt = new Date().toISOString()
    }
    fakeVm.claudeRevision += 1
    return { outcome: input.action === 'save' ? 'saved' : 'removed', revision: revisionId() }
  },
  codexSignIn: async (input: { action: 'start' | 'cancel' | 'disconnect' }) => {
    await commandDelay()
    if (input.action === 'start') {
      fakeVm.codex = 'pending'
      fakeVm.polls = 0
      return { state: 'pending', login_id: LOGIN_ID, verification_url: DEVICE_URL }
    }
    fakeVm.codex = 'disconnected'
    return input.action === 'cancel'
      ? { state: 'disconnected', login_id: LOGIN_ID }
      : { state: 'disconnected' }
  },
  codexSignInStatus: async () => {
    await commandDelay()
    if (fakeVm.codex === 'pending') {
      fakeVm.polls += 1
      if (fakeVm.polls >= 3) {
        fakeVm.codex = 'connected'
        // Like the real VM, a sign-in forgets the last check, so the next reads say checking.
        fakeVm.codexForgotten = true
        fakeVm.codexCheckEndsAt = Date.now() + CODEX_CHECK_MS
      }
    }
    if (fakeVm.codex === 'pending') {
      return {
        state: 'pending',
        login_id: LOGIN_ID,
        verification_url: DEVICE_URL,
        user_code: 'BENCH-4821',
      }
    }
    return { state: fakeVm.codex }
  },
}
