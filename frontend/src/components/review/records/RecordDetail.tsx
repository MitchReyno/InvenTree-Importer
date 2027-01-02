import type { RecordAsk } from '#/processing/agent-requests'
import { useRef, type RefObject } from 'react'
import styled from 'styled-components'
import type { UseQueryResult } from '@tanstack/react-query'
import type {
  BatchRecordDto,
  CapturePartSpecDto,
  CaptureSnapshotDto,
  FieldQuestionDto,
  LotRoundDto,
  RecordExistingValuesDto,
} from '@invimport/contracts'
import type { ExistingValuesState, RecordsClient } from '#/records/useBatchRecords'
import {
  LastChecked,
  Banner,
  Button,
  Link,
  Small,
  ReadState,
  Skeleton,
  RecordStatePill,
  DataTable,
  DescriptionField,
  DESCRIPTION_LIMIT,
  type DataColumn,
  raisedOnField,
} from '#/components/ui'
import { batchHref } from '#/navigation/batch-route'
import { useReportRefreshing } from '#/context'
import { LotFlags } from '#/components/operator/LotFlags'
import { LotRoundNote } from '#/components/operator/LotRoundNote'
import { CategoryCheckNote } from './CategoryCheckNote'
import { ProposedCompanyEditor } from './ProposedCompanyEditor'
import { FIELD_LABELS } from '#/records/field-rows'
import { proposedStart, startCategory } from '#/records/start-category'
import { STATE_LABELS, scopeText, specOf } from '#/records/model'
import { color, radius, space, type } from '#/theme/generated/tokens'
import { BoughtAs } from './BoughtAs'
import { CompanyEditor } from './CompanyEditor'
import { ParameterEditor } from './ParameterEditor'
import { CatalogueDraftEditor } from './CatalogueDraftEditor'
import { DraftOffers } from './DraftOffers'
import { recordScope, referenceKey } from '@invimport/contracts'
import { draftOf } from '#/records/catalogue-drafts'
import { PartDecision } from './PartDecision'
import { PartEditor } from './PartEditor'
import { SourcingEditor } from './SourcingEditor'
import { TemplateEditor } from './TemplateEditor'
import { KeptOutputs } from './KeptOutputs'
import { RecordFields } from './RecordFields'
import { RecordRoundNote } from './RecordRoundNote'
import { RecordDescription } from './RecordDescription'
import { KeptForm } from './KeptForm'
import { LocationDetail } from './LocationDetail'
import { LocationProposal } from './LocationProposal'
import { ProposedValues } from './ProposedValues'
import { DatasheetFetch } from './DatasheetFetch'
import { ExistingPartFills } from './ExistingPartFills'
import { ExistingPartChanges } from './ExistingPartChanges'
import { SupplierDraftNote } from './SupplierDraftNote'
import { StockDetailsEditor } from './StockDetailsEditor'
import type { RecordSave } from './draft'

/** Where other records are edited, for types Records shows but does not edit. */
const EDITED_ELSEWHERE: Partial<Record<BatchRecordDto['type'], string>> = {
  category: 'A category is chosen per Part. Open a Part to move it to another category.',
  location: 'Locations are set on lots in Lots, or for the batch in Batch settings.',
  stock_item: 'Stock items are the batch’s lots; their quantities are set in Lots.',
  tag: 'Tags are set per Part. Open a Part to change its tags.',
}

/** Shared records whose edit rewrites the operator's values on every Part using them. */
const BULK_EDITED: ReadonlySet<BatchRecordDto['type']> = new Set(['company', 'parameter_template'])

type Props = {
  batch: CaptureSnapshotDto
  record: BatchRecordDto
  /** Every record in the batch, which a location reads its lots' stock quantities from. */
  records?: readonly BatchRecordDto[]
  save: RecordSave
  disabled: boolean
  /** Nothing can be saved at all, for forms that ask the newest read themselves. */
  unsavable?: boolean
  reportFor: (source: string) => (dirty: boolean) => void
  /** Some draft on the page is unsaved, so a change that replaces the record waits. */
  dirty?: boolean
  /** Present with agent sessions: sends a message to the step's session working on this record. */
  ask?: (step: string) => RecordAsk | undefined
  /** The target's current values, for a record it already holds. */
  existing?: ExistingValuesState | UseQueryResult<RecordExistingValuesDto>
  /** Reads what an existing Part holds, for the changes one approval can make to it. */
  readPart?: RecordsClient['existingPart']
  /** Reads what a lot on the batch's order was bought as. */
  readBoughtAs?: RecordsClient['boughtAs']
  /** The record's lots' field questions, read once it has an asked field. */
  questions?: readonly FieldQuestionDto[]
  /** The batch no longer has the record, which stays open for its unsaved changes. */
  dropped?: boolean
  /** What the last round to have each lot did with it. */
  rounds?: ReadonlyMap<string, LotRoundDto>
  /** The title, for a page that moves the focus to it. */
  titleRef?: RefObject<HTMLHeadingElement | null>
}

const EXISTING_COLUMNS: DataColumn[] = [
  { id: 'field', header: 'Field' },
  { id: 'existing', header: 'In InvenTree' },
  { id: 'batch', header: 'This batch' },
]

/** A mapped record's current values in InvenTree beside what this batch sets, read on request. */
function ExistingValues({
  record,
  query,
}: {
  record: BatchRecordDto
  query: ExistingValuesState | UseQueryResult<RecordExistingValuesDto>
}) {
  const entry = query.data?.records.find((item) => item.key === record.key)
  const keyFailed = 'failedKeys' in query && query.failedKeys.has(record.key)
  const keyPending = 'pendingKeys' in query && query.pendingKeys.has(record.key)
  const closed = 'closed' in query ? query.closed : undefined
  const checkedAt = closed?.checkedAt.get(record.key)
  const check = 'checks' in query ? query.checks?.get(record.key) : undefined
  const lastChecked = closed ? (
    <Small>
      {checkedAt
        ? `Last checked at ${new Date(checkedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}. `
        : ''}
      Reload the page to read InvenTree again.
    </Small>
  ) : (
    check && <LastChecked {...check} />
  )
  useReportRefreshing(query.data !== undefined && query.isFetching)
  if (closed && !entry) {
    return (
      <Banner tone="warn">
        InvenTree can’t be read until this page is reloaded, so this record’s current values are not
        shown.
      </Banner>
    )
  }
  if (!entry && (query.isPending || keyPending) && !query.isError && !keyFailed) {
    return (
      <ReadState phase="empty" skeleton={<Skeleton width="100%" height={space[12]} />}>
        {null}
      </ReadState>
    )
  }
  if ((!entry && (query.isError || keyFailed)) || entry?.status === 'unavailable') {
    return (
      <div role="alert">
        <Banner
          tone="warn"
          action={
            closed ? undefined : (
              <Button size="sm" disabled={query.isFetching} onClick={() => void query.refetch()}>
                Read InvenTree again
              </Button>
            )
          }
        >
          InvenTree could not be read, so this record’s current values are not shown.
        </Banner>
        {lastChecked}
      </div>
    )
  }
  if (!entry) {
    return null
  }
  if (entry.status !== 'found') {
    return (
      <>
        {!closed && (check === undefined || check.standing === 'current') && (
          <Banner tone="bad">This record was not found in InvenTree.</Banner>
        )}
        {closed && (
          <Banner tone="warn">This record was not in InvenTree when it was last checked.</Banner>
        )}
        {lastChecked}
      </>
    )
  }
  const table = (
    <DataTable
      caption="In InvenTree"
      columns={EXISTING_COLUMNS}
      // The description is shown once, as its own field beside this table, as is a location's path.
      rows={entry.fields
        .filter((field) => field.name !== 'description' && field.name !== 'path')
        .map((field) => {
          const label = FIELD_LABELS[field.name] ?? field.name
          const set = record.fields.find((item) => item.name === field.name)
          return {
            id: field.name,
            label,
            name: label,
            cells: {
              field: { value: label },
              existing: { value: field.value ?? '—' },
              batch: { value: set ? (set.value ?? '—') : 'No change' },
            },
          }
        })}
    />
  )
  return (
    <>
      {table}
      {lastChecked}
    </>
  )
}

/** Records lists nothing for a lot that was retired or excluded (contracts/src/records-projection.ts). */
const isActive = (lot: CaptureSnapshotDto['lots'][number]) => !lot.retired && !lot.excluded

/** Whether the operator still has to choose the record's Part, or start a new one. */
function choosesPart(batch: CaptureSnapshotDto, record: BatchRecordDto) {
  if (record.decision?.code !== 'part_choice_required') {
    return false
  }
  if (record.part_ids.length > 0) {
    return batch.parts.some(
      ({ id, choice }) =>
        record.part_ids.includes(id) && choice.mode !== 'set' && choice.mode !== 'create',
    )
  }
  return (
    record.type === 'part' &&
    batch.lots.some(
      (lot) => record.lot_ids.includes(lot.id) && lot.part_subject_id === null && isActive(lot),
    )
  )
}

/** The role a company part record is for, and what its Part has for it. */
function sourcingOf(
  kind: 'manufacturer_part' | 'supplier_part',
  { manufacturer, supplier }: CapturePartSpecDto,
) {
  return kind === 'manufacturer_part'
    ? {
        role: 'manufacturer' as const,
        current: manufacturer && { company: manufacturer.company, code: manufacturer.mpn },
      }
    : {
        role: 'supplier' as const,
        current: supplier && { company: supplier.company, code: supplier.sku },
      }
}

/** One record: its values with who set them, what an edit reaches, and its editor. */
export function RecordDetail({
  batch,
  record,
  records = [],
  save,
  disabled,
  unsavable = disabled,
  reportFor,
  dirty = false,
  ask,
  existing,
  readPart,
  readBoughtAs,
  questions,
  dropped = false,
  rounds,
  titleRef,
}: Props) {
  const ownTitle = useRef<HTMLHeadingElement>(null)
  const title = titleRef ?? ownTitle
  // A value not supported yet shows at its field when the record lists that field. A proposed
  // description shows in Not supported yet, as a description field with its count.
  const listed = new Set(
    record.fields.map((field) => field.name).filter((name) => name !== 'description'),
  )
  const elsewhere = (record.unsupported ?? []).filter((item) => !listed.has(item.field))
  const target = record.target
  const spec = target && 'part_subject_id' in target ? specOf(batch, target.part_subject_id) : null
  const parameter =
    target?.kind === 'parameter'
      ? spec?.parameters.find(
          (item) =>
            referenceKey(item.template) ===
            ('template_pk' in target
              ? `pk:${target.template_pk}`
              : `draft:${target.template_draft_id}`),
        )
      : undefined
  // Only an agent's value uses the record, so no edit of the operator's values reaches it.
  const agentOnly =
    (!target && record.mapped !== undefined && BULK_EDITED.has(record.type)) ||
    (target?.kind === 'parameter' && 'template_pk' in target && spec !== null && !parameter)

  // A record being read for a form can arrive once the form is kept as it was.
  const withReads = (kept: CaptureSnapshotDto) =>
    kept.observations === batch.observations ? kept : { ...kept, observations: batch.observations }

  // The batch and Records are read apart, and either can come first. A form over the batch needs
  // what it edits to be there too, or it would be drawn with nothing to show its work in.
  const shared =
    (target?.kind === 'company' || target?.kind === 'parameter_template') &&
    recordScope(batch, target).partIds.length > 0
      ? target
      : undefined
  const { proposed } = record
  const proposing =
    proposed !== undefined &&
    record.part_ids.some((partId) => {
      const proposedFor = specOf(batch, partId)
      return proposedFor !== null && !proposedFor[proposed.role]
    })
  const draft = record.catalogue_draft && draftOf(batch, record.catalogue_draft.draft_id)

  // A record the batch no longer has gives its forms nothing to edit.
  const editable = <View,>(view: View | null) => (dropped ? null : view)

  const keeps = { disabled, dropped, recordTitle: title }
  const stockLot =
    record.type === 'stock_item'
      ? batch.lots.find((lot) => lot.id === record.lot_ids[0] && isActive(lot))
      : undefined
  return (
    <Card aria-label={record.label}>
      <Head>
        <Title ref={title} tabIndex={-1}>
          {record.label}
        </Title>
        <RecordStatePill state={record.state}>{STATE_LABELS[record.state]}</RecordStatePill>
      </Head>
      <RecordRoundNote batchId={batch.id} round={record.made_by} />
      {target && <Small>{scopeText(batch, target)}</Small>}
      {record.lot_ids.length > 0 && record.type !== 'location' && (
        <Small>
          Used by{' '}
          {record.lot_ids.map((lotId, index) => (
            <span key={lotId}>
              {index > 0 && ', '}
              <Link href={batchHref(batch.id, { tab: 'review', view: 'lots', lotId })}>
                {batch.lots.find((lot) => lot.id === lotId)?.label ?? 'a retired lot'}
              </Link>
            </span>
          ))}
          .
        </Small>
      )}
      {record.decision && record.type !== 'part' && !record.proposed && (
        <Small>
          {record.decision.detail}
          {record.type === 'stock_item' && record.lot_ids[0] && (
            <>
              {' '}
              <a
                href={batchHref(batch.id, {
                  tab: 'review',
                  view: 'lots',
                  lotId: record.lot_ids[0],
                })}
              >
                Open this lot
              </a>
            </>
          )}
        </Small>
      )}
      {existing && record.mapped && <ExistingValues record={record} query={existing} />}
      <RecordDescription batch={batch} record={record} existing={existing} />
      {record.type === 'location' && (
        <LocationDetail batch={batch} record={record} records={records} existing={existing} />
      )}
      {record.location_proposal && (
        <LocationProposal
          batch={batch}
          record={record}
          proposal={record.location_proposal}
          save={save}
          disabled={disabled}
        />
      )}
      <ExistingPartFills
        batch={batch}
        record={record}
        readPart={readPart}
        save={save}
        disabled={disabled}
        reportFor={reportFor}
        dropped={dropped}
        recordTitle={title}
      />
      <KeptForm
        {...keeps}
        view={editable(
          record.datasheet_fetch
            ? { offer: record.datasheet_fetch, hasPart: record.part_ids.length > 0 }
            : null,
        )}
        subject={
          record.datasheet_fetch &&
          JSON.stringify([record.datasheet_fetch.lot_id, record.datasheet_fetch.url])
        }
        why="Records no longer offers this datasheet to fetch."
        report={reportFor(`${record.key}:datasheet`)}
      >
        {(view, form) => (
          <DatasheetFetch
            {...view}
            batchId={batch.id}
            disabled={form.disabled}
            closed={form.closed}
            report={form.reportFor('fetch')}
          />
        )}
      </KeptForm>
      {record.type === 'part' && (
        <ExistingPartChanges
          batch={batch}
          record={record}
          readPart={readPart}
          save={save}
          disabled={disabled}
          reportFor={reportFor}
          dropped={dropped}
          recordTitle={title}
          rounds={rounds}
        />
      )}
      {stockLot && (
        <LotRoundNote batch={batch} lot={stockLot} round={rounds?.get(stockLot.id)} on="Records" />
      )}
      {/* It keeps an unsent reason itself once its flag goes, as a retired lot's do. */}
      {record.type === 'stock_item' && record.lot_ids[0] && (
        <LotFlags
          batch={batch}
          lotId={record.lot_ids[0]}
          closed={dropped || !stockLot}
          report={reportFor(`${record.key}:flags`)}
        />
      )}
      {record.type === 'stock_item' && record.lot_ids[0] && (
        <BoughtAs
          batch={batch}
          lotId={record.lot_ids[0]}
          // A lot a round has is on its order already, or on none.
          ordered={
            stockLot !== undefined &&
            batch.settings_intent?.value.purchase_order?.enabled === true &&
            !rounds?.get(stockLot.id)?.live
          }
          readBoughtAs={readBoughtAs}
          save={save}
          disabled={disabled}
          dropped={dropped}
          recordTitle={title}
          report={reportFor(`${record.key}:bought-as`)}
        />
      )}
      <RecordFields
        batch={batch}
        record={record}
        records={records}
        questions={questions}
        proposedCategoryId={startCategory(records, record)}
        ask={ask}
        save={save}
        disabled={disabled}
        reportFor={(source) =>
          reportFor(source.startsWith('ask:') ? source : `${record.key}:${source}`)
        }
      />
      <ProposedValues batch={batch} record={record} save={save} disabled={disabled} />
      <KeptOutputs batchId={batch.id} lots={batch.lots} outputs={record.kept_outputs} />
      <KeptForm
        {...keeps}
        view={editable(
          stockLot
            ? {
                batch,
                lotId: stockLot.id,
                unapplied: record.stock_details_unapplied === true,
              }
            : null,
        )}
        why="This lot was retired or excluded."
        report={reportFor(`${record.key}:stock`)}
      >
        {(view, form) => (
          <StockDetailsEditor
            {...view}
            save={save}
            disabled={form.disabled}
            report={form.reportFor('stock')}
          />
        )}
      </KeptForm>
      {elsewhere.length > 0 && (
        <Unsupported aria-label="Not supported yet">
          <strong>Not supported yet</strong>
          {elsewhere.map((item, index) => (
            <div key={index}>
              {item.field === 'description' ? (
                <DescriptionField
                  label="Proposed description"
                  value={item.value}
                  limit={DESCRIPTION_LIMIT.default}
                />
              ) : (
                <span>
                  {FIELD_LABELS[item.field] ?? item.field}: {item.value}
                </span>
              )}
              <Small>{item.why}</Small>
              {item.nearest && <Small>Instead: {item.nearest}</Small>}
              {item.reason && <Small>Proposed because: {item.reason}</Small>}
              <CategoryCheckNote check={item.category_check} />
            </div>
          ))}
        </Unsupported>
      )}
      <KeptForm
        {...keeps}
        view={editable(proposing ? { batch, record, proposed } : null)}
        why="This company is no longer proposed."
        report={reportFor(`${record.key}:proposed`)}
      >
        {(view, form) => (
          <ProposedCompanyEditor
            {...view}
            batch={withReads(view.batch)}
            save={save}
            disabled={form.disabled}
            report={form.reportFor('proposed')}
          />
        )}
      </KeptForm>
      <KeptForm
        {...keeps}
        view={editable(
          shared?.kind === 'company' ? { batch, role: shared.role, pk: shared.pk } : null,
        )}
        why="No Part has this company chosen any more."
        report={reportFor(`${record.key}:company`)}
      >
        {(view, form) => (
          <CompanyEditor
            {...view}
            batch={withReads(view.batch)}
            save={save}
            disabled={form.disabled}
            report={form.reportFor('company')}
          />
        )}
      </KeptForm>
      <KeptForm
        {...keeps}
        view={editable(shared?.kind === 'parameter_template' ? { batch, pk: shared.pk } : null)}
        why="No Part has this template chosen any more."
        report={reportFor(`${record.key}:template`)}
      >
        {(view, form) => (
          <TemplateEditor
            {...view}
            batch={withReads(view.batch)}
            save={save}
            disabled={form.disabled}
            report={form.reportFor('template')}
          />
        )}
      </KeptForm>
      {/* TODO(#1503): a Part an earlier round made can still be edited here. */}
      <KeptForm
        {...keeps}
        view={editable(
          target?.kind === 'part' && spec
            ? { batch, partId: target.part_subject_id, spec, record }
            : null,
        )}
        why="This Part is no longer a new one to create."
        report={reportFor(`${record.key}:part`)}
      >
        {(view, form) => (
          <PartEditor
            {...view}
            batch={withReads(view.batch)}
            {...form}
            unsavable={unsavable}
            save={save}
            dirty={dirty}
            dropped={dropped}
            recordTitle={title}
          />
        )}
      </KeptForm>
      <KeptForm
        {...keeps}
        view={editable(
          (target?.kind === 'manufacturer_part' || target?.kind === 'supplier_part') && spec
            ? { batch, target, spec }
            : null,
        )}
        why="The Part this is for is no longer a new one to create."
        report={reportFor(`${record.key}:sourcing`)}
      >
        {(view, form) => (
          <SourcingEditor
            batch={withReads(view.batch)}
            partId={view.target.part_subject_id}
            {...sourcingOf(view.target.kind, view.spec)}
            save={save}
            disabled={form.disabled}
            report={form.reportFor('sourcing')}
          />
        )}
      </KeptForm>
      <KeptForm
        {...keeps}
        view={editable(
          draft
            ? {
                batch,
                draftId: draft.draft_id,
                unapplied: record.catalogue_unapplied === true,
              }
            : null,
        )}
        why="This record is no longer a draft."
        report={reportFor(`${record.key}:draft`)}
      >
        {(view, form) => (
          <CatalogueDraftEditor
            key={view.draftId}
            {...view}
            batch={withReads(view.batch)}
            save={save}
            disabled={form.disabled}
            report={form.reportFor('draft')}
          />
        )}
      </KeptForm>
      {record.supplier_draft && (
        <SupplierDraftNote
          batch={batch}
          draftId={record.supplier_draft.draft_id}
          made={record.state === 'exists'}
        />
      )}
      {!dropped && target?.kind === 'part' && spec && record.draft_offers && (
        <DraftOffers
          batch={batch}
          partId={target.part_subject_id}
          spec={spec}
          offers={record.draft_offers}
          save={save}
          disabled={disabled}
        />
      )}
      <KeptForm
        {...keeps}
        view={editable(
          target?.kind === 'parameter' && parameter
            ? { batch, partId: target.part_subject_id, parameter }
            : null,
        )}
        why="The Part no longer has this parameter to change."
        report={reportFor(`${record.key}:parameter`)}
      >
        {(view, form) => (
          <ParameterEditor
            {...view}
            save={save}
            disabled={form.disabled}
            report={form.reportFor('parameter')}
          />
        )}
      </KeptForm>
      <KeptForm
        {...keeps}
        view={editable(choosesPart(batch, record) ? { batch, record } : null)}
        why="A Part has been chosen or started since."
        report={reportFor(`${record.key}:decision`)}
      >
        {(view, form) => {
          const proposed = proposedStart(view.record)
          const [partId] = view.record.part_ids
          return (
            <PartDecision
              batch={withReads(view.batch)}
              latest={batch}
              subject={partId ? { partId } : { lotIds: view.record.lot_ids }}
              {...(proposed ? { proposed } : {})}
              save={save}
              disabled={form.disabled}
              report={form.reportFor('decision')}
            />
          )
        }}
      </KeptForm>
      {!target && EDITED_ELSEWHERE[record.type] && <Small>{EDITED_ELSEWHERE[record.type]}</Small>}
      {agentOnly && (
        <Small>This comes from an agent’s value. Open its Part to confirm or replace it.</Small>
      )}
    </Card>
  )
}

const Card = styled.section`
  display: grid;
  gap: ${space[4]};
  min-width: 0;
  padding: ${space[7]} ${space[8]};
  border: 1px solid ${color.line};
  border-radius: ${radius.card};
  background: ${color.surface};
  ${raisedOnField}
`
const Head = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: ${space[4]};
`
const Title = styled.h2`
  margin: 0;
  ${type.h2}
`
const Unsupported = styled.section`
  display: grid;
  gap: ${space[4]};
  padding: ${space[6]};
  border: 1px solid ${color.line};
  border-radius: ${radius.card};
  div {
    display: grid;
    gap: ${space[1]};
  }
`
