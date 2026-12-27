import { expect, test, vi } from 'vitest'
import { fakeSessionChannel } from '#/test/session-channel'
import { openSessionTabs } from './session-tabs'

test('news reaches the other tabs, not the one that announced it', () => {
  const channel = fakeSessionChannel()
  const mine = vi.fn()
  const theirs = vi.fn()
  const here = openSessionTabs(mine)
  const there = openSessionTabs(theirs)

  here.announce('signed_out')
  expect(theirs).toHaveBeenCalledWith('signed_out')
  expect(mine).not.toHaveBeenCalled()

  there.close()
  here.announce('signed_in')
  expect(theirs).toHaveBeenCalledOnce()
  here.close()
  expect(channel.openCount()).toBe(0)
})

test('ignores anything that is not news', () => {
  const channel = fakeSessionChannel()
  const heard = vi.fn()
  const tabs = openSessionTabs(heard)
  channel.hear({ type: 'signed_out' })
  channel.hear('something else')
  expect(heard).not.toHaveBeenCalled()
  tabs.close()
})

test('a browser without channels still opens the page', () => {
  vi.stubGlobal('BroadcastChannel', undefined)
  const tabs = openSessionTabs(() => undefined)
  expect(() => tabs.announce('signed_in')).not.toThrow()
  tabs.close()
})
