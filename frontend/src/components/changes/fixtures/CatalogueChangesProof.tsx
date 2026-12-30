import type { ManualRunDto, ManualWorkspaceDto } from '@invimport/contracts'
import { GlobalStyle } from '#/components/GlobalStyle'
import { Main } from '#/components/AppLayout'
import { ServerStateProvider } from '#/components/query/ServerStateProvider'
import { ApprovalCheck } from '#/components/review/ApprovalCheck'
import { PageStack } from '#/components/ui'
import { Added } from '#/components/changes/Added'
import { PreparationTreeView } from '#/components/changes/PreparationTreeView'
import { ReadyToAdd } from '#/components/changes/ReadyToAdd'
import { withCatalogueDetails } from '#/changes/catalogue-rows'
import { categoryTree } from '#/changes/model'
import {
  BARCODE_KEY,
  KEYS,
  LOST,
  NOT_MADE,
  contradictedStock,
  differing,
  LOT,
  PARAMETER_KEY,
  catalogueBatch,
  catalogueIssues,
  catalogueNodes,
  cataloguePreview,
  catalogueRun,
  categoryDeleted,
  changedBefore,
  madeBefore,
  refusal,
  valueIssue,
} from './catalogue-round'

/**
 * Owned browser fixture for the catalogue records a round creates, one state under another:
 * blocked, as a Tree, rounds with a lost, a refused, a ruled-out and changed creates, a stock item
 * that may be the lost one, a named record that differs and an answered create, then ready By type.
 * Nothing reaches an API, provider or InvenTree.
 */
const scope = {
  origin: location.origin,
  actorId: catalogueBatch.actor_id,
  targetId: 'b0000000-0000-4000-8000-00000000000b',
  targetContextId: catalogueBatch.target_context_id,
}
const OWNED = {
  writes: 'owned_test' as const,
  label: null,
  writer: null,
  stockDetails: true,
  purchaseOrders: false,
}

const workspace = (runs: ManualRunDto[]) =>
  ({
    lots: [{ lot_id: LOT, reviewed: true, issues: [] }],
    runs,
    preparations: runs.length ? [] : [cataloguePreview],
    preparations_truncated: false,
  }) as unknown as ManualWorkspaceDto

const round = (n: number, results: Parameters<typeof catalogueRun>[0]): ManualRunDto => ({
  ...catalogueRun(results),
  run_id: `60000000-0000-4000-8000-00000000000${n}`,
  round_number: String(n),
})

const rounds = [
  round(1, { ...madeBefore(KEYS.maker), [KEYS.maker]: LOST }),
  round(2, { ...madeBefore(KEYS.accessTime), [KEYS.accessTime]: refusal('units') }),
  round(3, categoryDeleted()),
  round(4, changedBefore(PARAMETER_KEY, 'accessTime', 'maker')),
  round(5, { ...madeBefore(BARCODE_KEY), [LOT]: contradictedStock }),
  round(6, { ...madeBefore(KEYS.accessTime), [KEYS.accessTime]: differing }),
  round(7, { ...madeBefore(KEYS.maker), [KEYS.maker]: NOT_MADE }),
]

const nothing = () => undefined

export function CatalogueChangesProof() {
  return (
    <ServerStateProvider scope={scope}>
      <GlobalStyle />
      <Main>
        <PageStack>
          <ApprovalCheck batch={catalogueBatch} issues={catalogueIssues} />
          <ApprovalCheck batch={catalogueBatch} issues={[valueIssue]} />
          <PreparationTreeView
            label="By category"
            items={categoryTree(withCatalogueDetails(catalogueNodes, cataloguePreview))}
          />
          <Added
            batch={catalogueBatch}
            workspace={workspace(rounds)}
            busy={false}
            command={nothing}
            targetUrl="https://inventree.example.test/"
            writesTo={OWNED}
          />
          <ReadyToAdd
            batch={catalogueBatch}
            workspace={workspace([])}
            preview={cataloguePreview}
            busy={false}
            choose={nothing}
            prepareLots={nothing}
            approve={nothing}
            readTree={async () => ({
              preparation_id: cataloguePreview.id,
              plan_version: 'bench-effects-plan/5',
              nodes: catalogueNodes,
              complete: true,
            })}
            writesTo={OWNED}
          />
        </PageStack>
      </Main>
    </ServerStateProvider>
  )
}
