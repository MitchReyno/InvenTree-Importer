import { useId, useState } from 'react'
import styled from 'styled-components'
import {
  COMPANY_PART_NUMBER_MAX_CHARACTERS,
  referenceKey,
  shownSku,
  specReferenceLabel,
  type BatchRecordDto,
  type CaptureSnapshotDto,
  type LotRoundDto,
} from '@invimport/contracts'
import { Button, Small } from '#/components/ui'
import { FieldChanged } from '#/components/capture/FieldChanged'
import { RecordPicker } from '#/components/capture/RecordPicker'
import { AgentValueChip } from '#/components/operator/AgentValueChip'
import { PROMISES } from '#/changes/promises'
import { useRecordSaving } from '#/context'
import { Input, Label } from '#/forms'
import { knownSources } from '#/operator/value-evidence'
import { valueWhy } from '#/records/outcome-words'
import {
  companyChoices,
  companyChoiceValue,
  companyChosen,
  companyIdentity,
  companiesOfName,
  type CompanyReference,
} from '#/records/company-choices'
import {
  changeStanding,
  companyPartFound,
  MAKER_PART_USED,
  whatFound,
  type Blocked,
  type Unread,
} from '#/records/change-standing'
import {
  companyPartText,
  heldFrom,
  type HeldCompanyPart,
  type PartRole,
} from '#/records/part-holdings'
import { space } from '#/theme/generated/tokens'
import { ChangeHead } from './ChangeHead'
import { SaveRow, useFieldDraft, useRecordSave, type Save } from './draft'

type PartChange = NonNullable<BatchRecordDto['part_changes']>[number]
type Draft = { company: CompanyReference | null; number: string }

type Props = {
  batch: CaptureSnapshotDto
  lotId: string
  partPk: string
  partName: string
  role: PartRole
  /** What Records says of this role: Research's part, the one chosen, or nothing yet. */
  change: PartChange | undefined
  /** The Part's company parts of this role, or null when they aren't known whole. */
  rows: readonly HeldCompanyPart[] | null
  /** What was read when none can be added, for a reason the section gives; null otherwise. */
  blocked: Blocked<HeldCompanyPart> | null
  /** Set while InvenTree hasn't been read for it: still being read, or the read failed. */
  unread: Unread
  /** The round that has the lot, while no other may add it, so nothing chosen would be sent. */
  claim: LotRoundDto | undefined
  /** False once Records no longer decides so, when what was chosen isn't added from here. */
  current: boolean
  save: Save
  disabled: boolean
  /** `rows` are from a read of this page's own that hasn't failed since. */
  ready: boolean
  report: (dirty: boolean) => void
  /** The press removes its own button, and perhaps this editor. */
  onGone: (pressed: HTMLElement) => void
}

const NONE: Draft = { company: null, number: '' }

const trimmed = ({ company, number }: Draft): Draft => ({ company, number: number.trim() })

const ROLES = {
  manufacturer: { title: 'Manufacturer', noun: 'manufacturer part', code: 'MPN' },
  supplier: { title: 'Supplier', noun: 'supplier part', code: 'SKU' },
} as const

function heldText(rows: readonly HeldCompanyPart[], noun: string) {
  return rows.length
    ? `InvenTree has ${rows.map(companyPartText).join(', ')}.`
    : `InvenTree has no ${noun} for it.`
}

/** What the Part's own company parts mean for a draft; `refused` when it can't be confirmed. */
function heldNote(
  batch: CaptureSnapshotDto,
  rows: readonly HeldCompanyPart[],
  { company, number }: Draft,
  role: PartRole,
  partName: string,
): { text: string; refused: boolean } | null {
  if (!company || !number) {
    return null
  }
  const held = heldFrom(rows, companyIdentity(batch, company), number)
  if (held.kind === 'none') {
    return null
  }
  const has = `${partName} already has ${companyPartText(held.row)}`
  if (held.kind === 'other') {
    return {
      text: `${PROMISES.one_per_company(has)} Change it in InvenTree.`,
      refused: true,
    }
  }
  return role === 'manufacturer'
    ? {
        text: `${PROMISES.held_already(has)} ${MAKER_PART_USED}`,
        refused: false,
      }
    : { text: `${has}, so there is nothing to add.`, refused: true }
}

/**
 * The manufacturer or supplier part one approval adds to an existing Part: a company of that role,
 * and its number.
 */
export function CompanyPartEditor({
  batch,
  lotId,
  partPk,
  partName,
  role,
  change,
  rows,
  blocked,
  unread,
  claim,
  current,
  save,
  disabled,
  ready,
  report,
  onGone,
}: Props) {
  const inputId = useId()
  const { saving } = useRecordSaving()
  const { title, noun, code } = ROLES[role]
  const chosen = change?.chosen
  const proposed = change?.proposed
  const draft = useFieldDraft<Draft>(chosen ?? NONE, report, { normalize: trimmed })
  const { dirty, changed, reading, setReading } = draft
  // A company was picked from InvenTree here, so the form stays to say how that went.
  const [tried, setTried] = useState(false)
  // The company filled in from a name, until the operator chooses one.
  const [filled, setFilled] = useState<{ name: string; company: CompanyReference } | null>(null)
  const filledName =
    filled && filled.company === draft.value.company && dirty ? filled.name : undefined
  const { send, problem, busy, retry } = useRecordSave(batch, save)
  const choices = companyChoices(batch, role)
  // Another of that name may be read since, and only the operator can choose between them.
  const meant = filledName === undefined ? null : companiesOfName(batch, role, filledName)
  const sure =
    !meant || (meant.length === 1 && referenceKey(meant[0]!) === referenceKey(filled!.company))
  const value: Draft = sure ? draft.value : { ...draft.value, company: null }
  const picked = companyChoiceValue(value.company)
  const known = choices.some((item) => item.value === picked)
  const named = proposed?.company ? companiesOfName(batch, role, proposed.company) : []
  const offered = named.length === 1 ? named[0] : undefined
  // A draft stays in view while InvenTree's list is unknown, though nothing can be sent.
  const stuck = (dirty || tried) && (rows === null || claim !== undefined)
  const locked = disabled || busy || rows === null || claim !== undefined
  const target = { kind: 'confirm_company_part', lot_id: lotId, part_pk: partPk, role } as const

  const companyName = (company: CompanyReference) =>
    specReferenceLabel(batch, company) ?? `a ${role} no longer in this batch`

  const foundIn = (list: typeof rows, { company, number: own }: NonNullable<typeof chosen>) =>
    companyPartFound(companyIdentity(batch, company), own, list, role, partName)

  const standing = chosen
    ? changeStanding(
        change,
        current,
        whatFound((list) => foundIn(list, chosen), { rows, blocked, unread }),
        claim,
      )
    : undefined
  const again = standing?.again === true && !dirty
  // The pill and its sentence speak for what is chosen, so this is only for what isn't yet.
  const note = dirty && rows ? heldNote(batch, rows, trimmed(value), role, partName) : null

  async function confirm() {
    const saved = await draft.save(async ({ company, number }, base) =>
      company
        ? send({
            ...target,
            choice: { company, number },
            ...(filledName === undefined ? {} : { company_name: filledName }),
            base: base.company && { company: base.company, number: base.number },
          })
        : false,
    )
    if (saved) {
      setTried(false)
    }
  }

  async function clear(base: NonNullable<PartChange['chosen']>, pressed: HTMLElement) {
    if (await send({ ...target, choice: null, base })) {
      setTried(false)
      draft.reset()
      onGone(pressed)
    }
  }

  function discard(pressed: HTMLElement) {
    setTried(false)
    draft.reset()
    onGone(pressed)
  }

  return (
    <Editor>
      <ChangeHead
        batchId={batch.id}
        archived={batch.archived}
        title={`${title} part`}
        standing={standing}
      >
        {rows && !standing?.saysHeld && <span>{heldText(rows, noun)}</span>}
      </ChangeHead>
      {proposed && (
        <Small>
          Research proposes {proposed.value} from {proposed.company ?? 'a company it didn’t name'}.{' '}
          {proposed.confidence && proposed.sources && (
            <>
              <AgentValueChip
                known={knownSources(batch)}
                field={code}
                value={proposed.value}
                step="research"
                confidence={proposed.confidence}
                sources={proposed.sources}
                why={valueWhy(proposed.stated_reason, {})}
              />{' '}
            </>
          )}
          <Button
            size="sm"
            variant="link"
            // A company still being read would replace it once read.
            disabled={locked || reading}
            onClick={() => {
              setFilled(
                offered && proposed.company ? { name: proposed.company, company: offered } : null,
              )
              draft.setValue({ company: offered ?? null, number: proposed.value })
            }}
          >
            Use Research’s part
          </Button>
        </Small>
      )}
      {proposed?.company && named.length > 1 && (
        <Small>
          More than one {role} matches {proposed.company}. Choose which one it is.
        </Small>
      )}
      {proposed?.company && !named.length && (
        <Small>
          {proposed.company} isn’t one of this batch’s {role}s under that name. Choose the company
          yourself.
        </Small>
      )}
      {(rows || stuck) && (
        <>
          <RecordPicker
            batch={batch}
            kind={role}
            label={title}
            clearable
            placeholder={`Choose a ${role}…`}
            choices={choices}
            value={picked}
            disabled={locked}
            // "Not chosen" picked again while several share the name chooses none of them.
            onReselect={() => picked && setFilled(null)}
            onReading={(now) => {
              setReading(now)
              if (now) {
                setTried(true)
              }
            }}
            onChange={(next, read) => {
              setFilled(null)
              draft.setValue({ ...value, company: companyChosen(choices, next, read) })
            }}
          />
          <Label htmlFor={inputId}>{code}</Label>
          <Input
            id={inputId}
            value={value.number}
            maxLength={COMPANY_PART_NUMBER_MAX_CHARACTERS}
            disabled={locked}
            onChange={(event) => draft.setValue({ ...draft.value, number: event.target.value })}
          />
        </>
      )}
      {note && <Small>{note.text}</Small>}
      {changed && (
        <FieldChanged
          label={`${title} part`}
          now={
            chosen
              ? `${role === 'supplier' ? shownSku(chosen.number) : chosen.number} from ${companyName(chosen.company)}`
              : 'nothing chosen'
          }
          disabled={disabled || busy || reading}
          onKeep={draft.keep}
          onTake={draft.reset}
        />
      )}
      {(rows || chosen || stuck) && (
        <SaveRow
          label={again ? `Confirm ${noun} again` : chosen ? `Save ${noun}` : `Add ${noun}`}
          disabled={
            disabled ||
            !ready ||
            locked ||
            reading ||
            !(dirty || again) ||
            changed ||
            !known ||
            !value.number.trim() ||
            note?.refused === true
          }
          busy={busy}
          problem={problem}
          retry={retry}
          onSave={() => void confirm()}
        >
          {/* TODO(#1528): still offered once a round has made the change. */}
          {chosen && (
            <Button
              size="sm"
              variant="ghost"
              disabled={disabled || busy || saving || reading}
              onClick={(event) => void clear(chosen, event.currentTarget)}
            >
              Clear {noun}
            </Button>
          )}
          {stuck && (
            <Button
              size="sm"
              variant="ghost"
              disabled={busy || reading}
              onClick={(event) => discard(event.currentTarget)}
            >
              Discard {noun}
            </Button>
          )}
        </SaveRow>
      )}
    </Editor>
  )
}

const Editor = styled.div`
  display: grid;
  gap: ${space[2]};
  justify-items: start;
`
