const CHANNEL = 'bench-intake.session'

export type SessionNews = 'signed_in' | 'signed_out'

const isNews = (value: unknown): value is SessionNews =>
  value === 'signed_in' || value === 'signed_out'

/** Tells this browser's other tabs of a sign-in or sign-out, and hears theirs, until closed. */
export function openSessionTabs(onNews: (news: SessionNews) => void) {
  // Without the API each tab still learns from its own reads.
  const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel(CHANNEL) : undefined
  if (channel) {
    channel.onmessage = (event: MessageEvent<unknown>) => {
      if (isNews(event.data)) {
        onNews(event.data)
      }
    }
  }

  return {
    announce: (news: SessionNews) => channel?.postMessage(news),
    close: () => channel?.close(),
  }
}
