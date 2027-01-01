import { useId } from 'react'
import styled from 'styled-components'
import type { BatchRecordDto, CaptureSnapshotDto } from '@invimport/contracts'
import { Button, Small } from '#/components/ui'
import { Input, Label } from '#/forms'
import { space } from '#/theme/generated/tokens'
import { valueWhy } from '#/records/outcome-words'
import { AgentValueChip } from '#/components/operator/AgentValueChip'
import { knownSources } from '#/operator/value-evidence'
import { FieldChanged } from '#/components/capture/FieldChanged'
import { SaveRow, useFieldDraft, useRecordSave, type Save } from './draft'

type Fill = NonNullable<BatchRecordDto['fills']>[number]

type Props = {
  batch: CaptureSnapshotDto
  fill: Fill & { lot_id: string; part_pk: string; template_pk: string }
  save: Save
  disabled: boolean
  /** Records no longer lists the fill, so its draft can only be discarded. */
  gone?: boolean
  /** A confirmed change to this parameter is to be cleared first. */
  waits?: boolean
  /** A round filled it, so the same value can be confirmed again. */
  again?: boolean
  report: (dirty: boolean) => void
  /** The press removes its own button, and perhaps this editor. */
  onGone: (pressed: HTMLElement) => void
}

const trimmed = (value: string) => value.trim()

/**
 * One key parameter the existing Part lacks: the operator confirms Research's value or one they
 * type, or clears a confirmed one. Each is the operator's capture edit; a refused save keeps the
 * draft and offers to load current values.
 */
export function ParameterFillEditor({
  batch,
  fill,
  save,
  disabled: held,
  gone = false,
  waits = false,
  again = false,
  report,
  onGone,
}: Props) {
  const inputId = useId()
  // Its lot can't be approved again, so nothing confirmed for it would be sent.
  const claimed = fill.claimed_by !== undefined
  const disabled = held || gone || waits
  const saved = fill.confirmed?.value ?? ''
  const draft = useFieldDraft(saved, report, { normalize: trimmed })
  const { value, setValue, dirty, changed, reset } = draft
  const { send, problem, busy, retry } = useRecordSave(batch, save)
  const text = trimmed(value)
  const canConfirm = fill.state !== 'needs_recheck' && !claimed
  const proposed = fill.proposed
  const fromProposal = proposed !== undefined && text === proposed.value

  const confirm = () =>
    draft.save((next, base) =>
      send({
        kind: 'confirm_fill',
        lot_id: fill.lot_id,
        part_pk: fill.part_pk,
        template_pk: fill.template_pk,
        value: next,
        source: fromProposal
          ? { kind: 'proposal', proposal_id: proposed.proposal_id }
          : { kind: 'operator' },
        base: base || null,
      }),
    )

  async function clear(pressed: HTMLElement) {
    const accepted = await send({
      kind: 'confirm_fill',
      lot_id: fill.lot_id,
      part_pk: fill.part_pk,
      template_pk: fill.template_pk,
      value: null,
      source: { kind: 'operator' },
      base: saved || null,
    })
    if (accepted) {
      reset()
      onGone(pressed)
    }
  }

  function discard(pressed: HTMLElement) {
    reset()
    onGone(pressed)
  }

  return (
    <Editor>
      <Label htmlFor={inputId}>{fill.label} to fill</Label>
      <Input
        id={inputId}
        value={value}
        maxLength={256}
        disabled={disabled || busy || !canConfirm}
        onChange={(event) => setValue(event.target.value)}
      />
      {proposed && (
        <Small>
          Research proposes {proposed.value}.{' '}
          {proposed.confidence && proposed.sources && (
            <>
              <AgentValueChip
                known={knownSources(batch)}
                field={fill.label}
                value={proposed.value}
                step="research"
                confidence={proposed.confidence}
                sources={proposed.sources}
                why={valueWhy(proposed.stated_reason, {})}
              />{' '}
            </>
          )}
          {text !== proposed.value && (
            <Button
              size="sm"
              variant="link"
              disabled={disabled || busy || !canConfirm}
              onClick={() => setValue(proposed.value)}
            >
              Use Research’s value
            </Button>
          )}
        </Small>
      )}
      {changed && (
        <FieldChanged
          label={fill.label}
          now={saved || 'empty'}
          disabled={disabled || busy}
          onKeep={draft.keep}
          onTake={reset}
        />
      )}
      <SaveRow
        label={again && !dirty ? `Confirm ${fill.label} again` : `Confirm ${fill.label}`}
        disabled={
          disabled ||
          !canConfirm ||
          !text ||
          changed ||
          (!dirty && !again && fill.confirmed !== undefined)
        }
        busy={busy}
        problem={problem}
        retry={retry}
        onSave={() => void confirm()}
      >
        {fill.confirmed && (
          <Button
            size="sm"
            variant="ghost"
            // TODO(#1424): stays enabled while another save on the record runs.
            disabled={disabled || busy}
            onClick={(event) => void clear(event.currentTarget)}
          >
            Clear
          </Button>
        )}
        {dirty && (gone || waits || !canConfirm) && (
          <Button
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={(event) => discard(event.currentTarget)}
          >
            Discard {fill.label}
          </Button>
        )}
      </SaveRow>
    </Editor>
  )
}

const Editor = styled.div`
  display: grid;
  gap: ${space[2]};
  justify-items: start;
`
