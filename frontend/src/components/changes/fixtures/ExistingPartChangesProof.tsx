import type { ManualPreviewDto, ManualRunDto } from '@invimport/contracts'
import { GlobalStyle } from '#/components/GlobalStyle'
import { Main } from '#/components/AppLayout'
import { ServerStateProvider } from '#/components/query/ServerStateProvider'
import { ApprovalCheck } from '#/components/review/ApprovalCheck'
import { PageStack } from '#/components/ui'
import { pageData } from '#/test/page-client'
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
const OWNED = {
  writes: 'owned_test' as const,
  label: null,
  writer: null,
  stockDetails: true,
  purchaseOrders: false,
}

/** The round's batch, as Capture reads it. */
const batch = pageData('CaptureSnapshot', partBatch)

const workspace = (runs: ManualRunDto[]) =>
  pageData('ManualWorkspace', {
    batch_id: partBatch.id,
    revision: partBatch.revision,
    supported: true,
    capability: 'owned-fake-effects/5',
    lots: [{ lot_id: LOT, reviewed: true, issues: [] }],
    runs,
    preparations: runs.length ? [] : [partPreview],
    preparations_truncated: false,
    cursor: partBatch.cursor,
  })

type Files = NonNullable<ManualRunDto['record_files']>

/** Two of a round's provenance files, one attached and one as `extra` says. */
const files = (reason: Files['unattached'][number]['reason'], extra: Partial<Files>): Files => ({
  state: 'ended',
  ended: 'failed',
  total: 2,
  attached: 1,
  unattached: [{ model: 'stockitem', pk: '7101', reason }],
  can_attach: extra.state === undefined,
  can_stop: extra.state !== undefined,
  ...extra,
})

const attached = files('not_sent', {
  ended: 'done',
  attached: 2,
  unattached: [],
  can_attach: false,
})

const round = (n: number, results: Results, record_files?: Files): ManualRunDto => ({
  ...partRun(results),
  ...(record_files ? { record_files } : {}),
  run_id: `60000000-0000-4000-8000-00000000000${n}`,
  round_number: String(n),
})

const rounds = [
  round(1, MADE, attached),
  round(
    2,
    {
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
    },
    files('refused', {}),
  ),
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
  round(
    5,
    {
      ...MADE,
      tolerance: kept('3001'),
      manufacturerPart: {
        ...NOT_MADE,
        hand_record: { answer: 'done', answered_at: '2026-12-21T09:30:00.000Z' },
      },
      supplierPart: {},
    },
    files('not_sent', { state: 'queued', ended: null, waiting_on: 'server_version_unreadable' }),
  ),
  round(
    6,
    { ...MADE, manufacturerPart: kept('8101'), supplierPart: {} },
    files('not_sent', { ended: 'stopped' }),
  ),
  round(7, MADE, files('not_sent', { state: 'sending', ended: null })),
]

const COUNTS: ManualPreviewDto['record_file_counts'] = [
  { model: 'part', count: '1' },
  { model: 'manufacturerpart', count: '1' },
  { model: 'supplierpart', count: '1' },
  { model: 'stockitem', count: '1' },
]

const tree = pageData('PreparationTree', {
  preparation_id: partPreview.id,
  plan_version: 'bench-effects-plan/5',
  nodes: partNodes,
  complete: true,
})

const preview = pageData('ManualPreview', { ...partPreview, record_file_counts: COUNTS })

const nothing = () => undefined

export function ExistingPartChangesProof() {
  return (
    <ServerStateProvider scope={scope}>
      <GlobalStyle />
      <Main>
        <PageStack>
          <ApprovalCheck batch={batch} issues={partIssues} />
          <Added
            batch={batch}
            workspace={workspace(rounds)}
            busy={false}
            command={nothing}
            targetUrl="https://inventree.example.test/"
            writesTo={OWNED}
          />
          <ReadyToAdd
            batch={batch}
            workspace={workspace([])}
            preview={preview}
            busy={false}
            choose={nothing}
            prepareLots={nothing}
            approve={nothing}
            readTree={async () => tree}
            writesTo={OWNED}
          />
        </PageStack>
      </Main>
    </ServerStateProvider>
  )
}
