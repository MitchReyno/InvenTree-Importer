import styled from 'styled-components'
import type { BatchRecordDto, CaptureSnapshotDto, CapturePartSpecDto } from '@invimport/contracts'
import { color, radius, space } from '#/theme/generated/tokens'
import { Button, Small } from '#/components/ui'
import { offerChange } from '#/records/catalogue-drafts'
import { useRecordSave, type Save } from './draft'

type Offer = NonNullable<BatchRecordDto['draft_offers']>[number]

const WHAT: Record<Offer['field'], string> = {
  category: 'category',
  parameter: 'parameter template',
  manufacturer: 'manufacturer',
}

function offerText(offer: Offer) {
  if (offer.field === 'parameter') {
    return offer.template
      ? `Link ${offer.name} to this Part’s category and set it to ${offer.value}`
      : `Create ${offer.name} as a new parameter template and set it to ${offer.value}`
  }
  if (offer.field === 'manufacturer') {
    return `Create ${offer.name} as a new manufacturer, with part number ${offer.number}`
  }
  return `Create ${offer.name} as a new category and move this Part into it`
}

/**
 * Proposed records this deployment can create, offered beside the existing choices. Taking one
 * drafts it and puts it to use on the Part in one save, from the Part as this page shows it.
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
  return (
    <Offers aria-label="Create as a draft">
      <strong>Create as a draft</strong>
      {offers.map((offer, index) => (
        <div key={index}>
          <Button
            size="sm"
            disabled={disabled || busy}
            onClick={() => void send(offerChange(spec, partId, offer, () => crypto.randomUUID()))}
          >
            {offerText(offer)}
          </Button>
          {offer.reason && <Small>Proposed because: {offer.reason}</Small>}
          <Small>
            The new {WHAT[offer.field]} is kept with this batch as a draft until it is created.
          </Small>
        </div>
      ))}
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
