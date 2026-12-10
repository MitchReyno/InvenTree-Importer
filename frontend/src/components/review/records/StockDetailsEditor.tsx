import { useEffect, useState } from 'react'
import styled from 'styled-components'
import {
  SEAL_STATES,
  STOCK_CONDITIONS,
  STOCK_CONDITION_STATUS,
  type CaptureSnapshotDto,
} from '@invimport/contracts'
import { CheckboxLabel, Fieldset, TextField } from '#/forms'
import { Small } from '#/components/ui'
import { useReportDirty } from '#/navigation/useReportDirty'
import {
  CHANGED_SINCE,
  NO_STOCK_EDITS,
  editStock,
  emptiedStockField,
  keepStockEdit,
  settledStockEdits,
  stockChange,
  stockConflicts,
  stockDefaultHints,
  stockDraft,
  stockDraftWith,
  stockFieldModes,
  takeSavedStock,
  type StockConflict,
  type StockDraft,
  type StockEdits,
} from '#/records/stock-details'
import { space, type } from '#/theme/generated/tokens'
import { StockFieldChanged } from '#/components/capture/StockFieldChanged'
import { SaveRow, useRecordSave, type Save } from './draft'
import { StockFieldUndecided } from './StockFieldUndecided'

type Props = {
  batch: CaptureSnapshotDto
  lotId: string
  save: Save
  disabled: boolean
  /** This deployment adds stock without its stock details, so saving them applies nothing yet. */
  unapplied: boolean
  report: (dirty: boolean) => void
}

const CONDITION_LABELS: Record<string, string> = {
  ok: 'OK',
  unopened: 'Unopened',
  attention: 'Needs attention',
  damaged: 'Damaged',
  quarantined: 'Quarantined',
}

type Field = StockConflict['field']

const isDirty = (edits: StockEdits) => Object.keys(edits.bases).length > 0

/**
 * The fields the operator changed, each with the saved value it began from. An edit the saved
 * value catches up with is done; one whose field was saved otherwise since is a conflict.
 */
function useStockEdits(batch: CaptureSnapshotDto, lotId: string, report: (dirty: boolean) => void) {
  const [edits, setEdits] = useState<StockEdits>(NO_STOCK_EDITS)
  const settled = settledStockEdits(edits, batch, lotId)
  if (settled !== edits) {
    setEdits(settled)
  }
  const dirty = isDirty(settled)
  // A saved value that catches up with the edits makes them clean with no event here.
  useEffect(() => {
    report(dirty)
  }, [dirty, report])
  useReportDirty(dirty, report)

  function update(next: StockEdits) {
    setEdits(next)
    report(isDirty(next))
  }

  return {
    edits: settled,
    dirty,
    conflicts: stockConflicts(settled, batch, lotId),
    edit: (patch: Partial<StockDraft>) => update(editStock(settled, batch, lotId, patch)),
    keep: (field: StockConflict['field']) => update(keepStockEdit(settled, batch, lotId, field)),
    take: (field: StockConflict['field']) => update(takeSavedStock(settled, field)),
    reset: () => update(NO_STOCK_EDITS),
  }
}

/**
 * A lot's stock details: what its stock item is added with besides its Part, quantity and
 * location. A save sends only the fields the operator changed, as their own lot edit, so a value
 * saved meanwhile in another field, such as a Confirm on this card, is kept. A field saved
 * meanwhile in one they changed is shown, and nothing is sent until they keep or take each.
 */
export function StockDetailsEditor({ batch, lotId, save, disabled, unapplied, report }: Props) {
  const { edits, dirty, conflicts, edit, keep, take, reset } = useStockEdits(batch, lotId, report)
  const draft = stockDraftWith(stockDraft(batch, lotId), edits)
  const { send, problem, busy, retry } = useRecordSave(batch, save)
  const [invalid, setInvalid] = useState('')
  const hints = stockDefaultHints(batch)
  const off = disabled || busy

  const set = (patch: Partial<StockDraft>) => {
    setInvalid('')
    edit(patch)
  }

  async function saveStock() {
    const result = stockChange(batch, lotId, edits)
    if ('problem' in result) {
      setInvalid(result.problem)
      return
    }
    // The server stores tags and prices normalised, so the saved values replace what was typed.
    if (await send({ kind: 'lot', id: lotId, stock: result.stock })) {
      reset()
    }
  }

  const modes = stockFieldModes(edits, batch, lotId)

  // Only an inherited field takes the default; an unknown or cleared one shows empty but doesn't.
  const fromBatch = (field: Field, value: string | undefined) =>
    value && modes[field] === 'inherit' ? `From the batch: ${value}` : undefined

  const undecided = (mode: string) => mode === 'unknown' || mode === 'clear'

  // A price's default currency applies to a set price as well as an inherited one.
  const currencyHint =
    hints.currency && !undecided(modes.price) ? `From the batch: ${hints.currency}` : undefined
  const fallbacks: Partial<Record<Field, string>> = {
    batch: hints.batch,
    tags: hints.tags,
    packaging: hints.packaging,
  }

  /** What the operator must know beside a field: a value saved meanwhile, or one undecided. */
  const changed = (field: Field, label: string) => {
    const conflict = conflicts.find((item) => item.field === field)
    const mode = modes[field]
    if (conflict) {
      return (
        <StockFieldChanged
          label={label}
          now={conflict.now}
          disabled={off}
          onKeep={() => keep(field)}
          onTake={() => take(field)}
        />
      )
    }
    return (
      undecided(mode) && (
        <StockFieldUndecided
          label={label}
          mode={mode}
          fallback={fallbacks[field]}
          disabled={off}
          onInherit={() => set(emptiedStockField(field))}
        />
      )
    )
  }

  return (
    <Fieldset disabled={disabled}>
      <Legend>Stock details</Legend>
      {unapplied && (
        <Small>
          Not applied by this deployment yet: stock is added to InvenTree without these details.
          They are kept with the batch.
        </Small>
      )}
      <Grid>
        <TextField
          label="Stock batch"
          help="Usually the date code. Not the Part’s D/C parameter."
          value={draft.batch}
          placeholder={fromBatch('batch', hints.batch)}
          maxLength={100}
          disabled={off}
          onChange={(event) => set({ batch: event.target.value })}
        />
        {changed('batch', 'Stock batch')}
        <TextField
          label="Tags"
          help="Separate tags with commas. NSN tags are saved as nsn:dddd-dd-ddd-dddd."
          value={draft.tags}
          placeholder={fromBatch('tags', hints.tags)}
          disabled={off}
          onChange={(event) => set({ tags: event.target.value })}
        />
        {changed('tags', 'Tags')}
        <TextField
          label="Packaging"
          value={draft.packaging}
          placeholder={fromBatch('packaging', hints.packaging)}
          maxLength={50}
          disabled={off}
          onChange={(event) => set({ packaging: event.target.value })}
        />
        <TextField
          as="select"
          label="Seal"
          value={draft.seal}
          disabled={off}
          onChange={(event) => set({ seal: event.target.value })}
        >
          <option value="">Not stated</option>
          {SEAL_STATES.map((seal) => (
            <option key={seal} value={seal}>
              {seal}
            </option>
          ))}
        </TextField>
        {changed('packaging', 'Packaging')}
        <TextField
          as="select"
          label="Condition"
          help="The stock status it is added with."
          value={draft.condition}
          disabled={off}
          onChange={(event) => set({ condition: event.target.value })}
        >
          <option value="">Not stated</option>
          {STOCK_CONDITIONS.map((condition) => {
            const status = STOCK_CONDITION_STATUS[condition]
            return (
              <option key={condition} value={condition}>
                {CONDITION_LABELS[condition]} · {status.label} ({status.code})
              </option>
            )
          })}
        </TextField>
        {changed('condition', 'Condition')}
        <TextField
          label="Unit price"
          inputMode="decimal"
          value={draft.price}
          disabled={off}
          onChange={(event) => set({ price: event.target.value })}
        />
        <TextField
          label="Price currency"
          placeholder={currencyHint}
          maxLength={3}
          value={draft.currency}
          disabled={off}
          onChange={(event) => set({ currency: event.target.value })}
        />
        {changed('price', 'Unit price')}
      </Grid>
      <CheckboxLabel>
        <input
          type="checkbox"
          checked={draft.approximate}
          disabled={off}
          onChange={(event) => set({ approximate: event.target.checked })}
        />
        The quantity is approximate
      </CheckboxLabel>
      {changed('approximate', 'The quantity is approximate')}
      <TextField
        as="textarea"
        label="Stock notes"
        value={draft.notes}
        maxLength={8192}
        disabled={off}
        onChange={(event) => set({ notes: event.target.value })}
      />
      {changed('notes', 'Stock notes')}
      <SaveRow
        label="Save stock details"
        disabled={disabled || !dirty || conflicts.length > 0}
        busy={busy}
        problem={invalid || problem || (conflicts.length ? CHANGED_SINCE : '')}
        retry={retry}
        onSave={() => void saveStock()}
      />
    </Fieldset>
  )
}

const Legend = styled.legend`
  margin-bottom: ${space[4]};
  ${type.h3}
`

const Grid = styled.div`
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(14rem, 1fr));
  gap: ${space[5]};
`
