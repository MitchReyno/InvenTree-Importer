import { useQueryClient } from '@tanstack/react-query'
import styled from 'styled-components'
import {
  datasheetAdvice,
  webPageUrlAccepted,
  type BatchRecordDto,
  type MediaDatasheetFetchDto,
  type MediaReceiptDto,
} from '@invimport/contracts'
import { Banner, Button, Link, Small } from '#/components/ui'
import { useApiClients, useServerScope } from '#/context'
import { batchHref } from '#/navigation/batch-route'
import { useReportDirty } from '#/navigation/useReportDirty'
import { useRetainedCommand, type RetainedCommand } from '#/operator/useRetainedCommand'
import { serverQueryKey } from '#/queries/scope'
import { color, radius, space, type } from '#/theme/generated/tokens'

type Offer = NonNullable<BatchRecordDto['datasheet_fetch']>

type Props = {
  batchId: string
  offer: Offer
  /** False on a proposed Part, which has no attachment to choose until it is confirmed. */
  hasPart: boolean
  disabled: boolean
  /** Records no longer offers it, so nothing can be sent from here, not even again. */
  closed: boolean
  report: (dirty: boolean) => void
}

/** Why the last try failed and, while an earlier one may have kept the copy, that too. */
function failureText({
  failure,
  message,
  pending,
  closed,
}: Pick<RetainedCommand<unknown, unknown>, 'failure' | 'message' | 'pending'> & {
  closed: boolean
}) {
  if (failure?.kind === 'uncertain') {
    return closed
      ? 'The copy may not have been kept, and it can’t be fetched again from here.'
      : 'The copy may not have been kept. Try again: it can’t be kept twice.'
  }
  if (closed && pending && failure?.kind === 'rejected') {
    return `${message} An earlier try may have kept the copy.`
  }
  return pending && failure?.kind === 'rejected'
    ? `${message} An earlier try may have kept the copy, and trying again can’t keep it twice.`
    : message
}

/** Fetch PDF: keeps a copy of the datasheet Research found only an address for. */
export function DatasheetFetch({ batchId, offer, hasPart, disabled, closed, report }: Props) {
  const { media } = useApiClients()
  const scope = useServerScope()
  const queryClient = useQueryClient()
  // TODO(#1435): closing the page or "Stop trying" forgets the key, so the same PDF can be kept twice.
  const command = useRetainedCommand<MediaDatasheetFetchDto, MediaReceiptDto>((input, key) =>
    media!.fetchDatasheet!(batchId, input, key),
  )
  // A fetch whose outcome isn't known is unsent work until it is retried or dropped.
  useReportDirty(command.busy || command.pending, report)

  if (!media?.fetchDatasheet) {
    return null
  }

  const { copy, lot_id, url } = offer
  const fetchable = copy === undefined || copy.state === 'unusable'

  async function send(attempt: () => Promise<MediaReceiptDto | null>) {
    report(true)
    const receipt = await attempt()
    report(command.hasPendingIntent())
    if (receipt) {
      await queryClient.invalidateQueries({ queryKey: serverQueryKey(scope, 'records', batchId) })
    }
  }

  function discard() {
    command.discard()
    report(false)
  }

  return (
    <Section aria-label="Datasheet file">
      <Heading>Datasheet</Heading>
      <Address>
        Research found it at{' '}
        {webPageUrlAccepted(url) ? (
          <Link href={url} target="_blank" rel="noopener noreferrer">
            {url}
          </Link>
        ) : (
          url
        )}
      </Address>
      <Small role="status">
        {!closed &&
          datasheetAdvice({ kind: 'address', fetch: offer }, { hasPart, readOn: 'record' })}{' '}
        {copy && (
          <Link href={batchHref(batchId, { tab: 'capture', photoId: copy.evidence_id })}>
            Open the copy
          </Link>
        )}
      </Small>
      {(fetchable || command.pending) && (
        <Actions>
          <Button
            size="sm"
            disabled={disabled || command.busy || command.boundary}
            onClick={() =>
              void send(command.pending ? command.retry : () => command.submit({ lot_id, url }))
            }
          >
            {command.busy ? 'Fetching…' : command.pending ? 'Try again' : 'Fetch PDF'}
          </Button>
          {command.pending && !command.busy && (
            <Button size="sm" variant="ghost" onClick={discard}>
              Stop trying
            </Button>
          )}
        </Actions>
      )}
      {command.failure && (
        <div role="alert">
          <Banner tone="bad">{failureText({ ...command, closed })}</Banner>
        </div>
      )}
    </Section>
  )
}

const Section = styled.section`
  display: grid;
  gap: ${space[3]};
  padding: ${space[6]};
  border: 1px solid ${color.line};
  border-radius: ${radius.card};
`
const Heading = styled.h3`
  margin: 0;
  ${type.h3}
`
const Address = styled.p`
  margin: 0;
  overflow-wrap: anywhere;
`
const Actions = styled.div`
  display: flex;
  flex-wrap: wrap;
  gap: ${space[3]};
`
