import { useId, useState } from 'react'
import styled from 'styled-components'
import type {
  BatchRecordDto,
  CaptureSnapshotDto,
  ExpectedParameterDto,
  LotRoundDto,
} from '@invimport/contracts'
import { Button, Small } from '#/components/ui'
import { FieldChanged } from '#/components/capture/FieldChanged'
import { AgentValueChip } from '#/components/operator/AgentValueChip'
import { useBatchCommands, useRecordSaving } from '#/context'
import { Input, Label } from '#/forms'
import { knownSources } from '#/operator/value-evidence'
import { valueWhy } from '#/records/outcome-words'
import {
  say,
  changeStanding,
  parameterFound,
  whatFound,
  type Standing,
  type Blocked,
  type Unread,
} from '#/records/change-standing'
import { parameterProblem, type HeldParameter } from '#/records/part-holdings'
import { space } from '#/theme/generated/tokens'
import { ChangeHead } from './ChangeHead'
import { SaveRow, useFieldDraft, useRecordSave, type Save } from './draft'

type PartChange = NonNullable<BatchRecordDto['part_changes']>[number]
export type ParameterChange = Pick<
  PartChange,
  | 'kind'
  | 'label'
  | 'lot_id'
  | 'part_pk'
  | 'proposed'
  | 'confirmed'
  | 'state'
  | 'detail'
  | 'last_planned'
> & { template_pk: string }

type Props = {
  batch: CaptureSnapshotDto
  change: ParameterChange
  partName: string
  /** The Part's parameters, or null when they aren't known whole. */
  rows: readonly HeldParameter[] | null
  /** What was read when none can be changed, for a reason the section gives; null otherwise. */
  blocked: Blocked<HeldParameter> | null
  /** Set while InvenTree hasn't been read for it: still being read, or the read failed. */
  unread: Unread
  /** The round that has the lot, while no other may add it, so nothing confirmed would be sent. */
  claim: LotRoundDto | undefined
  /** False once Records no longer decides so, when what was confirmed isn't applied here. */
  current: boolean
  save: Save
  disabled: boolean
  /** `rows` are from a read of this page's own that hasn't failed since. */
  ready: boolean
  report: (dirty: boolean) => void
  onEdit: () => void
  /** A value to fill is confirmed for this parameter, and a parameter has one confirmation. */
  filled: boolean
  /** The press removes its own button, and perhaps this editor. */
  onGone: (pressed: HTMLElement) => void
}

/** A new value, and the row and value it replaces: a draft is for both, so a move of either shows. */
type Draft = { text: string; over: ExpectedParameterDto | null }

const trimmed = ({ text, over }: Draft): Draft => ({ text: text.trim(), over })

/** A change nobody confirmed has no sentence, and no pill once its lot can't send one. */
function unconfirmed(
  change: ParameterChange,
  held: string | undefined,
  claim: LotRoundDto | undefined,
): Standing | undefined {
  const same = held !== undefined && held === change.proposed?.value
  if (claim && !same) {
    return undefined
  }
  return {
    tone: 'neutral',
    pill: same ? 'Nothing to change' : 'Not confirmed',
    ...say(null),
    moved: false,
  }
}

/**
 * A new value for a parameter the existing Part has one for: InvenTree's value beside Research's,
 * and the operator's confirmation of a value over exactly the one shown.
 */
export function ParameterChangeEditor({
  batch,
  change,
  partName,
  rows,
  blocked,
  unread,
  claim,
  current,
  save,
  disabled,
  ready,
  report,
  onEdit,
  filled,
  onGone,
}: Props) {
  const inputId = useId()
  const { observe } = useBatchCommands()
  const { saving, setSaving } = useRecordSaving()
  const [reading, setReading] = useState(false)
  const [unnamed, setUnnamed] = useState(false)
  const { label, proposed, confirmed } = change
  const row = rows?.find((item) => item.template_pk === change.template_pk)
  const missing = rows && parameterProblem(row, partName)
  const held = row && !missing ? { row_pk: row.row_pk, data: row.data } : null
  const draft = useFieldDraft<Draft>({ text: confirmed?.value ?? '', over: held }, report, {
    normalize: trimmed,
  })
  const { send, problem, busy, retry } = useRecordSave(batch, save)
  const text = draft.value.text.trim()
  const working = busy || reading
  const locked = disabled || working || !held || filled || claim !== undefined
  const nothingNew = held !== null && text === held.data
  // A clean confirmed value is sent again only over a value it wasn't confirmed over.
  const standing = confirmed
    ? changeStanding(
        change,
        current,
        whatFound((list) => parameterFound(confirmed, list, change.template_pk, partName), {
          rows,
          blocked,
          unread,
        }),
        claim,
      )
    : unconfirmed(change, held?.data, current ? claim : undefined)
  const unsent = draft.dirty || standing?.moved === true
  const target = {
    kind: 'confirm_fill',
    lot_id: change.lot_id,
    part_pk: change.part_pk,
    template_pk: change.template_pk,
  } as const

  function setText(next: string) {
    onEdit()
    draft.setValue({ text: next, over: held })
  }

  /** Changes can name the parameter only once the batch has read its template. */
  async function nameTemplate() {
    const read = batch.observations.some(
      (item) =>
        item.model === 'parameter_template' &&
        item.pk === change.template_pk &&
        item.target_context_id === batch.target_context_id,
    )
    if (read) {
      return true
    }
    setReading(true)
    setSaving(true)
    try {
      return (await observe('parameter_template', change.template_pk)) !== null
    } finally {
      setReading(false)
      setSaving(false)
    }
  }

  const confirm = () =>
    draft.save(async (next, base) => {
      setUnnamed(false)
      if (!next.over || !base.over) {
        return false
      }
      if (!(await nameTemplate())) {
        setUnnamed(true)
        return false
      }
      return send({
        ...target,
        value: next.text,
        source:
          next.text === proposed?.value
            ? { kind: 'proposal', proposal_id: proposed.proposal_id }
            : { kind: 'operator' },
        base: base.text || null,
        expected: base.over,
      })
    })

  async function clear(
    { value, expected }: NonNullable<PartChange['confirmed']>,
    pressed: HTMLElement,
  ) {
    setUnnamed(false)
    const accepted = await send({
      ...target,
      value: null,
      source: { kind: 'operator' },
      base: value,
      expected,
    })
    if (accepted) {
      draft.reset()
      onGone(pressed)
    }
  }

  function discard(pressed: HTMLElement) {
    draft.reset()
    onGone(pressed)
  }

  return (
    <Editor>
      <ChangeHead batchId={batch.id} archived={batch.archived} title={label} standing={standing}>
        {row && !missing && !standing?.saysHeld && <span>InvenTree has {row.data}.</span>}
        {missing && !standing?.saysHeld && <Small>{missing}</Small>}
      </ChangeHead>
      {filled && (
        <Small>
          An earlier value to fill is confirmed for this parameter. Clear it under “What approval
          can add” before changing the one InvenTree has.
        </Small>
      )}
      {proposed && (
        <Small>
          Research proposes {proposed.value}.{' '}
          {proposed.confidence && proposed.sources && (
            <>
              <AgentValueChip
                known={knownSources(batch)}
                field={label}
                value={proposed.value}
                step="research"
                confidence={proposed.confidence}
                sources={proposed.sources}
                why={valueWhy(proposed.stated_reason, {})}
              />{' '}
            </>
          )}
          {held && text !== proposed.value && held.data !== proposed.value && (
            <Button
              size="sm"
              variant="link"
              disabled={locked}
              onClick={() => setText(proposed.value)}
            >
              Use Research’s value
            </Button>
          )}
        </Small>
      )}
      <Label htmlFor={inputId}>New value for {label}</Label>
      <Input
        id={inputId}
        value={draft.value.text}
        maxLength={256}
        disabled={locked}
        onChange={(event) => setText(event.target.value)}
      />
      {nothingNew && draft.dirty && <Small>InvenTree already has {held.data}.</Small>}
      {draft.changed && held && (
        <FieldChanged
          label={label}
          now={`${held.data} in InvenTree, with ${confirmed ? `${confirmed.value} confirmed` : 'nothing confirmed'}`}
          disabled={disabled || working}
          onKeep={draft.keep}
          onTake={draft.reset}
        />
      )}
      <SaveRow
        label={standing?.again && !draft.dirty ? `Confirm ${label} again` : `Confirm ${label}`}
        disabled={locked || !ready || !text || nothingNew || draft.changed || !unsent}
        busy={working}
        problem={
          unnamed
            ? 'This parameter’s template couldn’t be read from InvenTree, so nothing was confirmed. Your value is kept.'
            : problem
        }
        retry={retry}
        onSave={() => void confirm()}
      >
        {/* TODO(#1528): still offered once a round has made the change. */}
        {confirmed && (
          <Button
            size="sm"
            variant="ghost"
            disabled={disabled || working || saving}
            onClick={(event) => void clear(confirmed, event.currentTarget)}
          >
            Clear {label}
          </Button>
        )}
        {draft.dirty && (!held || filled || claim) && (
          <Button
            size="sm"
            variant="ghost"
            disabled={working}
            onClick={(event) => discard(event.currentTarget)}
          >
            Discard {label}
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
