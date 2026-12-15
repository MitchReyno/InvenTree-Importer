// Records the supported-effect journal's service and repositories share.
import type { Pool } from 'pg'

import type { supportedRecoveries } from '#/execution/schema.ts'

import type { EffectsPlan } from './effects-plan.ts'

export interface SupportedJournalContext {
  pool: Pool
  runId: string
  plan: EffectsPlan
  health: () => Promise<void>
}

export type SupportedRecovery = typeof supportedRecoveries.$inferSelect

export type SupportedRequestKind = 'read' | 'create' | 'verify'
