import type { BootstrapDto } from '@invimport/contracts'
import type { PageAccessStore } from './page-access'

/**
 * Applies each bootstrap answer to the page's access as it arrives. An answer to a request that
 * started before another tab signed in or out is dropped, and bootstrap is read again.
 */
export function usingLatestAccess<Context>(
  access: PageAccessStore,
  read: (context: Context) => Promise<BootstrapDto>,
) {
  return async (context: Context) => {
    for (;;) {
      const news = access.newsHeard()
      const answer = await read(context)
      if (access.newsHeard() === news) {
        access.apply({ type: 'answered', answer })
        return answer
      }
    }
  }
}
