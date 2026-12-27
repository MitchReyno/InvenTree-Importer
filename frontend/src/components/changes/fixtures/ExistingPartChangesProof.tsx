import type { ManualRunDto, ManualWorkspaceDto } from '@invimport/contracts'
import { GlobalStyle } from '#/components/GlobalStyle'
import { Main } from '#/components/AppLayout'
import { ServerStateProvider } from '#/components/query/ServerStateProvider'
import { ApprovalCheck } from '#/components/review/ApprovalCheck'
import { PageStack } from '#/components/ui'
import { Added } from '#/components/changes/Added'
import { ReadyToAdd } from '#/components/changes/ReadyToAdd'
import { LOST, NOT_MADE, kept, refusal } from './catalogue-round'
import {
  LOT,
  MADE,
  partBatch,
  partIssues,
  partNodes,
  partPreview,
  partRun,
  type Results,
  DIFFERS,
} from './existing-part-round'

/**
 * Owned browser fixture for changes to an existing Part: blocked, rounds that made them, found them
 * overtaken, lost one, were refused and were answered, then ready By type. Nothing reaches an API, provider or InvenTree.
 */
const scope = {
  origin: location.origin,
  actorId: partBatch.actor_id,
  targetId: 'b0000000-0000-4000-8000-00000000000b',
  targetContextId: partBatch.target_context_id,
}
const OWNED = { writes: 'owned_test' as const, label: null, writer: null, stockDetails: true }

const workspace = (runs: ManualRunDto[]) =>
  ({
    lots: [{ lot_id: LOT, reviewed: true, issues: [] }],
    runs,
    preparations: runs.length ? [] : [partPreview],
    preparations_truncated: false,
  }) as unknown as ManualWorkspaceDto

const round = (n: number, results: Results): ManualRunDto => ({
  ...partRun(results),
  run_id: `60000000-0000-4000-8000-00000000000${n}`,
  round_number: String(n),
})

const rounds = [
  round(1, MADE),
  round(2, {
    ...MADE,
    tolerance: {
      conflict: 'existing_value_changed',
      existing_record: { pk: '3001', value: '2%' },
    },
    manufacturerPart: {
      conflict: 'manufacturer_part_present',
      existing_record: { pk: '8001', value: 'RC-OTHER' },
    },
    supplierPart: {},
  }),
  round(3, {
    ...MADE,
    manufacturerPart: LOST,
    supplierPart: {},
  }),
  round(4, {
    ...MADE,
    tolerance: { ...refusal('data'), remote_pks: ['3001'] },
    grade: DIFFERS,
    manufacturerPart: refusal(),
    supplierPart: {},
  }),
  round(5, { ...MADE, tolerance: kept('3001'), manufacturerPart: NOT_MADE, supplierPart: {} }),
  round(6, { ...MADE, manufacturerPart: kept('8101'), supplierPart: {} }),
]

const nothing = () => undefined

export function ExistingPartChangesProof() {
  return (
    <ServerStateProvider scope={scope}>
      <GlobalStyle />
      <Main>
        <PageStack>
          <ApprovalCheck batch={partBatch} issues={partIssues} />
          <Added
            batch={partBatch}
            workspace={workspace(rounds)}
            busy={false}
            command={nothing}
            targetUrl="https://inventree.example.test/"
            writesTo={OWNED}
          />
          <ReadyToAdd
            batch={partBatch}
            workspace={workspace([])}
            preview={partPreview}
            busy={false}
            choose={nothing}
            prepareLots={nothing}
            approve={nothing}
            readTree={async () => ({
              preparation_id: partPreview.id,
              plan_version: 'bench-effects-plan/5',
              nodes: partNodes,
              complete: true,
            })}
            writesTo={OWNED}
          />
        </PageStack>
      </Main>
    </ServerStateProvider>
  )
}
