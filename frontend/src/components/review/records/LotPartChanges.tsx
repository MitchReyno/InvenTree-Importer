import { useState } from 'react'
import styled from 'styled-components'
import type { BatchRecordDto, CaptureSnapshotDto } from '@invimport/contracts'
import { ChoicePicker } from '#/forms'
import {
  parameterProblem,
  type HeldCompanyPart,
  type HeldParameter,
  type PartRole,
} from '#/records/part-holdings'
import { space, type } from '#/theme/generated/tokens'
import { CompanyPartEditor } from './CompanyPartEditor'
import { ParameterChangeEditor, type ParameterChange } from './ParameterChangeEditor'
import type { Save } from './draft'

/** What the Part holds, each list null while it isn't known whole. */
export type HeldRows = {
  parameters: readonly HeldParameter[] | null
  manufacturer: readonly HeldCompanyPart[] | null
  supplier: readonly HeldCompanyPart[] | null
}

type Props = {
  batch: CaptureSnapshotDto
  record: BatchRecordDto
  target: NonNullable<BatchRecordDto['match_target']>
  lotId: string
  /** Shown when the Part's record covers several lots, since each confirms its own changes. */
  heading: string | undefined
  held: HeldRows
  ready: boolean
  save: Save
  disabled: boolean
  reportFor: (source: string) => (dirty: boolean) => void
}

const ROLES: readonly PartRole[] = ['manufacturer', 'supplier']

const isParameter = (
  change: NonNullable<BatchRecordDto['part_changes']>[number],
): change is typeof change & { template_pk: string } =>
  change.kind === 'parameter' && change.template_pk !== undefined

/** The changes one lot confirms to the existing Part it uses. */
export function LotPartChanges({
  batch,
  record,
  target,
  lotId,
  heading,
  held,
  ready,
  save,
  disabled,
  reportFor,
}: Props) {
  // Kept once edited, so a draft outlives the entry it was made on.
  const [opened, setOpened] = useState<readonly string[]>([])
  const changes = (record.part_changes ?? []).filter((item) => item.lot_id === lotId)
  const listed = changes.filter(isParameter)
  const rows = held.parameters ?? []

  const nameOf = (template: string) =>
    rows.find((row) => row.template_pk === template)?.name ?? `Parameter ${template}`

  const parameters: ParameterChange[] = [
    ...listed.map((change) =>
      change.label === `Parameter ${change.template_pk}`
        ? { ...change, label: nameOf(change.template_pk) }
        : change,
    ),
    ...opened
      .filter((template) => !listed.some((change) => change.template_pk === template))
      .map((template) => ({
        label: nameOf(template),
        lot_id: lotId,
        part_pk: target.part_pk,
        template_pk: template,
        state: 'needs_confirmation' as const,
        detail: '',
      })),
  ]
  const fills = new Set(
    (record.fills ?? []).flatMap((fill) => (fill.lot_id === lotId ? [fill.template_pk] : [])),
  )
  const others = rows.filter(
    (row) =>
      parameterProblem(row, target.name) === null &&
      !fills.has(row.template_pk) &&
      !parameters.some((change) => change.template_pk === row.template_pk),
  )

  const open = (template: string) =>
    setOpened((now) => (now.includes(template) ? now : [...now, template]))

  return (
    <Lot {...(heading ? { role: 'group', 'aria-label': heading } : {})}>
      {heading && <Heading>{heading}</Heading>}
      {parameters.map((change) => (
        <ParameterChangeEditor
          key={`${target.part_pk}:${change.template_pk}`}
          batch={batch}
          change={change}
          partName={target.name}
          rows={held.parameters}
          save={save}
          disabled={disabled}
          ready={ready}
          report={reportFor(`change:${lotId}:${change.template_pk}`)}
          onEdit={() => open(change.template_pk)}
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
          disabled={disabled}
          onChange={open}
        />
      )}
      {ROLES.map((role) => {
        const change = changes.find((item) => item.kind === `${role}_part`)
        return (
          (change || held[role]) && (
            <CompanyPartEditor
              key={`${target.part_pk}:${role}`}
              batch={batch}
              lotId={lotId}
              partPk={target.part_pk}
              partName={target.name}
              role={role}
              change={change}
              rows={held[role]}
              save={save}
              disabled={disabled}
              ready={ready}
              report={reportFor(`company-part:${lotId}:${role}`)}
            />
          )
        )
      })}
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
