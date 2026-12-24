import { useState } from 'react'
import type { CaptureSnapshotDto, PreparationIssuePageDto } from '@invimport/contracts'
import { useServerScope } from '#/context'
import { serverQueryKey } from '#/queries/scope'
import { useFreshRead } from '#/queries/useFreshRead'
import { issueDraftHref, issueText } from '#/changes/catalogue-issues'
import { Button, Link, Paragraph } from '#/components/ui'

interface Props {
  pageId: string
  batch: CaptureSnapshotDto
  read: (id: string) => Promise<PreparationIssuePageDto>
}

/** Immutable pages from this preparation. Fetch details only when a reason is expanded. */
export function PreparationIssues({ pageId, batch, read }: Props) {
  const scope = useServerScope()
  const [expanded, setExpanded] = useState<string | null>(null)
  const [more, setMore] = useState(false)
  const { data, query } = useFreshRead({
    queryKey: serverQueryKey(scope, 'preparation-issues', batch.id, pageId),
    queryFn: () => read(pageId),
  })
  if (!data) {
    return query.isError ? (
      <Button onClick={() => void query.refetch()}>Retry loading issues</Button>
    ) : (
      <Paragraph>Loading issues…</Paragraph>
    )
  }
  return (
    <div>
      {data.kind === 'groups' ? (
        <ul>
          {data.groups.map((group) => {
            const label = group.lot_id
              ? (batch.lots.find((lot) => lot.id === group.lot_id)?.label ?? group.lot_id)
              : 'Batch'
            const open = expanded === group.details
            return (
              <li key={group.details}>
                <Button
                  aria-expanded={open}
                  onClick={() => setExpanded(open ? null : group.details)}
                >
                  {label} · {group.code.replaceAll('_', ' ')} ({group.count})
                </Button>
                {open && (
                  <PreparationIssues
                    key={group.details}
                    pageId={group.details}
                    batch={batch}
                    read={read}
                  />
                )}
              </li>
            )
          })}
        </ul>
      ) : (
        <ol>
          {data.issues.map((issue, index) => {
            const draft = issueDraftHref(batch, issue)
            return (
              <li key={index}>
                {issueText(batch, issue)}
                {draft && (
                  <>
                    {' '}
                    <Link href={draft}>Open draft</Link>
                  </>
                )}
              </li>
            )
          })}
        </ol>
      )}
      {data.next &&
        (more ? (
          <PreparationIssues key={data.next} pageId={data.next} batch={batch} read={read} />
        ) : (
          <Button onClick={() => setMore(true)}>
            Show more {data.kind === 'groups' ? 'reasons' : 'issues'}
          </Button>
        ))}
    </div>
  )
}
