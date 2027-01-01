import { useState } from 'react'
import styled from 'styled-components'
import type { BatchRecordDto, CaptureSnapshotDto, LotRoundDto } from '@invimport/contracts'
import { RoundText } from '#/components/changes/RoundText'
import { Small } from '#/components/ui'
import { ChoicePicker } from '#/forms'
import { useDirtySources } from '#/operator/useDirtySources'
import {
  parameterProblem,
  type HeldCompanyPart,
  type HeldParameter,
  type PartRole,
} from '#/records/part-holdings'
import { claimedText } from '#/records/round-standing'
import { waitsFor, type PartChange, type PartLot } from '#/records/part-lots'
import { space, type } from '#/theme/generated/tokens'
import type { Blocked, Unread } from '#/records/change-standing'
import { CompanyPartEditor } from './CompanyPartEditor'
import { ParameterChangeEditor, type ParameterChange } from './ParameterChangeEditor'
import type { Save } from './draft'

/** What the Part holds, each list null while it isn't known whole. */
export type HeldRows = {
  parameters: readonly HeldParameter[] | null
  manufacturer: readonly HeldCompanyPart[] | null
  supplier: readonly HeldCompanyPart[] | null
}

/** Each list nothing can be changed in, for a reason the section gives. */
export type BlockedRows = {
  parameters: Blocked<HeldParameter> | null
  manufacturer: Blocked<HeldCompanyPart> | null
  supplier: Blocked<HeldCompanyPart> | null
}

type Props = {
  batch: CaptureSnapshotDto
  lot: PartLot
  /** False once Records no longer decides so: then only unsaved changes show, and none is sent. */
  current: boolean
  /** Names the lot when the record covers several, since each confirms its own changes. */
  heading: string | undefined
  /** The record's values to fill, which a change to the same parameter waits for. */
  fills: NonNullable<BatchRecordDto['fills']>
  held: HeldRows
  blocked: BlockedRows
  /** Set while the Part hasn't been read. */
  unread: Unread
  /** The round that has the lot, while no other may add it. */
  claim: LotRoundDto | undefined
  ready: boolean
  save: Save
  disabled: boolean
  report: (dirty: boolean) => void
  /** A press that removes its own editor, given the button pressed. */
  onGone: (pressed: HTMLElement) => void
}

const ROLES: readonly PartRole[] = ['manufacturer', 'supplier']

const isParameter = (change: PartChange): change is PartChange & { template_pk: string } =>
  change.kind === 'parameter' && change.template_pk !== undefined

/** The changes one lot confirms to the existing Part it uses. An unsaved one always shows. */
export function LotPartChanges({
  batch,
  lot,
  current,
  heading,
  fills,
  held,
  blocked,
  unread,
  claim,
  ready,
  save,
  disabled,
  report,
  onGone,
}: Props) {
  const { lotId, partPk, partName, changes } = lot
  // Kept once edited, by the name it had, so a draft outlives the entry it was made on.
  const [opened, setOpened] = useState<readonly { template: string; label: string }[]>([])
  const drafts = useDirtySources(report)
  const listed = changes.filter(isParameter)
  const rows = held.parameters ?? []

  const nameOf = (template: string) =>
    rows.find((row) => row.template_pk === template)?.name ??
    opened.find((item) => item.template === template)?.label ??
    `Parameter ${template}`

  const parameters: ParameterChange[] = [
    ...listed.map((change) =>
      change.label === `Parameter ${change.template_pk}`
        ? { ...change, label: nameOf(change.template_pk) }
        : change,
    ),
    ...opened
      .filter(({ template }) => !listed.some((change) => change.template_pk === template))
      .map(({ template }) => ({
        kind: 'parameter' as const,
        label: nameOf(template),
        lot_id: lotId,
        part_pk: partPk,
        template_pk: template,
        state: 'needs_confirmation' as const,
        detail: '',
      })),
  ].filter((change) => current || drafts.isDirty(change.template_pk))
  const ownFills = fills.filter((fill) => fill.lot_id === lotId)
  const others = rows.filter(
    (row) =>
      current &&
      parameterProblem(row, partName) === null &&
      !ownFills.some((fill) => fill.template_pk === row.template_pk) &&
      !parameters.some((change) => change.template_pk === row.template_pk),
  )
  const companies = ROLES.map((role) => ({
    role,
    change: changes.find((item) => item.kind === `${role}_part`),
  })).filter(
    ({ role, change }) => drafts.isDirty(role) || (current && Boolean(change ?? held[role])),
  )
  if (!parameters.length && !others.length && !companies.length) {
    return null
  }

  function open(template: string, label: string) {
    setOpened((now) =>
      now.some((item) => item.template === template) ? now : [...now, { template, label }],
    )
  }

  const shared = {
    batch,
    partName,
    current,
    save,
    disabled: disabled || !current,
    ready,
    unread,
    claim,
    onGone,
  }
  const { text, fact } = claim
    ? claimedText(claim, 'Change its Part in InvenTree instead.')
    : { text: null, fact: null }
  const claimed = batch.archived ? fact : text
  return (
    <Lot {...(heading ? { role: 'group', 'aria-label': heading } : {})}>
      {heading && <Heading>{heading}</Heading>}
      {current && claim && claimed && (
        <Small>
          <RoundText batchId={batch.id} round={claim}>
            {claimed}
          </RoundText>
        </Small>
      )}
      {parameters.map((change) => (
        <ParameterChangeEditor
          key={change.template_pk}
          {...shared}
          change={change}
          rows={held.parameters}
          blocked={blocked.parameters}
          filled={waitsFor(change, fills)}
          report={drafts.forSource(change.template_pk)}
          onEdit={() => open(change.template_pk, change.label)}
        />
      ))}
      {others.length > 0 && (
        <ChoicePicker
          label="Change another parameter"
          noun="parameters"
          placeholder="Choose a parameter…"
          choices={others.map((row) => ({
            value: row.template_pk,
            label: `${row.name ?? `Parameter ${row.template_pk}`}: ${row.data}`,
          }))}
          value=""
          disabled={disabled || claim !== undefined}
          onChange={(template) => open(template, nameOf(template))}
        />
      )}
      {companies.map(({ role, change }) => (
        <CompanyPartEditor
          key={role}
          {...shared}
          lotId={lotId}
          partPk={partPk}
          role={role}
          change={change}
          rows={held[role]}
          blocked={blocked[role]}
          report={drafts.forSource(role)}
        />
      ))}
    </Lot>
  )
}

const Lot = styled.div`
  display: grid;
  gap: ${space[6]};
`

const Heading = styled.h4`
  margin: 0;
  ${type.bodyStrong}
`
