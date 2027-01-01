import type { LotFlagDto, ProcessingSnapshotDto } from '@invimport/contracts'
import { IntakeRequestError } from '@invimport/contracts/client'
import { vi } from 'vitest'
import type { ProcessingClient } from '#/processing/types'

const flagId = (n: number) => `f1a90000-0000-4000-8000-${String(n).padStart(12, '0')}`

/** A problem Research flagged about a lot's identity. */
export const problemFlag = (lotId: string, n = 1, more: Partial<LotFlagDto> = {}): LotFlagDto => ({
  id: flagId(n),
  lot_id: lotId,
  kind: 'problem',
  fields: ['identity', 'research'],
  text: 'The datasheet found is for the 0805 size, but the label says 0603.',
  stage: 'research',
  raised_at: '2026-12-20T03:00:00.000Z',
  ...more,
})

export const suggestionFlag = (lotId: string, n = 2, more: Partial<LotFlagDto> = {}) =>
  problemFlag(lotId, n, {
    kind: 'suggestion',
    fields: ['images'],
    text: 'A closer photo of the reel label would confirm the date code.',
    stage: 'images',
    ...more,
  })

/** The server's refusal of a resolution, by code. */
export const refusedFlag = (code: string, status = 409) => new IntakeRequestError(status, code)

/** A Processing client serving `flags`, whose resolutions close them as the server does. */
export function flagsClient(batchId: string, flags: LotFlagDto[]) {
  const held = { flags }
  const client = {
    read: vi.fn(async () => ({ batch_id: batchId, jobs: [] }) as unknown as ProcessingSnapshotDto),
    flags: vi.fn(async () => ({ batch_id: batchId, flags: held.flags })),
    resolveFlag: vi.fn<NonNullable<ProcessingClient['resolveFlag']>>(async (_batch, id) => {
      held.flags = held.flags.filter((flag) => flag.id !== id)
      return { flag_id: id, state: 'resolved' }
    }),
  }
  return { client, held, processing: client as unknown as ProcessingClient }
}
