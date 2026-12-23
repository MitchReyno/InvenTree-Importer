import { useApiClients, useServerScope } from '#/context'
import { serverQueryKey } from '#/queries/scope'
import { useFreshRead } from '#/queries/useFreshRead'
import { mediaDisplayLabels } from './identity-labels'

/** A cited version's name, and whether its file is deleted; none until the batch's media is read. */
export function useCitedVersion(batchId: string, versionId: string) {
  const { media } = useApiClients()
  const scope = useServerScope()
  const { data } = useFreshRead({
    queryKey: serverQueryKey(scope, 'media', batchId),
    queryFn: () => {
      if (!media) {
        throw new Error('media_unavailable')
      }
      return media.snapshot(batchId)
    },
    enabled: media !== undefined,
  })
  const name = data && mediaDisplayLabels(data.evidence, data.removed).versions.get(versionId)
  if (!name) {
    return undefined
  }

  return {
    name,
    deleted: !data.evidence.some((item) => item.versions.some(({ id }) => id === versionId)),
  }
}
