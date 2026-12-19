import {
  CLAUDE_API_KEY_PATTERN,
  CLAUDE_TOKEN_PATTERN,
  OPENAI_API_KEY_PATTERN,
  type AgentProviderId,
  type CredentialCheckDto,
} from '@invimport/contracts'
import { notSentReason, refusalReason, type CredentialFailure } from './credential-failure'

/** A credential the operator pastes for the agent VM to check: a token or a key. */
export type PastedKind =
  { provider: 'claude'; method: 'subscription' } | { provider: AgentProviderId; method: 'api_key' }

type KindText = {
  title: string
  /** "token" or "key". */
  noun: 'token' | 'key'
  /** Names the field. */
  field: string
  /** Who accepts or refuses it. */
  vendor: string
  pattern: RegExp
  /** What a pasted text of the other sign-in method's shape gets. */
  otherMethod: { pattern: RegExp; problem: string }
}

const CLAUDE_TOKEN = new RegExp(CLAUDE_TOKEN_PATTERN)
const CLAUDE_KEY = new RegExp(CLAUDE_API_KEY_PATTERN)
const OPENAI_KEY = new RegExp(OPENAI_API_KEY_PATTERN)

const TEXT = {
  'claude.subscription': {
    title: 'Claude subscription token',
    noun: 'token',
    field: 'Subscription token',
    vendor: 'Anthropic',
    pattern: CLAUDE_TOKEN,
    otherMethod: {
      pattern: /^sk-ant-(?!oat|admin)/,
      problem:
        'That looks like an API key, not a subscription token. Ensure the token you provide is generated using the instructions above, or switch to API key authentication.',
    },
  },
  'claude.api_key': {
    title: 'Claude API key',
    noun: 'key',
    field: 'API key',
    vendor: 'Anthropic',
    pattern: CLAUDE_KEY,
    otherMethod: {
      pattern: /^sk-ant-oat/,
      problem:
        'That looks like a subscription token, not an API key. Ensure the key you provide is generated using the instructions above, or switch to subscription token authentication.',
    },
  },
  'codex.api_key': {
    title: 'Codex API key',
    noun: 'key',
    field: 'API key',
    vendor: 'OpenAI',
    pattern: OPENAI_KEY,
    otherMethod: {
      pattern: /^sk-ant-/,
      problem:
        'That looks like an Anthropic credential, not an OpenAI API key. Ensure the key you provide is generated using the instructions above.',
    },
  },
} satisfies Record<string, KindText>

export type PastedKindKey = keyof typeof TEXT

export function kindKey(kind: PastedKind): PastedKindKey {
  if (kind.method === 'subscription') {
    return 'claude.subscription'
  }

  return kind.provider === 'claude' ? 'claude.api_key' : 'codex.api_key'
}

export function kindText(kind: PastedKind): KindText {
  return TEXT[kindKey(kind)]
}

/** Why a pasted text can't be the credential, before anything is sent; undefined when it can. */
export function shapeProblem(kind: PastedKind, pasted: string) {
  const text = kindText(kind)
  if (pasted === '') {
    return `Paste the ${text.noun} first.`
  }
  if (text.pattern.test(pasted)) {
    return undefined
  }
  if (text.otherMethod.pattern.test(pasted)) {
    return text.otherMethod.problem
  }

  return `That doesn’t look like a ${text.noun}. Copy it whole, with nothing before or after it.`
}

/** The check request for a pasted text; `idempotencyKey` is kept for a resend of the same text. */
export function checkRequest(
  kind: PastedKind,
  pasted: string,
  idempotencyKey: string,
): CredentialCheckDto {
  if (kind.method === 'subscription') {
    return {
      idempotency_key: idempotencyKey,
      provider: 'claude',
      authentication: 'subscription',
      token: pasted,
    }
  }

  return {
    idempotency_key: idempotencyKey,
    provider: kind.provider,
    authentication: 'api_key',
    key: pasted,
  }
}

/**
 * A check that offered nothing: whether the same text is worth sending again, and whether no
 * answer came, so the agent VM may hold it.
 */
export type CheckProblem = { text: string; again: boolean }

/** Why the agent VM holds no checked credential after a failed check. */
export function checkProblem(kind: PastedKind, failure: CredentialFailure): CheckProblem {
  const { noun, vendor } = kindText(kind)
  if (failure.kind === 'not_sent') {
    return { text: notSentReason(failure.block, 'sign-ins'), again: false }
  }
  if (failure.kind === 'boundary') {
    return {
      text: `Intake’s database was restored while the ${noun} was checked. Once the restored data loads, check it again.`,
      again: false,
    }
  }
  if (failure.kind === 'unknown') {
    return {
      text: `The check didn’t answer. Check the ${noun} again.`,
      again: true,
    }
  }
  if (failure.kind === 'spent') {
    return { text: `The check’s answer was lost. Check the ${noun} again.`, again: true }
  }
  if (failure.code === 'credential_refused') {
    return {
      text: `Invalid ${noun}: ${vendor} refused it. Ensure the ${noun} you provide is generated using the instructions above. Nothing saved has changed.`,
      again: true,
    }
  }
  if (failure.code === 'credential_hold_limit') {
    return {
      text: `Too many checked ${noun}s are waiting to be saved. Save or discard the page’s changes, or try again within the hour.`,
      again: true,
    }
  }
  if (failure.code === 'credential_version_limit') {
    return {
      text: `The agent VM has no room for another ${noun} just now. Try again in a few minutes.`,
      again: true,
    }
  }

  return { text: refusalReason(failure.code), again: true }
}
