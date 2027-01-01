import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  clearDrafts,
  clearPending,
  confirmPending,
  confirmQueued,
  editPending,
  hasPendingMessages,
  hasSentMessages,
  holdRequest,
  pendingMessage,
  releaseRequest,
  subscribePendingMessages,
} from './pending-messages'

describe('pending-messages', () => {
  afterEach(() => clearPending(''))

  const request = { jobId: 'job', attemptId: 'attempt', text: 'Try the label', key: 'key' }

  it('keeps the request a message was sent as, until it is let go', () => {
    editPending('batch/a', 'Try the label')
    holdRequest('batch/a', request, 'unconfirmed')
    expect(pendingMessage('batch/a')).toEqual({
      text: 'Try the label',
      request: { ...request, state: 'unconfirmed' },
    })
    expect(pendingMessage('batch/b').request).toBeNull()
    releaseRequest('batch/a')
    expect(pendingMessage('batch/a')).toEqual({ text: 'Try the label', request: null })
  })

  it('makes edited text a new message', () => {
    holdRequest('batch/a', request, 'unconfirmed')
    editPending('batch/a', 'Try the back')
    expect(pendingMessage('batch/a')).toEqual({ text: 'Try the back', request: null })
  })

  it('holds a draft until it is confirmed, emptied or discarded', () => {
    expect(hasPendingMessages()).toBe(false)
    editPending('batch/a', ' ')
    expect(hasPendingMessages()).toBe(false)
    editPending('batch/a', 'Try the label')
    expect(hasPendingMessages()).toBe(true)
    confirmPending('batch/a')
    expect(hasPendingMessages()).toBe(false)
    expect(pendingMessage('batch/a')).toEqual({ text: '', request: null })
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

  it('keeps what was sent when drafts are discarded', () => {
    editPending('one/a', 'Draft')
    holdRequest('one/b', request, 'sending')
    holdRequest('one/c', request, 'unconfirmed')
    clearDrafts('one/')
    expect(pendingMessage('one/a').text).toBe('')
    expect(pendingMessage('one/b').request).not.toBeNull()
    expect(pendingMessage('one/c').request).not.toBeNull()
    expect(hasSentMessages()).toBe(true)
  })

  it('keeps that a message arrived, which is no longer unsaved work', () => {
    holdRequest('one/a', request, 'sending')
    confirmQueued('one/a')
    expect(pendingMessage('one/a')).toEqual({ text: '', request: null, queued: 'Try the label' })
    expect(hasPendingMessages()).toBe(false)
    expect(hasSentMessages()).toBe(false)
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
