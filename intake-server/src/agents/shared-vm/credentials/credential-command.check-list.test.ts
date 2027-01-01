import { assert, describe, test } from 'vitest'
import { claudeApiModels } from '#/agents/model-catalog/normalise.ts'
import {
  COMMAND_ANSWER_LIMIT,
  COMMAND_PROTOCOL,
  guestCommandAnswer,
  listedPages,
} from './credential-command.ts'

describe('shared-vm-credential-command-check-list', () => {
  const versionId = 'a'.repeat(32)
  const credential = 'sk-ant-oat01-check-list-sentinel_value'
  const checkedAt = '2026-12-21T04:00:00.000Z'

  function page(ids: string[]) {
    return {
      data: ids.map((id) => ({ type: 'model', id, display_name: `Claude ${id}`, created_at: 'x' })),
      has_more: false,
    }
  }

  /** Accepted by the normaliser, but too large once trimmed for an answer (probed: 71 KB). */
  function largePage() {
    const level = (i: number) => ('l' + i).padEnd(32, 'x')
    const effort = Object.fromEntries(
      Array.from({ length: 8 }, (_, j) => [level(j), { supported: true }]),
    )
    return {
      data: Array.from({ length: 100 }, (_, i) => ({
        id: `claude-model-${i}`.padEnd(128, 'a'),
        display_name: 'N'.repeat(79) + (i % 10),
        capabilities: { effort: { supported: true, ...effort } },
      })),
    }
  }

  test('a check keeps its pages as a catalogue read sends them', () => {
    const pages = [page(['claude-opus-5-5', 'claude-sonnet-5-5'])]
    const listed = listedPages(pages, credential)
    assert.deepEqual(listed, [
      {
        data: [
          { id: 'claude-opus-5-5', display_name: 'Claude claude-opus-5-5' },
          { id: 'claude-sonnet-5-5', display_name: 'Claude claude-sonnet-5-5' },
        ],
      },
    ])
    assert.strictEqual(claudeApiModels(listed!).length, 2)
  })

  test('pages the normaliser refuses, or too large for an answer, are kept as none', () => {
    assert.strictEqual(listedPages([page(['not a model id'])], credential), null)
    const large = [largePage()]
    assert.strictEqual(claudeApiModels(large).length, 100)
    assert.isAbove(Buffer.byteLength(JSON.stringify(large)), COMMAND_ANSWER_LIMIT - 1024)
    assert.strictEqual(listedPages(large, credential), null)
  })

  test('pages that repeat the checked credential are kept as none', () => {
    const pages = [page(['claude-opus-5-5', credential])]
    assert.strictEqual(claudeApiModels(pages).length, 2)
    assert.strictEqual(listedPages(pages, credential), null)
    assert.isNotNull(listedPages(pages, 'sk-ant-oat01-another_token_0123456789'))
  })

  test('the answer frame has the catalogue’s room; requests keep theirs; version 4', () => {
    assert.strictEqual(COMMAND_ANSWER_LIMIT, 64 * 1024)
    assert.strictEqual(COMMAND_PROTOCOL, 'bench-credential-command/4')
  })

  test('a held answer carries the guest’s pages or the worker’s mark, never both or neither', () => {
    const key = {
      provider: 'claude',
      kind: 'key',
      outcome: 'held',
      version_id: versionId,
      model_count: 2,
      checked_at: checkedAt,
      checked: 'provider',
    }
    const token = {
      provider: 'claude',
      outcome: 'held',
      version_id: versionId,
      model_count: 2,
      checked: 'provider',
    }
    for (const held of [key, token]) {
      for (const list of [
        { models_pages: [page(['claude-opus-5-5'])] },
        { models_pages: null },
        { listed: true },
        { listed: false },
      ]) {
        assert.deepEqual<unknown>(guestCommandAnswer('claude', { ...held, ...list }), {
          ...held,
          ...list,
        })
      }
      for (const list of [
        {},
        { models_pages: null, listed: false },
        { models_pages: 'pages' },
        { listed: 'yes' },
      ]) {
        assert.throws(
          () => guestCommandAnswer('claude', { ...held, ...list }),
          undefined,
          undefined,
        )
      }
    }
  })
})
