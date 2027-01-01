import { useEffect, useRef, useState } from 'react'
import { Banner, media, Paragraph, SegmentedControl, Small, Button, Dialog } from '#/components/ui'
import { CheckboxLabel, ChoicePicker, Fieldset, Form, Input, Label, Select } from '#/forms'
import { Controller, useFieldArray, useForm, type FieldErrors } from 'react-hook-form'
import styled from 'styled-components'
import { color, radius, space } from '#/theme/generated/tokens'
import type { CaptureSnapshotDto, RestructureDto } from '@invimport/contracts'
import type { ReviewReadFailure } from '#/context'
import type { OperatorReviewClient } from '#/operator/types'
import { usePreviewedCommand } from '#/operator/usePreviewedCommand'
import { ImpactSummary } from './ImpactSummary'
import { observationNames } from '#/operator/observation-names'
import { useShownRegions } from '#/operator/useShownRegions'
import { SameItemNote } from './SameItemNote'
import { ReviewUnread } from './ReviewUnread'
import { useReportDirty } from '#/navigation/useReportDirty'

type Change = RestructureDto['change']
export type RestructureKind = 'split' | 'merge' | 'move'

const QUANTITY_PATTERN = /^(?=.*[1-9])(0|[1-9][0-9]{0,12})(\.[0-9]{0,5}[1-9])?$/
const MAX_SPLIT_CHILDREN = 10

interface Values {
  /** `key` is stable across removals, so an observation's choice follows its new lot. */
  children: { key: string; label: string; quantity: string }[]
  /** Split only: which new lot (by key) each of the lot's observations goes to. */
  observations: { id: string; child: string }[]
  label: string
  quantity: string
  partId: string
  confirmed: boolean
  destination: 'existing' | 'new' | 'none'
  destinationPartId: string
  newPartLabel: string
}

interface Props {
  kind: RestructureKind
  batch: CaptureSnapshotDto
  lotIds: string[]
  client: OperatorReviewClient
  disabled: boolean
  reviewUnread?: ReviewReadFailure | null
  /** Reads the batch as it is now. */
  read: () => Promise<CaptureSnapshotDto>
  reload: () => Promise<void>
  onClose: () => void
  onDirtyChange?: (dirty: boolean) => void
}

const DESTINATIONS: { id: Values['destination']; label: string }[] = [
  { id: 'existing', label: 'Existing' },
  { id: 'new', label: 'New' },
  { id: 'none', label: 'None' },
]

const TITLES: Record<RestructureKind, string> = {
  split: 'Split lot',
  merge: 'Merge lots',
  move: 'Move lots to a Part proposal',
}

function lotLabels(batch: CaptureSnapshotDto, ids: string[]) {
  return ids.map((id) => batch.lots.find((lot) => lot.id === id)?.label ?? id)
}

function defaults(batch: CaptureSnapshotDto, lotIds: string[]): Values {
  const first = batch.lots.find((lot) => lot.id === lotIds[0])
  const label = first?.label ?? 'Lot'
  return {
    children: [
      { key: 'child-1', label: `${label} · 1`, quantity: '' },
      { key: 'child-2', label: `${label} · 2`, quantity: '' },
    ],
    // Every observation goes somewhere, so a split never strands one on the retired lot.
    observations: (first?.evidence_observation_ids ?? []).map((id) => ({
      id,
      child: 'child-1',
    })),
    label: lotLabels(batch, lotIds).join(' + ').slice(0, 256),
    quantity: '',
    partId: first?.part_subject_id ?? '',
    confirmed: false,
    destination: 'existing',
    destinationPartId: batch.parts[0]?.id ?? '',
    newPartLabel: '',
  }
}

/** The lots and the Part a change names. */
function namedIn(change: Change) {
  if (change.kind === 'split_lot') {
    return [change.lot_id]
  }
  const part =
    change.kind === 'merge_lots'
      ? change.part_subject_id
      : change.destination.kind === 'existing' && change.destination.part_subject_id
  return part ? [...change.lot_ids, part] : change.lot_ids
}

/** Which new lot an observation goes to. Those of a removed new lot fall back to the first one. */
function newLotIndex(children: Values['children'], child: string) {
  return Math.max(
    children.findIndex((entry) => entry.key === child),
    0,
  )
}

/** The exact change both the preview and the apply send; only `preview` differs. */
export function restructureChange(kind: RestructureKind, lotIds: string[], values: Values) {
  if (kind === 'split') {
    return {
      kind: 'split_lot' as const,
      lot_id: lotIds[0],
      children: values.children.map((child, index) => {
        const ids = values.observations
          .filter((item) => newLotIndex(values.children, item.child) === index)
          .map((item) => item.id)
        return {
          label: child.label.trim(),
          quantity: child.quantity.trim(),
          ...(ids.length ? { observation_ids: ids } : {}),
        }
      }),
    }
  }
  if (kind === 'merge') {
    return {
      kind: 'merge_lots' as const,
      lot_ids: lotIds,
      label: values.label.trim(),
      quantity: values.quantity.trim(),
      part_subject_id: values.partId || null,
      confirm_same_physical_contribution: true as const,
    }
  }
  return {
    kind: 'move_lots' as const,
    lot_ids: lotIds,
    destination: moveDestination(values),
  }
}

function moveDestination(
  values: Values,
): Extract<RestructureDto['change'], { kind: 'move_lots' }>['destination'] {
  if (values.destination === 'existing') {
    return { kind: 'existing', part_subject_id: values.destinationPartId }
  }
  if (values.destination === 'new') {
    return { kind: 'new', label: values.newPartLabel.trim() }
  }
  return { kind: 'none' }
}

export function RestructureDialog({
  kind,
  batch,
  lotIds: asked,
  client,
  disabled,
  reviewUnread = null,
  read,
  reload,
  onClose,
  onDirtyChange,
}: Props) {
  // The dialog's baseline, compared with the form on every change the operator makes.
  // The lots it was opened for: the selection behind it can lose one that is approved meanwhile.
  const [lotIds] = useState(asked)
  const [opened] = useState(batch)
  const closed = useRef(false)
  useEffect(() => {
    closed.current = false
    return () => {
      closed.current = true
    }
  }, [])
  const [initial] = useState(() => defaults(batch, lotIds))
  const {
    register,
    control,
    handleSubmit,
    watch,
    getValues,
    setValue,
    formState: { errors, isDirty },
  } = useForm<Values>({ defaultValues: initial })
  const children = useFieldArray({ control, name: 'children' })
  const childLabels = watch('children')
  const observations = watch('observations')
  const previewed = usePreviewedCommand({
    batch,
    opened,
    read,
    watch,
    names: namedIn,
    missing: kind === 'split' ? missingObservations : undefined,
    send: (change: Change, sent, key) => client.restructure(batch.id, { ...sent, change }, key),
  })
  const { command: apply, preview, previewing } = previewed
  const names = observationNames(previewed.newest.evidence_observations)
  const destination = watch('destination')
  const locked = apply.busy || apply.pending
  // The fieldset disables native inputs; the pickers take it as a prop.
  const fieldsDisabled = disabled || locked || previewing
  const partChoices = batch.parts.map((part) => ({ value: part.id, label: part.label }))

  // Field-array rows and the retained command change without a native change event.
  function reportDraft() {
    if (closed.current) {
      return
    }
    onDirtyChange?.(JSON.stringify(getValues()) !== JSON.stringify(initial) || previewed.waits())
  }

  useReportDirty(isDirty || apply.pending || Boolean(preview?.noted), onDirtyChange)

  const regionOf = useShownRegions(previewed.newest.evidence_observations, names)

  const newLotOf = (id: string) => {
    const item = observations.find((entry) => entry.id === id)
    return item && newLotIndex(childLabels, item.child)
  }

  /** Two regions stay one item only in the new lot of the one their marks name. */
  const splitRegion = (id: string) => {
    const region = previewed.newest.evidence_observations.find((item) => item.id === id)
    const head = region?.same_item_as ?? id
    return regionOf(
      id,
      (other) => newLotOf(other) === newLotOf(head) && newLotOf(id) === newLotOf(head),
    )
  }

  /** A split leaves an observation it doesn't name on the retired lot, so each needs a new lot. */
  function missingObservations(on: CaptureSnapshotDto) {
    if (on.lots.find((lot) => lot.id === lotIds[0])?.retired) {
      // The server says so.
      return ''
    }
    const held = getValues('observations')
    const offered = getValues('children').map(({ key }) => key)
    // One with no new lot of its own, or whose was removed, shows the first, as the split sends it.
    const now = defaults(on, lotIds).observations.map(({ id }) => {
      const child = held.find((item) => item.id === id)?.child
      return { id, child: child && offered.includes(child) ? child : offered[0] }
    })
    if (now.length === held.length && now.every(({ id }) => held.some((item) => item.id === id))) {
      return ''
    }
    setValue('observations', now, { shouldDirty: true })
    reportDraft()
    return 'This lot’s observations changed since you began. Check which new lot each goes to, then preview again.'
  }

  async function finish(sent: Promise<unknown>) {
    onDirtyChange?.(true)
    if (await sent) {
      onDirtyChange?.(false)
      onClose()
      await reload()
      return
    }
    // A refusal releases the retained intent, so an unedited dialog is clean again.
    reportDraft()
  }

  const quantityRule = {
    validate: (value: string) =>
      QUANTITY_PATTERN.test(value.trim()) || 'Enter an exact positive quantity.',
  }
  const labelRule = {
    validate: (value: string) => value.trim().length > 0 || 'Give each lot a label.',
    maxLength: { value: 256, message: 'Labels are at most 256 characters.' },
  }

  return (
    <Dialog
      title={TITLES[kind]}
      onClose={onClose}
      closeDisabled={locked || isDirty}
      notice={reviewUnread && <ReviewUnread failure={reviewUnread} />}
    >
      <Paragraph>
        {kind === 'split' &&
          `Split ${lotLabels(batch, lotIds)[0]} into separate physical lots. The original is retired and kept as history.`}
        {kind === 'merge' &&
          `Merge ${lotLabels(batch, lotIds).join(', ')} into one physical lot. The originals are retired and kept as history.`}
        {kind === 'move' &&
          `Move ${lotLabels(batch, lotIds).join(', ')} to another Part proposal. Each lot stays a separate physical lot.`}
      </Paragraph>
      <Button
        type="button"
        disabled={locked || !isDirty}
        onClick={() => {
          onDirtyChange?.(false)
          onClose()
        }}
      >
        Discard restructure edits
      </Button>
      <Form
        onChange={reportDraft}
        onSubmit={handleSubmit(async (values) => {
          await previewed.show(restructureChange(kind, lotIds, values))
          reportDraft()
        })}
      >
        <Fieldset disabled={fieldsDisabled}>
          {kind === 'split' && (
            <>
              {children.fields.map((field, index) => (
                <ChildRow key={field.id} aria-label={`New lot ${index + 1}`}>
                  <Label>
                    New lot {index + 1} label
                    <Input {...register(`children.${index}.label`, labelRule)} />
                  </Label>
                  <Label>
                    New lot {index + 1} quantity
                    <Input
                      inputMode="decimal"
                      {...register(`children.${index}.quantity`, quantityRule)}
                    />
                  </Label>
                  {children.fields.length > 2 && (
                    <Button
                      type="button"
                      onClick={() => {
                        children.remove(index)
                        reportDraft()
                      }}
                    >
                      Remove new lot {index + 1}
                    </Button>
                  )}
                </ChildRow>
              ))}
              <Button
                type="button"
                disabled={children.fields.length >= MAX_SPLIT_CHILDREN}
                onClick={() => {
                  children.append({ key: crypto.randomUUID(), label: '', quantity: '' })
                  reportDraft()
                }}
              >
                Add another new lot
              </Button>
              {observations.length > 0 && (
                <Fieldset>
                  <legend>Where each observation goes</legend>
                  {observations.map((observation, index) => {
                    const region = splitRegion(observation.id)
                    return (
                      <div key={observation.id}>
                        <ObservationLabel>
                          Observation: {names.get(observation.id) ?? 'unread item'}
                          <Select
                            aria-describedby={region?.describedBy}
                            {...register(`observations.${index}.child`)}
                          >
                            {children.fields.map((child, childIndex) => (
                              <option key={child.id} value={child.key}>
                                New lot {childIndex + 1}
                                {childLabels[childIndex]?.label
                                  ? `: ${childLabels[childIndex].label}`
                                  : ''}
                              </option>
                            ))}
                          </Select>
                        </ObservationLabel>
                        <SameItemNote region={region} />
                      </div>
                    )
                  })}
                </Fieldset>
              )}
              <Small>
                Each new lot keeps the Part proposal and location choice, with its own exact
                quantity.
              </Small>
            </>
          )}
          {kind === 'merge' && (
            <>
              <Label>
                Merged lot label
                <Input {...register('label', labelRule)} />
              </Label>
              <Label>
                Merged lot quantity
                <Input inputMode="decimal" {...register('quantity', quantityRule)} />
              </Label>
              <Controller
                name="partId"
                control={control}
                render={({ field }) => (
                  <ChoicePicker
                    label="Part proposal"
                    noun="Part proposals"
                    placeholder="Choose a Part proposal…"
                    choices={[{ value: '', label: 'No Part proposal' }, ...partChoices]}
                    value={field.value}
                    disabled={fieldsDisabled}
                    onChange={(value) => {
                      field.onChange(value)
                      reportDraft()
                    }}
                  />
                )}
              />
              <CheckboxLabel>
                <Input
                  type="checkbox"
                  {...register('confirmed', {
                    validate: (value) =>
                      value || 'Confirm these rows are one physical contribution.',
                  })}
                />
                These are one physical contribution, not just the same Part
              </CheckboxLabel>
              <Small>
                If the lots had different locations, the merged lot uses the batch default until you
                choose one.
              </Small>
            </>
          )}
          {kind === 'move' && (
            <>
              <Controller
                name="destination"
                control={control}
                render={({ field }) => (
                  <Label as="div">
                    Destination
                    <SegmentedControl
                      label="Destination"
                      options={DESTINATIONS}
                      value={field.value}
                      disabled={fieldsDisabled}
                      onChange={(id) => {
                        if (id !== field.value) {
                          field.onChange(id)
                          reportDraft()
                        }
                      }}
                    />
                  </Label>
                )}
              />
              {destination === 'existing' && (
                <Controller
                  name="destinationPartId"
                  control={control}
                  rules={{ required: 'Choose a Part proposal.' }}
                  render={({ field, fieldState }) => (
                    <ChoicePicker
                      label="Part proposal"
                      noun="Part proposals"
                      placeholder="Choose a Part proposal…"
                      choices={partChoices}
                      required
                      invalid={Boolean(fieldState.error)}
                      status={fieldState.error?.message}
                      inputRef={field.ref}
                      value={field.value}
                      disabled={fieldsDisabled}
                      onChange={(value) => {
                        field.onChange(value)
                        reportDraft()
                      }}
                    />
                  )}
                />
              )}
              {destination === 'new' && (
                <Label>
                  New Part proposal label
                  <Input {...register('newPartLabel', labelRule)} />
                </Label>
              )}
            </>
          )}
          <RestructureErrors errors={errors} />
          <Button type="submit" disabled={previewing}>
            Preview impact
          </Button>
        </Fieldset>
      </Form>
      {previewed.problem && (
        <div role="alert">
          <Banner tone="bad">{previewed.problem}</Banner>
        </div>
      )}
      {preview && (
        <PreviewBox>
          <ImpactSummary
            batch={preview.batch}
            impact={preview.impact}
            selectedLotIds={lotIds}
            note={previewed.note}
            unconfirmed={apply.pending}
          />
          {apply.message && (
            <div role="alert">
              <Banner tone="bad">{apply.message}</Banner>
            </div>
          )}
          {apply.pending ? (
            <span>
              <Button
                disabled={apply.busy || apply.boundary}
                onClick={() => void finish(previewed.retry())}
              >
                Retry exact change
              </Button>{' '}
              <Button
                disabled={apply.busy}
                onClick={() => {
                  previewed.giveUp()
                  reportDraft()
                }}
              >
                Discard unconfirmed change
              </Button>
            </span>
          ) : (
            <Button
              disabled={disabled || apply.busy || previewing}
              onClick={() => void finish(previewed.apply())}
            >
              Apply {TITLES[kind].toLowerCase()}
            </Button>
          )}
        </PreviewBox>
      )}
    </Dialog>
  )
}

function RestructureErrors({ errors }: { errors: FieldErrors<Values> }) {
  const messages = new Set<string>()
  const childErrors = Array.isArray(errors.children) ? errors.children : []
  for (const child of childErrors) {
    if (child?.label?.message) {
      messages.add(child.label.message)
    }
    if (child?.quantity?.message) {
      messages.add(child.quantity.message)
    }
  }
  for (const field of [
    'label',
    'quantity',
    'confirmed',
    'destinationPartId',
    'newPartLabel',
  ] as const) {
    const message = errors[field]?.message
    if (message) {
      messages.add(message)
    }
  }
  if (!messages.size) {
    return null
  }
  return (
    <div role="alert">
      <Banner tone="bad">
        {[...messages].map((message) => (
          <Paragraph key={message}>{message}</Paragraph>
        ))}
      </Banner>
    </div>
  )
}

/** A name made from a reading's text can hold a long unbroken run. */
const ObservationLabel = styled(Label)`
  min-width: 0;
  overflow-wrap: anywhere;
`
const ChildRow = styled.fieldset`
  display: grid;
  grid-template-columns: 1fr 1fr auto;
  gap: ${space[5]};
  align-items: end;
  border: 1px solid ${color.line};
  border-radius: ${radius.card};
  padding: ${space[5]};
  ${media.narrow} {
    grid-template-columns: 1fr;
  }
`
const PreviewBox = styled.section`
  margin-top: ${space[7]};
  padding: ${space[6]};
  border: 1px solid ${color.lineStrong};
  background: ${color.accentWeak};
  border-radius: ${radius.card};
`
