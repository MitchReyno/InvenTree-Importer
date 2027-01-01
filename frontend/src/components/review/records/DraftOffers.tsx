import { useState } from 'react'
import styled from 'styled-components'
import {
  specReferenceLabel,
  type BatchRecordDto,
  type CaptureSnapshotDto,
  type CapturePartSpecDto,
  type CategoryReferenceDto,
} from '@invimport/contracts'
import { color, radius, space } from '#/theme/generated/tokens'
import { Button, Small } from '#/components/ui'
import { CategoryPicker } from '#/components/capture/CategoryPicker'
import { CategoryCheckNote } from './CategoryCheckNote'
import {
  TOP_LEVEL,
  TOP_LEVEL_CHOICE,
  categoryChoices,
  manufacturerClash,
  offerChange,
  offerReuses,
} from '#/records/catalogue-drafts'
import { referenceChoice } from '#/capture/editor-model'
import { useRecordSave, type Save } from './draft'

type Offer = NonNullable<BatchRecordDto['draft_offers']>[number]

const WHAT: Record<Offer['field'], string> = {
  category: 'category',
  parameter: 'parameter template',
  manufacturer: 'manufacturer',
}

/** An offer's identity among a Part's offers, which stays put as the list is read again. */
const offerKey = (offer: Offer) =>
  `${offer.field}:${offer.template?.pk ?? ''}:${offer.name.toUpperCase()}:${offer.template ? offer.value : ''}`

function offerText(offer: Offer, reused: string | undefined, under: string) {
  if (offer.field === 'parameter') {
    if (offer.template) {
      return `Link ${offer.name} to this Part’s category and set it to ${offer.value}`
    }
    return reused
      ? `Use ${reused} and set it to ${offer.value}`
      : `Create ${offer.name} as a new parameter template and set it to ${offer.value}`
  }
  if (offer.field === 'manufacturer') {
    return reused
      ? `Use ${reused} as the manufacturer, with part number ${offer.number}`
      : `Create ${offer.name} as a new manufacturer, with part number ${offer.number}`
  }
  return reused
    ? `Use ${reused} and move this Part into it`
    : `Create ${offer.name} as a new category under ${under} and move this Part into it`
}

/**
 * Proposed records this deployment can create, offered beside the existing choices. Taking one
 * drafts it, or uses the draft the batch already has for it, and puts it to use on the Part in one
 * save, from the Part as this page shows it. A category is drafted under the parent chosen here,
 * which starts as the Part's current category.
 */
export function DraftOffers({
  batch,
  partId,
  spec,
  offers,
  save,
  disabled,
}: {
  batch: CaptureSnapshotDto
  partId: string
  spec: CapturePartSpecDto
  offers: readonly Offer[]
  save: Save
  disabled: boolean
}) {
  const { send, problem, busy, retry } = useRecordSave(batch, save)
  // The parent chosen for each category offer, by its key; absent means the Part's category.
  const [parents, setParents] = useState<Record<string, string>>({})
  const [reading, setReading] = useState<Record<string, boolean>>({})
  const categories = categoryChoices(batch)

  const parentOf = (key: string): CategoryReferenceDto | null => {
    const chosen = parents[key] ?? referenceChoice(spec.category)
    if (chosen === TOP_LEVEL) {
      return null
    }
    return categories.find((item) => item.value === chosen)?.reference ?? spec.category
  }

  return (
    <Offers aria-label="Create as a draft">
      <strong>Create as a draft</strong>
      {offers.map((offer) => {
        const key = offerKey(offer)
        const parent = offer.field === 'category' ? parentOf(key) : null
        const reused = offerReuses(batch, offer, parent)
        const reusedLabel = reused
          ? specReferenceLabel(batch, { draft_id: reused.draft_id, kind: reused.kind })
          : undefined
        const under = parent
          ? (specReferenceLabel(batch, parent) ?? 'a missing category')
          : 'the top level'
        const clash =
          offer.field === 'manufacturer' ? manufacturerClash(batch, offer.name) : undefined
        return (
          <div key={key}>
            {offer.field === 'category' && (
              <CategoryPicker
                batch={batch}
                label={`Parent of ${offer.name}`}
                use="parent"
                placeholder="Choose a parent…"
                fixed={TOP_LEVEL_CHOICE}
                value={parent ? referenceChoice(parent) : TOP_LEVEL}
                disabled={disabled || busy}
                onReading={(now) => setReading((was) => ({ ...was, [key]: now }))}
                onChange={(value) => setParents((now) => ({ ...now, [key]: value }))}
              />
            )}
            <Button
              size="sm"
              disabled={disabled || busy || reading[key] || clash !== undefined}
              onClick={() =>
                void send(
                  offerChange(batch, spec, partId, offer, () => crypto.randomUUID(), parent),
                )
              }
            >
              {offerText(offer, reusedLabel, under)}
            </Button>
            {offer.reason && <Small>Proposed because: {offer.reason}</Small>}
            <CategoryCheckNote check={offer.category_check} />
            {clash ? (
              <Small role="note">{clash}</Small>
            ) : (
              <Small>
                {reused
                  ? `This batch already drafts ${reusedLabel}, so the Part uses that draft.`
                  : `The new ${WHAT[offer.field]} is kept with this batch as a draft until it is created.`}
              </Small>
            )}
          </div>
        )
      })}
      {problem && <Small role="alert">{problem}</Small>}
      {retry && (
        <Button size="sm" variant="ghost" onClick={() => void retry()}>
          Load current values
        </Button>
      )}
    </Offers>
  )
}

const Offers = styled.section`
  display: grid;
  gap: ${space[4]};
  padding: ${space[6]};
  border: 1px solid ${color.line};
  border-radius: ${radius.card};
  div {
    display: grid;
    gap: ${space[1]};
    justify-items: start;
  }
`
