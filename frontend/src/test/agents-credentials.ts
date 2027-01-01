// Support shared by the AgentsSection credential component tests.

import { fireEvent, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect } from 'vitest'
import {
  apiJson,
  CODEX_HOLD_STATUS,
  CODEX_HOLDS,
  codexHeld,
  codexStarted,
  RELEASE,
  sentCalls,
} from '#/test/credential-api'
import { globalFetch, send, type Api } from '#/test/agents-section'

/** Each check's answer, in order. Releases and a sign-in's own routes are always answered. */
export const credentialChecks: Response[] = []

export const API_KEY = `sk-ant-api03-${'a'.repeat(24)}`

/** Answers hold routes, and takes each check from `credentialChecks`. */
export function installCredentialChecks() {
  beforeEach(() => {
    credentialChecks.length = 0
    send.mockImplementation(async (...request) => {
      const [call] = sentCalls({ mock: { calls: [request] } })
      const body = call?.body ?? {}
      if (call?.path === RELEASE) {
        return apiJson({ hold_id: body.hold_id, released: true })
      }
      if (call?.path === CODEX_HOLD_STATUS) {
        return codexHeld(9)
      }
      if (call?.path === CODEX_HOLDS) {
        return codexStarted(1)
      }
      const answer = credentialChecks.shift()
      if (!answer) {
        throw new Error('unexpected_check')
      }

      return answer
    })
  })

  afterEach(() => {
    // The dialogs reach the VM only through the intake API client, never a fetch of their own.
    expect(globalFetch).not.toHaveBeenCalled()
    for (const call of sentCalls(send)) {
      expect(call.path).toMatch(/^\/api\/v1\/agents\/credentials\/holds/)
    }
  })
}

/** The credential row of one provider's card. */
export function credentialRow(provider: 'Claude' | 'Codex') {
  const card = within(screen.getByRole('group', { name: provider }))

  return within(card.getByRole('group', { name: `${provider} credential` }))
}

/** The credential changes of the newest save. */
export function savedCredentials(api: Api) {
  return api.saveSettings.mock.calls.at(-1)?.[0].credentials
}

/** Checks a pasted key in the open dialog and takes its hold into the draft. */
export async function useKey(text: string) {
  fireEvent.change(screen.getByLabelText('API key'), { target: { value: text } })
  fireEvent.click(screen.getByRole('button', { name: 'Check key' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Use this key' }))
}
