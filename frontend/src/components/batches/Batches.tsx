import { Banner, Button, media, onField, PageStack, ReadState } from '#/components/ui'
import { Input } from '#/forms'
import { useEffect, useRef, useState } from 'react'
import { NewBatchForm } from './NewBatchForm'
import { BatchRow } from './BatchRow'
import type { InboxBatch } from './batchState'
import { Card, CardTitle } from './Card'
import { ContinueCard } from './ContinueCard'
import type { CaptureListDto, CaptureListQueryDto } from '@invimport/contracts'
import type { BatchCreate } from '@invimport/contracts/api'
import type { Client } from '#/capture/client'
import styled from 'styled-components'
import { color, size, space, type, typeVar } from '#/theme/generated/tokens'
import { serverQueryKey } from '#/queries/scope'
import { useFreshRead, type FreshPhase } from '#/queries/useFreshRead'
import { BatchesSkeleton } from './BatchesSkeleton'
import { useRetainedPollInterval, useServerScope } from '#/context'

interface BatchesClient extends Omit<Client, 'list'> {
  list: (query?: CaptureListQueryDto) => Promise<{ batches: InboxBatch[]; truncated: boolean }>
  /** Optional ten-row identity-only list, resolved independently before workflow enrichment. */
  listIdentities?: (query?: CaptureListQueryDto) => Promise<CaptureListDto>
}
interface Props {
  client: BatchesClient
  onDirtyChange: (dirty: boolean) => void
}

const INBOX_PAGE_SIZE = 10

function mergeInboxPages(
  identities: CaptureListDto | undefined,
  enriched: { batches: InboxBatch[]; truncated: boolean } | undefined,
  identitiesUpdatedAt: number,
  enrichedUpdatedAt: number,
): { batches: InboxBatch[]; truncated: boolean } | undefined {
  if (!identities) {
    return enriched
  }
  if (!enriched) {
    return { batches: identities.batches, truncated: identities.truncated }
  }
  const sameMembership =
    identities.batches.length === enriched.batches.length &&
    identities.batches.every(
      (item, index) =>
        enriched.batches[index]?.id === item.id &&
        enriched.batches[index]?.revision === item.revision,
    )
  if (sameMembership) {
    return enriched
  }
  const enrichedById = new Map(enriched.batches.map((item) => [item.id, item]))
  const identitiesHasNewerRevision = identities.batches.some((item) => {
    const match = enrichedById.get(item.id)
    return match !== undefined && BigInt(item.revision) > BigInt(match.revision)
  })
  const enrichedHasNewerRevision = identities.batches.some((item) => {
    const match = enrichedById.get(item.id)
    return match !== undefined && BigInt(match.revision) > BigInt(item.revision)
  })
  if (enrichedHasNewerRevision && !identitiesHasNewerRevision) {
    return enriched
  }
  if (!identitiesHasNewerRevision && enrichedUpdatedAt >= identitiesUpdatedAt) {
    return enriched
  }
  // Identities is newer than enrichment: attach workflow only where ID and revision still match.
  return {
    batches: identities.batches.map((item) => {
      const match = enrichedById.get(item.id)
      return match && match.revision === item.revision ? match : item
    }),
    truncated: identities.truncated,
  }
}

/** A failed read says nothing of whether a batch can be read, so an earlier read's marks don't stay. */
const withoutMarks = (page: { batches: InboxBatch[]; truncated: boolean }) => ({
  ...page,
  batches: page.batches.map((batch) =>
    batch.workflow === null ? { ...batch, workflow: undefined } : batch,
  ),
})

function inboxListPhase(
  hasBatches: boolean,
  hasIdentitiesClient: boolean,
  identitiesPhase: FreshPhase,
  enrichedPhase: FreshPhase,
): FreshPhase {
  const bothFailed =
    (!hasIdentitiesClient || identitiesPhase === 'failed') && enrichedPhase === 'failed'
  if (hasBatches) {
    if (identitiesPhase === 'current' || enrichedPhase === 'current') {
      return 'current'
    }
    return bothFailed ? 'failed' : 'refreshing'
  }
  return bothFailed ? 'failed' : 'empty'
}

export function Batches({ client, onDirtyChange }: Props) {
  const scope = useServerScope()
  const pollInterval = useRetainedPollInterval()
  const [archived, setArchived] = useState(false)
  const [creating, setCreating] = useState(false)
  const [search, setSearch] = useState('')
  const [submitted, setSubmitted] = useState('')
  const [offset, setOffset] = useState(0)
  const options = {
    q: submitted,
    archived: archived ? ('include' as const) : ('exclude' as const),
    offset: String(offset),
  }
  const optionsKey = JSON.stringify(options)
  const identitiesFresh = useFreshRead({
    queryKey: serverQueryKey(scope, 'batches-identities', optionsKey),
    queryFn: () => client.listIdentities!(options),
    enabled: client.listIdentities !== undefined,
  })
  // Polls at the retained interval: while coverage is lost, and every 15 s while the channel is
  // truncated, since an older batch outside the newest streams sends no hints.
  const fresh = useFreshRead({
    queryKey: serverQueryKey(scope, 'batches', optionsKey),
    queryFn: () => client.list(options),
    refetchInterval: pollInterval,
  })
  const identitiesQuery = identitiesFresh.query
  const batchesQuery = fresh.query
  const merged = mergeInboxPages(
    identitiesQuery.data,
    batchesQuery.data,
    identitiesQuery.dataUpdatedAt,
    batchesQuery.dataUpdatedAt,
  )
  const enrichmentFailed =
    merged !== undefined && (batchesQuery.isError || batchesQuery.fetchStatus === 'paused')
  const batches = enrichmentFailed ? withoutMarks(merged) : merged
  const enrichmentPending =
    batches !== undefined &&
    (batchesQuery.isPending || batchesQuery.isFetching) &&
    !enrichmentFailed
  const listFailed =
    batches === undefined &&
    (batchesQuery.isError || batchesQuery.fetchStatus === 'paused') &&
    (!client.listIdentities || identitiesQuery.isError || identitiesQuery.fetchStatus === 'paused')
  const listPhase = inboxListPhase(
    batches !== undefined,
    client.listIdentities !== undefined,
    identitiesFresh.phase,
    fresh.phase,
  )
  // Command identity outlives the mountable editor, including discard/reopen after lost ACK.
  const createIntent = useRef({ payload: '', key: crypto.randomUUID() })

  useEffect(() => () => onDirtyChange(false), [onDirtyChange])

  function reportDraftDirty(dirty: boolean) {
    if (dirty) {
      // A list refresh must not unmount an automatically opened form containing human input.
      setCreating(true)
    }
    onDirtyChange(dirty)
  }

  function createBatch(input: BatchCreate) {
    const payload = JSON.stringify(input)
    if (createIntent.current.payload !== payload) {
      createIntent.current = { payload, key: crypto.randomUUID() }
    }

    return client.create(input, createIntent.current.key)
  }

  const continued =
    !submitted && offset === 0 ? batches?.batches.find((batch) => !batch.archived) : undefined
  const visible = batches?.batches.filter((batch) => batch.id !== continued?.id) ?? []
  const emptyMessage = submitted
    ? 'No retained batches match this title.'
    : 'No other visible batches. Show archived or create a batch.'
  return (
    <Inbox>
      <PageHead>
        <Title>Batches</Title>
        <Button variant="primary" icon="+" onClick={() => setCreating(true)}>
          New batch
        </Button>
      </PageHead>
      {listFailed && (
        <Banner
          tone="bad"
          action={
            <Button
              size="sm"
              onClick={() => {
                if (client.listIdentities) {
                  void identitiesQuery.refetch()
                }
                void batchesQuery.refetch()
              }}
            >
              Retry retained batches
            </Button>
          }
        >
          <span role="alert">Cannot load retained batches. Check the connection and retry.</span>
        </Banner>
      )}
      {enrichmentFailed && (
        <Banner
          tone="warn"
          action={
            <Button size="sm" onClick={() => void batchesQuery.refetch()}>
              Retry batch summaries
            </Button>
          }
        >
          <span role="alert">
            Workflow summaries could not be loaded. Batch titles and links remain available.
          </span>
        </Banner>
      )}
      {(creating || (!submitted && offset === 0 && batches?.batches.length === 0)) && (
        <Card aria-labelledby="new-batch">
          <CardTitle id="new-batch">New batch</CardTitle>
          <NewBatchForm
            create={createBatch}
            onDirtyChange={reportDraftDirty}
            onDiscard={() => setCreating(false)}
          />
        </Card>
      )}
      {continued && (
        <ContinueCard
          batch={continued}
          enrichmentPending={enrichmentPending && continued.workflow === undefined}
        />
      )}
      <ListCard aria-labelledby="retained-batches">
        <ListHead>
          <ListLabel id="retained-batches">All batches · {visible.length}</ListLabel>
          <SearchForm
            role="search"
            onSubmit={(event) => {
              event.preventDefault()
              setOffset(0)
              setSubmitted(search.trim())
            }}
          >
            <label>
              <SearchInput
                type="search"
                aria-label="Search retained batches"
                value={search}
                maxLength={256}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="Find a batch by title"
              />
            </label>
            <Button type="submit" size="sm">
              Search
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => {
                setSearch('')
                setSubmitted('')
                setOffset(0)
              }}
            >
              Clear search
            </Button>
          </SearchForm>
          <ArchiveToggle>
            <input
              type="checkbox"
              checked={archived}
              onChange={(e) => {
                setArchived(e.target.checked)
                setOffset(0)
              }}
            />
            Show archived
          </ArchiveToggle>
        </ListHead>
        <ReadState phase={listPhase} hasData={batches !== undefined} skeleton={<BatchesSkeleton />}>
          {visible.length > 0 ? (
            <BatchList>
              {visible.map((b) => (
                <li key={b.id}>
                  <BatchRow
                    batch={b}
                    enrichmentPending={enrichmentPending && b.workflow === undefined}
                  />
                </li>
              ))}
            </BatchList>
          ) : (
            batches && <Note>{emptyMessage}</Note>
          )}
        </ReadState>
        {(offset > 0 || batches?.truncated) && (
          <Pagination aria-label="Batch pages">
            <Button
              size="sm"
              disabled={offset === 0 || batchesQuery.isFetching}
              onClick={() => setOffset((value) => Math.max(0, value - INBOX_PAGE_SIZE))}
            >
              Previous batches
            </Button>
            <Meta>Page {offset / INBOX_PAGE_SIZE + 1}</Meta>
            <Button
              size="sm"
              disabled={!batches?.truncated || batchesQuery.isFetching || offset >= 999990}
              onClick={() => setOffset((value) => value + INBOX_PAGE_SIZE)}
            >
              Next batches
            </Button>
          </Pagination>
        )}
      </ListCard>
    </Inbox>
  )
}

const Inbox = styled(PageStack).attrs({ as: 'section' })``

const PageHead = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: ${space[6]};
`

const Title = styled.h1`
  margin: 0;
  ${type.h1}
  ${onField}
`

const Meta = styled.span`
  font-size: ${typeVar.small.size};
  color: ${color.muted};
`

const ListCard = styled(Card)`
  padding: 0;
  overflow: hidden;
`

const ListHead = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: ${space[4]} ${space[6]};
  padding: ${space[5]} ${space[7]};
  border-bottom: 1px solid ${color.line};
`

const ListLabel = styled.h2`
  margin: 0 auto 0 0;
  ${type.label}
  color: ${color.muted};
`

const SearchForm = styled.form`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: ${space[3]};
  label {
    min-width: 200px;
  }
`

const SearchInput = styled(Input)`
  min-height: ${size.control};
  ${media.compact} {
    min-height: ${size.touch};
  }
`

const ArchiveToggle = styled.label`
  display: inline-flex;
  align-items: center;
  gap: ${space[3]};
  font-size: ${typeVar.small.size};
  color: ${color.muted};
  ${media.compact} {
    min-height: ${size.touch};
  }
`

const BatchList = styled.ul`
  margin: 0;
  padding: 0;
  list-style: none;
  li + li {
    border-top: 1px solid ${color.line};
  }
`

const Pagination = styled.nav`
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: ${space[4]};
  padding: ${space[6]} ${space[7]};
  border-top: 1px solid ${color.line};
`

const Note = styled.p`
  margin: 0;
  padding: ${space[6]} ${space[7]};
  color: ${color.muted};
`
