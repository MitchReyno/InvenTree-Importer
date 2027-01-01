import { vi } from 'vitest'
import type { ComposerGate } from '#/components/processing/session/SessionComposer'

/** A message box's gate with a settled Processing read, and nothing in the way. */
export function composerGate(overrides: Partial<ComposerGate> = {}): ComposerGate {
  return { readyNow: () => true, startFresh: vi.fn(), ...overrides }
}
