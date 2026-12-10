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
  editStock,
  liveEdits,
  stockChange,
  stockDefaultHints,
  stockDraft,
  stockDraftWith,
  type StockDraft,
  type StockEdits,
} from '#/records/stock-details'
import { space, type } from '#/theme/generated/tokens'
import { SaveRow, useRecordSave, type Save } from './draft'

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

/** The fields the operator changed, each from the saved value it started at. */
function useStockEdits(saved: StockDraft, report: (dirty: boolean) => void) {
  const [edits, setEdits] = useState<StockEdits>({})
  const live = liveEdits(edits, saved)
  if (Object.keys(live).length !== Object.keys(edits).length) {
    setEdits(live)
  }
  const dirty = Object.keys(live).length > 0
  useEffect(() => {
    report(dirty)
  }, [dirty, report])
  useReportDirty(dirty, report)

  function edit(patch: Partial<StockDraft>) {
    const next = liveEdits(editStock(live, saved, patch), saved)
    setEdits(next)
    report(Object.keys(next).length > 0)
  }

  function reset() {
    setEdits({})
    report(false)
  }

  return { edits: live, dirty, edit, reset }
}

/**
 * A lot's stock details: what its stock item is added with besides its Part, quantity and
 * location. A save sends only the fields the operator changed, as their own lot edit, so a value
 * saved meanwhile in another field, such as a Confirm on this card, is kept.
 */
export function StockDetailsEditor({ batch, lotId, save, disabled, unapplied, report }: Props) {
  const saved = stockDraft(batch, lotId)
  const { edits, dirty, edit, reset } = useStockEdits(saved, report)
  const draft = stockDraftWith(saved, edits, 'to')
  const { send, problem, busy, retry } = useRecordSave(batch, save)
  const [invalid, setInvalid] = useState('')
  const hints = stockDefaultHints(batch)
  const off = disabled || busy

  const set = (patch: Partial<StockDraft>) => {
    setInvalid('')
    edit(patch)
  }

  async function saveStock() {
    const result = stockChange(batch, stockDraftWith(saved, edits, 'from'), draft)
    if ('problem' in result) {
      setInvalid(result.problem)
      return
    }
    // The server stores tags and prices normalised, so the saved values replace what was typed.
    if (await send({ kind: 'lot', id: lotId, stock: result.stock })) {
      reset()
    }
  }

  const fromBatch = (value: string | undefined) => (value ? `From the batch: ${value}` : undefined)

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
          placeholder={fromBatch(hints.batch)}
          maxLength={100}
          disabled={off}
          onChange={(event) => set({ batch: event.target.value })}
        />
        <TextField
          label="Tags"
          help="Separate tags with commas. NSN tags are saved as nsn:dddd-dd-ddd-dddd."
          value={draft.tags}
          placeholder={fromBatch(hints.tags)}
          disabled={off}
          onChange={(event) => set({ tags: event.target.value })}
        />
        <TextField
          label="Packaging"
          value={draft.packaging}
          placeholder={fromBatch(hints.packaging)}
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
        <TextField
          label="Unit price"
          inputMode="decimal"
          value={draft.price}
          disabled={off}
          onChange={(event) => set({ price: event.target.value })}
        />
        <TextField
          label="Price currency"
          placeholder={fromBatch(hints.currency)}
          maxLength={3}
          value={draft.currency}
          disabled={off}
          onChange={(event) => set({ currency: event.target.value })}
        />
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
      <TextField
        as="textarea"
        label="Stock notes"
        value={draft.notes}
        maxLength={8192}
        disabled={off}
        onChange={(event) => set({ notes: event.target.value })}
      />
      <SaveRow
        label="Save stock details"
        disabled={disabled || !dirty}
        busy={busy}
        problem={invalid || problem}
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
