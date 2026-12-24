import { MAX_RETURN_PATH_LENGTH, type SignInFailure } from '@invimport/contracts'

const FAILURES: readonly SignInFailure[] = ['failed', 'unavailable', 'access_denied']

/** Why the sign-in that opened this page failed, from the address the server sent it back to. */
export function failureInAddress(search: string): SignInFailure | null {
  const named = new URLSearchParams(search).get('sign_in')
  return FAILURES.find((failure) => failure === named) ?? null
}

/** This page's address without a sign-in's outcome, for a sign-in to return to. */
export function returnPath({
  pathname,
  search,
  hash,
}: Pick<Location, 'pathname' | 'search' | 'hash'>) {
  const query = new URLSearchParams(search)
  query.delete('sign_in')
  const path = `${pathname}${query.size ? `?${query}` : ''}${hash}`
  return path.length > MAX_RETURN_PATH_LENGTH ? '/' : path
}
