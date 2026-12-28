import type { SignInBootstrapDto } from '@invimport/contracts'
import { signInBootstrapReply } from '@invimport/contracts/testing'
import { vi } from 'vitest'
import { NEW_PAGE, nextAccess, type AccessEvent, type PageAccess } from '#/access/page-access'
import type { AccessControl } from '#/context'

/** A page's access after these bootstrap answers and events. */
export function pageAfter(
  ...steps: (SignInBootstrapDto['status'] | Partial<SignInBootstrapDto> | AccessEvent)[]
): PageAccess {
  return steps
    .map((step): AccessEvent => {
      if (typeof step === 'object' && 'type' in step) {
        return step
      }
      const overrides = typeof step === 'string' ? { status: step } : step
      return { type: 'answered', answer: signInBootstrapReply(overrides) }
    })
    .reduce(nextAccess, NEW_PAGE)
}

/** What `useAccess` gives the pages, with every action a spy. */
export function accessControl(overrides: Partial<AccessControl> = {}): AccessControl {
  return {
    page: NEW_PAGE,
    attempt: { phase: 'idle' },
    unsaved: () => false,
    checking: false,
    signOutState: 'idle',
    signIn: vi.fn(),
    checkAgain: vi.fn(),
    signOut: vi.fn(),
    discard: vi.fn(),
    reload: vi.fn(),
    ...overrides,
  }
}
