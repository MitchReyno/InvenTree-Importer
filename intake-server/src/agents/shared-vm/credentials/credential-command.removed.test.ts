import { assert, describe, test } from 'vitest'
import {
  credentialCommand,
  guestCommandAnswer,
  type CredentialCommand,
  type GuestCommandAnswer,
} from './credential-command.ts'

describe('shared-vm-removed-credential-commands', () => {
  const revision = '20000000-0000-4000-8000-000000000001'
  const token = 'sk-ant-oat01-removed-command-sentinel'
  const loginId = 'be8d5568-670e-4618-a98a-557c7c7862d0'
  const owner = '11111111-1111-4111-8111-111111111111'
  const fact = { version_id: 'a'.repeat(32), epoch: 'e'.repeat(32), generation: 1 }

  test('the guest refuses the commands that changed a credential at once', () => {
    const removed = [
      { provider: 'claude', action: 'read' },
      { provider: 'claude', action: 'save', revision, token },
      { provider: 'claude', action: 'remove', revision },
      { provider: 'codex', action: 'status' },
      { provider: 'codex', action: 'status', login_id: loginId },
      { provider: 'codex', action: 'start' },
      { provider: 'codex', action: 'cancel', login_id: loginId },
      { provider: 'codex', action: 'disconnect' },
    ] as const
    for (const command of removed) {
      assert.throws(
        () => credentialCommand(command.provider, command),
        /invalid_credential_command/,
        `${command.provider} ${command.action}`,
      )
    }

    // The commands beside them are still taken.
    const check: CredentialCommand = {
      provider: 'claude',
      action: 'check',
      kind: 'token',
      token,
      owner_id: owner,
    }
    assert.deepEqual(credentialCommand('claude', check), check)
    const start: CredentialCommand = {
      provider: 'codex',
      action: 'start_sign_in_hold',
      owner_id: owner,
    }
    assert.deepEqual(credentialCommand('codex', start), start)
  })

  test('an answer only those commands gave is refused, so a guest that sends one is not believed', () => {
    const removed = [
      { provider: 'claude', outcome: 'read', saved: true, revision, default: fact },
      { provider: 'claude', outcome: 'saved', revision, default: fact },
      { provider: 'claude', outcome: 'removed', revision, default: fact },
      { provider: 'claude', outcome: 'stale' },
      { provider: 'codex', outcome: 'connected', default: fact },
    ] as const
    for (const answer of removed) {
      assert.throws(
        () => guestCommandAnswer(answer.provider, answer),
        /invalid_credential_answer/,
        `${answer.provider} ${answer.outcome}`,
      )
    }

    // A cancelled hold login still answers `disconnected`.
    const cancelled: GuestCommandAnswer = {
      provider: 'codex',
      outcome: 'disconnected',
      default: fact,
    }
    assert.deepEqual(guestCommandAnswer('codex', cancelled), cancelled)
  })
})
