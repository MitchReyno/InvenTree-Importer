import { testId } from '@invimport/contracts/testing'
import type { TestHooks } from '@invimport/test-kit'
import type { ApplyDependencies } from '#/execution/apply.service.ts'
import type { ExecutablePlan } from '#/execution/media-plan.ts'
import { inventoryTransport, type TargetProfile } from '#/inventory/transport.ts'
import { fakeExecutor, STOCK_PLAN, type FakeExecutor } from './fake-executor.ts'
import { fakeStockServer, type AnswerInstead } from './fake-stock-server.ts'

/** The runner's profile of the owned server at `origin`. */
export const ownedProfile = (
  origin: string,
  plan: Pick<ExecutablePlan, 'targetId' | 'contextId'> = STOCK_PLAN,
): TargetProfile => ({
  kind: 'owned-disposable',
  targetId: plan.targetId,
  contextId: plan.contextId,
  origin,
  protectedOrigins: ['https://protected.invalid'],
  credential: 'owned-fake-token',
  attachmentCapability: 'owned-fake-media/1',
})

/** The photo of the media plan, which the upload store holds. */
export const PHOTO_BYTES = Buffer.from('photo')

/**
 * An approved run, the server it writes to and what its runner is given: a claim that holds, a
 * gate that notes each witness and how many writes had been sent by then, and the photo's bytes.
 */
export async function executorRun(
  t: TestHooks,
  {
    answer,
    refuse,
    ...state
  }: FakeExecutor & { answer?: AnswerInstead; refuse?: AnswerInstead } = {},
) {
  const server = await fakeStockServer(t, answer, refuse)
  const db = fakeExecutor({ ...state, origin: server.origin })
  const witnessed: { intentId: string; sent: number }[] = []
  const profile = ownedProfile(server.origin, db.plan)
  const deps: ApplyDependencies = {
    pool: db.pool,
    writer: { check: async () => undefined },
    gate: {
      requireClaim: async () => undefined,
      check: async () => undefined,
      witness: async (intentId) => {
        witnessed.push({ intentId, sent: server.writes().length })
      },
    },
    claimToken: testId('7', 1),
    profile,
    stopped: () => false,
    mediaStore: { read: async () => PHOTO_BYTES } as unknown as ApplyDependencies['mediaStore'],
  }
  return { ...db, server, witnessed, deps, transport: inventoryTransport(profile) }
}
