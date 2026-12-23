import type { ConnectionStatusDto } from '@invimport/contracts'
import { serverQueryKey } from '#/queries/scope'
import { useCachedData } from '#/queries/useCachedData'
import { safeTargetNavigation } from './observations'
import { useServerScope } from '#/context'

/** The InvenTree web address from the header's connection read; this never reads it again. */
export function useTargetNavigation() {
  const scope = useServerScope()
  const connection = useCachedData<ConnectionStatusDto>(serverQueryKey(scope, 'header-connection'))
  return safeTargetNavigation(connection?.target?.navigation_url)
}
