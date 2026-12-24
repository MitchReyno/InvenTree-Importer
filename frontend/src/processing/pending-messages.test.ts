import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  clearPending,
  confirmPending,
  editPending,
  hasPendingMessages,
  pendingMessage,
  sendKey,
  subscribePendingMessages,
} from './pending-messages'

describe('pending-messages', () => {
  afterEach(() => clearPending(''))

  it('sends the same text again under the same key', () => {
    editPending('batch/a', 'Try the label')
    const key = sendKey('batch/a', 'Try the label')

    expect(pendingMessage('batch/a')).toEqual({ text: 'Try the label', key })
    expect(sendKey('batch/a', 'Try the label')).toBe(key)
    expect(sendKey('batch/b', 'Try the label')).not.toBe(key)
  })

  it('makes edited text a new message', () => {
    const key = sendKey('batch/a', 'Try the label')
    editPending('batch/a', 'Try the back')

    expect(pendingMessage('batch/a')).toEqual({ text: 'Try the back', key: null })
    expect(sendKey('batch/a', 'Try the back')).not.toBe(key)
  })

  it('holds a draft until it is confirmed, emptied or discarded', () => {
    expect(hasPendingMessages()).toBe(false)
    editPending('batch/a', ' ')
    expect(hasPendingMessages()).toBe(false)
    editPending('batch/a', 'Try the label')
    expect(hasPendingMessages()).toBe(true)
    confirmPending('batch/a')
    expect(hasPendingMessages()).toBe(false)
    expect(pendingMessage('batch/a')).toEqual({ text: '', key: null })
    editPending('batch/a', 'Again')
    editPending('batch/a', '')
    expect(hasPendingMessages()).toBe(false)
  })

  it('discards only the drafts under a prefix', () => {
    editPending('one/a', 'First')
    editPending('two/a', 'Second')
    clearPending('one/')

    expect(pendingMessage('one/a').text).toBe('')
    expect(pendingMessage('two/a').text).toBe('Second')
  })

  it('tells its listeners of each change, and of nothing else', () => {
    const listener = vi.fn()
    const leave = subscribePendingMessages(listener)

    editPending('one/a', 'First')
    expect(listener).toHaveBeenCalledTimes(1)
    confirmPending('one/b')
    clearPending('two/')
    expect(listener).toHaveBeenCalledTimes(1)
    clearPending('one/')
    expect(listener).toHaveBeenCalledTimes(2)
    leave()
    editPending('one/a', 'First')
    expect(listener).toHaveBeenCalledTimes(2)
  })
})
