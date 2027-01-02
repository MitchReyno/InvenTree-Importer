import type { LiveTopicDto as LiveTopic } from '@invimport/contracts'
import { describe, expect, test } from 'vitest'
import { sessionListKey } from '#/agents/session-list'
import { classifyKey, refetchable, relevanceOf, type LiveSignal } from './live-relevance'
import { serverQueryKey, type ServerScope } from './scope'

const scope: ServerScope = {
  origin: 'http://127.0.0.1:4310',
  actorId: 'a0000000-0000-4000-8000-000000000001',
  targetId: 'b0000000-0000-4000-8000-000000000001',
  targetContextId: 'c0000000-0000-4000-8000-000000000001',
}
const batchA = '10000000-0000-4000-8000-00000000000a'
const batchB = '10000000-0000-4000-8000-00000000000b'
const job = '20000000-0000-4000-8000-000000000001'

const frame = (batchId: string, ...topics: LiveTopic[]): LiveSignal => ({
  kind: 'changed',
  batchId,
  topics,
})

/** [command, display] for a frame on batch A. */
type Expected = [boolean, boolean]

describe('relevance of a frame on batch A', () => {
  const keys = {
    capture: serverQueryKey(scope, 'capture', batchA),
    media: serverQueryKey(scope, 'media', batchA),
    processing: serverQueryKey(scope, 'processing', batchA),
    attempts: serverQueryKey(scope, 'processing', batchA, 'history', job, 'attempts'),
    newest: serverQueryKey(scope, 'processing', batchA, 'history', job, 'newest', 'all'),
    captureStatus: serverQueryKey(scope, 'processing', batchA, 'status', '4'),
    activity: serverQueryKey(scope, 'processing', batchA, 'activity'),
    sessions: serverQueryKey(scope, 'agent-sessions', 'all'),
    everyBatchSessions: sessionListKey(scope, { filter: 'all' }),
    batchSessions: sessionListKey(scope, { filter: 'all', batch_id: batchA }),
    headerWork: serverQueryKey(scope, 'header-work', batchB),
    signInFailures: serverQueryKey(scope, 'provider-sign-in-failures'),
    agentSettings: serverQueryKey(scope, 'agent-settings'),
    candidatesB: serverQueryKey(scope, 'catalogue-candidates', batchB, 'part'),
    mappingsB: serverQueryKey(scope, 'category-mappings', batchB, '81'),
    boughtAsB: serverQueryKey(scope, 'bought-as', batchB, job, '4'),
    existingPartB: serverQueryKey(scope, 'existing-part', batchB, '41'),
    rawOutput: serverQueryKey(scope, 'raw-output-list', 'attempt'),
    candidatesSettings: serverQueryKey(scope, 'catalogue-candidates', 'settings', 'part'),
    modelCatalog: serverQueryKey(scope, 'model-catalog'),
    providerStatus: serverQueryKey(scope, 'provider-status'),
    brief: ['session-brief', ...serverQueryKey(scope).slice(1), batchA, job, 'attempt', 1],
  }

  test.each<[keyof typeof keys, LiveTopic[], Expected]>([
    // Batch content: its own batch's content topics only.
    ['capture', ['capture'], [true, true]],
    ['capture', ['sessions'], [false, false]],
    ['capture', ['status'], [false, false]],
    ['media', ['review', 'status'], [true, true]],
    // Session-affected batch reads: anything but status moves commands; status shows as sessions.
    ['processing', ['sessions'], [true, true]],
    ['processing', ['status'], [false, true]],
    // The attempt list shows no status text.
    ['attempts', ['status'], [false, false]],
    // Status-affected reads.
    ['newest', ['status'], [false, true]],
    ['captureStatus', ['status'], [false, true]],
    ['captureStatus', ['sessions', 'status'], [true, true]],
    ['activity', ['processing'], [true, true]],
    // Scope summaries follow any batch; status traffic moves only their display.
    ['sessions', ['sessions'], [true, true]],
    ['sessions', ['status'], [false, true]],
    ['everyBatchSessions', ['sessions'], [true, true]],
    // A list narrowed to batch A follows only A's frames.
    ['batchSessions', ['sessions'], [true, true]],
    ['batchSessions', ['status'], [false, true]],
    ['headerWork', ['capture'], [true, true]],
    ['headerWork', ['status'], [false, true]],
    // Summaries with no status text ignore status traffic entirely.
    ['signInFailures', ['status'], [false, false]],
    ['signInFailures', ['sessions'], [true, true]],
    ['agentSettings', ['status'], [false, false]],
    // Target catalogue: another batch's review frame can add target records.
    ['candidatesB', ['review'], [true, true]],
    ['candidatesB', ['capture'], [false, false]],
    ['mappingsB', ['review'], [true, true]],
    ['mappingsB', ['capture'], [false, false]],
    ['boughtAsB', ['review'], [true, true]],
    ['boughtAsB', ['media'], [false, false]],
    ['existingPartB', ['review'], [true, true]],
    // Raw output follows session changes on any batch.
    ['rawOutput', ['sessions'], [true, true]],
    ['rawOutput', ['status'], [false, false]],
    ['candidatesSettings', ['review'], [true, true]],
    // Scope-only and effectful reads ignore ordinary frames.
    ['modelCatalog', ['capture', 'media', 'processing', 'review', 'sessions'], [false, false]],
    ['providerStatus', ['sessions'], [false, false]],
    // An open brief re-reads when its batch's media changes.
    ['brief', ['media'], [true, true]],
    ['brief', ['capture'], [false, false]],
  ])('%s for %j', (name, topics, [command, display]) => {
    expect(relevanceOf(keys[name], frame(batchA, ...topics))).toEqual({ command, display })
  })

  test.each<[keyof typeof keys, LiveTopic[], Expected]>([
    ['processing', ['status'], [false, false]],
    ['captureStatus', ['status'], [false, false]],
    ['sessions', ['status'], [false, false]],
    ['headerWork', ['status'], [false, false]],
    // What pushed lines don't show is read again.
    ['newest', ['status'], [false, true]],
    ['activity', ['status'], [false, true]],
    // Any other change in the window still counts.
    ['captureStatus', ['sessions', 'status'], [true, true]],
    ['headerWork', ['review', 'status'], [true, true]],
  ])('%s for %j once its status lines were pushed', (name, topics, [command, display]) => {
    const signal = { ...frame(batchA, ...topics), statusPushed: true }
    expect(relevanceOf(keys[name], signal)).toEqual({ command, display })
  })

  test('a frame on another batch leaves batch-scoped reads alone', () => {
    const other = frame(batchB, 'capture', 'media', 'processing', 'sessions', 'status')
    for (const name of [
      'capture',
      'processing',
      'attempts',
      'newest',
      'brief',
      'batchSessions',
    ] as const) {
      expect(relevanceOf(keys[name], other)).toEqual({ command: false, display: false })
    }
    expect(relevanceOf(keys.everyBatchSessions, other)).toEqual({ command: true, display: true })
  })

  test('a settings save is relevant to every read but the effectful ones', () => {
    const saved: LiveSignal = { kind: 'agent_settings' }
    for (const [name, key] of Object.entries(keys)) {
      const expected = name !== 'providerStatus'
      expect(relevanceOf(key, saved)).toEqual({ command: expected, display: expected })
    }
  })

  test('a boundary is relevant to every read but the effectful ones', () => {
    const boundary: LiveSignal = { kind: 'boundary' }
    for (const [name, key] of Object.entries(keys)) {
      const expected = name === 'providerStatus' ? false : true
      expect(relevanceOf(key, boundary)).toEqual({ command: expected, display: expected })
    }
    const readiness = serverQueryKey(scope, 'agent-readiness')
    expect(relevanceOf(readiness, boundary)).toEqual({ command: false, display: false })
  })
})

describe('unclassified reads', () => {
  const unclassified = [...serverQueryKey(scope), 'not-a-family', batchA]

  test('are relevant to every frame, status-only included', () => {
    expect(classifyKey(unclassified)?.relevanceClass).toBeUndefined()
    expect(relevanceOf(unclassified, frame(batchB, 'status'))).toEqual({
      command: true,
      display: true,
      unclassified: true,
    })
  })

  test('are refetched only when registered read-only', () => {
    expect(refetchable(unclassified, undefined)).toBe(false)
    expect(refetchable(unclassified, { readOnly: false })).toBe(false)
    expect(refetchable(unclassified, { readOnly: true })).toBe(true)
  })

  test('classified reads are refetchable by classification, effectful ones never', () => {
    expect(refetchable(serverQueryKey(scope, 'capture', batchA), undefined)).toBe(true)
    expect(refetchable(serverQueryKey(scope, 'provider-status'), { readOnly: true })).toBe(false)
  })
})
