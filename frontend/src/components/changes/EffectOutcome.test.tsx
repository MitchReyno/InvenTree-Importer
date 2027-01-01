import { fireEvent, screen } from '@testing-library/react'
import { expect, test, vi } from 'vitest'
import type { SupportedEffectResultDto } from '@invimport/contracts'
import { render } from '#/test/render'
import { EffectOutcome } from './EffectOutcome'
import { lostAnswers } from './fixtures/catalogue-round'
import { MADE, partRun, type Results } from './fixtures/existing-part-round'

const id = (n: number) => `0b6f9a52-4e1d-4c1a-9f65-${n.toString(16).padStart(12, '0')}`

const result = (certainty: 'confirmed' | 'unknown'): SupportedEffectResultDto => ({
  operation_key: id(1),
  part_subject_id: id(2),
  kind: 'create_location',
  label: 'Create new stock location',
  dependencies: [],
  inputs: { name: 'Reel shelf', description: '', parent: '43' },
  certainty,
  remote_pks: certainty === 'confirmed' ? ['12001'] : [],
  verification: null,
  recovery_action: null,
})

test('a confirmed new record is named and an uncertain one stays unresolved', () => {
  const view = render(
    <EffectOutcome effect={result('confirmed')} busy={false} recover={() => {}} />,
  )
  expect(screen.getByText('Created new location #12001')).toBeVisible()
  view.unmount()
  render(<EffectOutcome effect={result('unknown')} busy={false} recover={() => {}} />)
  expect(
    screen.getByText('The new location may have been created; this round never creates it again'),
  ).toBeVisible()
})

test('a batch’s order is named without saying this round sent it', () => {
  const effect = { ...result('confirmed'), kind: 'create_order' as const, remote_pks: ['61'] }
  render(<EffectOutcome effect={effect} busy={false} recover={() => {}} />)
  expect(screen.getByText('InvenTree has this batch’s new purchase order as #61')).toBeVisible()
})

const fill = (extra: Partial<SupportedEffectResultDto>): SupportedEffectResultDto => ({
  operation_key: id(3),
  part_subject_id: id(2),
  kind: 'parameter_fill',
  label: 'Fill Frequency on MCU-0012',
  dependencies: [],
  inputs: { part: '144', template: '205', data: '16 MHz' },
  certainty: 'none',
  remote_pks: [],
  verification: null,
  recovery_action: null,
  ...extra,
})

test('a recorded conflict says why nothing was written, and offers no retry', () => {
  render(
    <EffectOutcome
      effect={fill({ conflict: 'parameter_filled', recovery_action: 'resume_effect' })}
      busy={false}
      recover={() => {}}
    />,
  )
  expect(
    screen.getByText(
      'Not written: the parameter’s empty value was filled in InvenTree before this run could fill it. Nothing was changed. It isn’t sent again.',
    ),
  ).toBeVisible()
  expect(screen.queryByRole('button')).not.toBeInTheDocument()
})

test('a refused update says what it left as it was, and offers nothing', () => {
  const step = { inputs: {}, stock_item: '7104', remote_pks: ['7104'] }
  for (const [effect, text] of [
    [
      fill({ remote_pks: ['5501'], refused_fields: ['data'] }),
      'InvenTree refused the new value, so the value wasn’t changed. It isn’t sent again.',
    ],
    [
      fill({ kind: 'part_image', remote_pks: ['144'], refused_fields: ['image'] }),
      'InvenTree refused the new image, so the Part’s image wasn’t changed. It isn’t sent again.',
    ],
    [
      fill({ ...step, kind: 'link_stock_barcode', verification: 'missing_or_changed' }),
      'InvenTree refused this change, so the stock item’s barcode wasn’t changed. It isn’t sent again.',
    ],
    [
      fill({ ...step, kind: 'stock_tags' }),
      'InvenTree refused this change, so the stock item’s tags weren’t changed. It isn’t sent again.',
    ],
  ] as const) {
    const { unmount } = render(
      <EffectOutcome effect={{ ...effect, rejected: true }} busy={false} recover={() => {}} />,
    )
    expect(screen.getByText(text)).toBeVisible()
    expect(screen.queryByText(/Attributed IDs|Latest inspection/)).not.toBeInTheDocument()
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
    unmount()
  }
})

test('a refused stock note names its text, and not that it may be there already', () => {
  const note = {
    kind: 'stock_note',
    inputs: { title: 'Import notes' },
    rejected: true,
  } as const
  const after = 'so nothing was created. It isn’t sent again.'
  for (const [refused_fields, text] of [
    [['content'], `InvenTree refused this stock note’s text, ${after}`],
    [undefined, `InvenTree refused this stock note without naming a field, ${after}`],
  ] as const) {
    const effect = fill({ ...note, ...(refused_fields && { refused_fields: [...refused_fields] }) })
    const { unmount } = render(<EffectOutcome effect={effect} busy={false} recover={() => {}} />)
    expect(screen.getByText(text)).toBeVisible()
    unmount()
  }
})

test('a photo ruled out by a refused barcode link blames the link, not a missing record', () => {
  const photo = fill({
    kind: 'stock_attachment',
    inputs: {},
    stock_item: '7104',
    not_sent_because: 'not_made',
  })
  render(<EffectOutcome effect={photo} busy={false} recover={() => {}} />)
  expect(
    screen.getByText(
      'Not sent, and never will be: stock item #7104 was never linked to this line’s intake barcode.',
    ),
  ).toBeVisible()
})

test('stock that may be an earlier round’s names the item, before its way on', () => {
  const stock = fill({
    kind: 'create_stock',
    inputs: {},
    conflict: 'earlier_stock_found',
    existing_record: { pk: '60', value: null },
  })
  render(<EffectOutcome effect={stock} busy={false} recover={() => {}} way=" The way on." />)
  const status = screen.getByText(/^Not added: InvenTree has a stock item that may be/)
  expect(status).toHaveTextContent('It is stock item #60. The way on.')
})

test('a stopped step says it is over only once its round is, and not where a later one has it', () => {
  const steps = [
    fill({ rejected: true }),
    fill({ conflict: 'parameter_filled' }),
    fill({ conflict: 'create_not_made' }),
    fill({ not_sent_because: 'not_made' }),
    fill({ target_deleted: true }),
  ]

  const words = (step: SupportedEffectResultDto, roundOver: boolean) => {
    const { container, unmount } = render(
      <EffectOutcome effect={step} busy={false} recover={() => {}} roundOver={roundOver} />,
    )
    const text = container.querySelector('p')!.textContent
    unmount()
    return text
  }

  for (const step of steps) {
    expect(words(step, true)).toMatch(/it isn’t sent again|never will be/i)
    expect(words(step, false)).toMatch(/this round doesn’t send it again|Not sent by this round/i)
    for (const later of [
      { may_prepare_again: true as const },
      { prepared_again: { round_number: '3', run_id: null } },
    ]) {
      expect(words({ ...step, ...later }, true)).not.toMatch(/again|never will be/)
    }
  }
})

test('a manufacturer part ruled out blames its manufacturer', () => {
  for (const [because, text] of [
    ['not_made', 'its manufacturer was never added.'],
    ['kept_as_found', 'its manufacturer was kept as it is, not as this round planned it.'],
  ] as const) {
    const effect = fill({
      kind: 'add_manufacturer_part',
      inputs: {},
      not_sent_because: because,
    })
    const { unmount } = render(<EffectOutcome effect={effect} busy={false} recover={() => {}} />)
    expect(screen.getByText(`Not sent, and never will be: ${text}`)).toBeVisible()
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
    unmount()
  }
})

test('a reply that named two records leaves them to the operator in InvenTree', () => {
  render(
    <EffectOutcome
      effect={line({ kind: 'create_stock', remote_pks: ['7101', '7102'], recovery_action: null })}
      busy={false}
      recover={() => {}}
    />,
  )
  expect(
    screen.getByText(
      'InvenTree’s answer named more than one record, so nothing here can settle it. Look at them in InvenTree. This round never sends it again.',
    ),
  ).toBeVisible()
})

test('a record that differs is named with its fields, and can be kept as it is', () => {
  const answer = vi.fn()
  render(
    <EffectOutcome
      effect={line({
        kind: 'create_stock',
        label: 'Packet A',
        recovery_action: 'verify_effect',
        effect_answers: {
          lost: null,
          check: {
            remote_pk: '7101',
            found: 'differs',
            fields: ['purchase_price'],
            keepable: true,
          },
        },
      })}
      busy={false}
      recover={() => {}}
      answer={answer}
    />,
  )
  expect(
    screen.getByText('The record #7101 differs from what was sent in its purchase price.'),
  ).toBeVisible()
  expect(screen.queryByText(/^Latest inspection/)).not.toBeInTheDocument()
  // Its record is known, so there is nothing to look for.
  expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Keep #7101 as it is' }))
  expect(answer).toHaveBeenCalledExactlyOnceWith({ kind: 'keep_as_found', remote_pk: '7101' })
})

const line = (extra: Partial<SupportedEffectResultDto>): SupportedEffectResultDto => ({
  operation_key: id(4),
  part_subject_id: id(5),
  kind: 'link_stock_barcode',
  label: 'Link the stock item to its intake barcode',
  dependencies: [id(5)],
  inputs: { barcode: 'bi1:source:lot' },
  certainty: 'unknown',
  remote_pks: ['7101'],
  verification: 'missing_or_changed',
  recovery_action: 'resend_link',
  ...extra,
})

test('a link whose read-back found no owner offers its one resend', () => {
  render(<EffectOutcome effect={line({})} busy={false} recover={() => {}} />)
  expect(
    screen.getByRole('button', {
      name: 'Link the intake barcode again: Link the stock item to its intake barcode',
    }),
  ).toBeVisible()
})

const conflicted = (keyOwner: string) =>
  line({
    certainty: 'none',
    remote_pks: [],
    verification: null,
    recovery_action: null,
    conflict: 'attribution_conflict',
    key_owner: keyOwner,
    stock_item: '7101',
  })

test('a key owned by another item names it and offers nothing', () => {
  render(<EffectOutcome effect={conflicted('7105')} busy={false} recover={() => {}} />)
  expect(
    screen.getByText(
      'Not written: another stock item carries this line’s intake barcode (stock item #7105). Nothing was changed. It isn’t sent again.',
    ),
  ).toBeVisible()
  expect(screen.queryByRole('button')).not.toBeInTheDocument()
})

test('the line’s own item carrying another barcode is told apart from a taken key', () => {
  render(<EffectOutcome effect={conflicted('7101')} busy={false} recover={() => {}} />)
  expect(
    screen.getByText(
      'Not written: the stock item this line created (#7101) already carries another barcode. Nothing was changed. It isn’t sent again.',
    ),
  ).toBeVisible()
})

test('a link with no other progress offers to keep the stock without its barcode', () => {
  render(
    <EffectOutcome
      effect={line({ recovery_action: 'settle_without_link', stock_item: '7101' })}
      busy={false}
      recover={() => {}}
    />,
  )
  expect(
    screen.getByRole('button', {
      name: 'Keep the stock without its intake barcode: Link the stock item to its intake barcode',
    }),
  ).toBeVisible()
})

test('a link settled without its barcode says what to check on the item', () => {
  render(
    <EffectOutcome
      effect={line({
        certainty: 'none',
        recovery_action: null,
        conflict: 'link_not_attributed',
        stock_item: '7101',
      })}
      busy={false}
      recover={() => {}}
    />,
  )
  expect(
    screen.getByText(
      'Not linked: stock item #7101 was kept without this line’s intake barcode. A lost link may still put the barcode on it later, replacing any label added since, so check its barcode in InvenTree.',
    ),
  ).toBeVisible()
  expect(screen.queryByRole('button')).not.toBeInTheDocument()
})

test('the run’s own key on an item it never linked has its own sentence', () => {
  render(
    <EffectOutcome
      effect={line({
        certainty: 'none',
        remote_pks: [],
        verification: null,
        recovery_action: null,
        conflict: 'attribution_key_unlinked',
        key_owner: '7101',
        stock_item: '7101',
      })}
      busy={false}
      recover={() => {}}
    />,
  )
  expect(
    screen.getByText(
      'Not written: this line’s intake barcode was already on the stock item it created, though this run never linked it (stock item #7101). Nothing was changed. It isn’t sent again.',
    ),
  ).toBeVisible()
})

test('a link whose item was deleted before it was sent says so', () => {
  render(
    <EffectOutcome
      effect={line({
        certainty: 'none',
        remote_pks: [],
        verification: null,
        recovery_action: null,
        conflict: 'link_item_missing',
        stock_item: '7101',
      })}
      busy={false}
      recover={() => {}}
    />,
  )
  expect(
    screen.getByText(
      'Not linked: stock item #7101 was deleted in InvenTree before this line’s intake barcode could be linked. It isn’t sent again.',
    ),
  ).toBeVisible()
})

test('a Part image or value whose Part was deleted says the Part is gone', () => {
  render(
    <EffectOutcome
      effect={line({
        kind: 'parameter_fill',
        label: 'Fill Tolerance on Part 144',
        inputs: { part: '144' },
        certainty: 'none',
        remote_pks: ['5501'],
        verification: 'missing_or_changed',
        recovery_action: null,
        conflict: 'part_missing',
        stock_item: undefined,
      })}
      busy={false}
      recover={() => {}}
    />,
  )
  expect(
    screen.getByText(
      'No longer in InvenTree: Part 144 was deleted, with any change this run made to it. This round doesn’t send it again.',
    ),
  ).toBeVisible()
  expect(screen.queryByRole('button')).not.toBeInTheDocument()
})

test('an upload deleted with its record says neither is in InvenTree', () => {
  render(
    <EffectOutcome
      effect={line({
        kind: 'stock_attachment',
        label: 'Attach selected photo to the stock item',
        inputs: { artifact: id(6), version: id(7) },
        certainty: 'none',
        remote_pks: ['13001'],
        verification: 'missing_or_changed',
        recovery_action: null,
        conflict: 'attachment_parent_missing',
        stock_item: '7101',
      })}
      busy={false}
      recover={() => {}}
    />,
  )
  expect(
    screen.getByText(
      'No longer in InvenTree: stock item #7101 was deleted, and this upload is gone too. It isn’t sent again.',
    ),
  ).toBeVisible()
  expect(screen.queryByRole('button')).not.toBeInTheDocument()
})

test('a create or upload deleted on its own names the record that went, with no action', () => {
  render(
    <EffectOutcome
      effect={line({
        kind: 'supplier',
        label: 'Add supplier part',
        inputs: {},
        certainty: 'none',
        remote_pks: ['9103'],
        verification: 'missing_or_changed',
        recovery_action: null,
        conflict: 'own_record_missing',
        stock_item: undefined,
      })}
      busy={false}
      recover={() => {}}
    />,
  )
  expect(
    screen.getByText(
      'No longer in InvenTree: record #9103, which held this, was deleted. It isn’t sent again.',
    ),
  ).toBeVisible()
  expect(screen.queryByRole('button')).not.toBeInTheDocument()
})

test('a company part added to an existing Part and deleted since can go in a later round', () => {
  render(
    <EffectOutcome
      effect={line({
        kind: 'add_supplier_part',
        certainty: 'none',
        remote_pks: ['9103'],
        verification: 'missing_or_changed',
        recovery_action: null,
        conflict: 'own_record_missing',
        stock_item: undefined,
      })}
      busy={false}
      recover={() => {}}
    />,
  )
  expect(
    screen.getByText(/record #9103, which held this, was deleted\. This round doesn’t send it/),
  ).toBeVisible()
  expect(screen.queryByText(/It isn’t sent again/)).toBeNull()
})

test('an unsent effect names the record it needed, or both when either could have gone', () => {
  for (const [kind, needed] of [
    ['parameter_fill', 'the Part, or the parameter template it names,'],
    ['supplier', 'the Part, the manufacturer part it names, or a company either names,'],
    ['manufacturer', 'the Part, or the company it names,'],
    ['parameter', 'the Part, or the parameter template it names,'],
    ['create_part', 'its category, or another record it needs,'],
    ['create_category', 'a category above it'],
    [
      'create_category_link',
      'the category or parameter template it joins, or a category above it,',
    ],
    ['create_stock', 'its Part, or a location it needs,'],
    ['create_location', 'the location it was to go in'],
    ['stock_attachment', 'its stock item'],
    ['stock_tags', 'its stock item'],
    ['stock_note', 'its stock item'],
    ['manufacturer_datasheet', 'the manufacturer part'],
  ] as const) {
    const view = render(
      <EffectOutcome
        effect={fill({ kind, inputs: {}, target_deleted: true })}
        followsCatalogue
        busy={false}
        recover={() => {}}
      />,
    )
    expect(
      screen.getByText(`Not sent, and never will be: ${needed} was deleted in InvenTree.`),
    ).toBeVisible()
    view.unmount()
  }
})

test('a round before `/5` doesn’t blame a catalogue record', () => {
  for (const [kind, needed] of [
    ['supplier', 'the Part, or the manufacturer part it names,'],
    ['manufacturer', 'Part 144'],
    ['parameter', 'Part 144'],
  ] as const) {
    const view = render(
      <EffectOutcome
        effect={fill({ kind, target_deleted: true })}
        busy={false}
        recover={() => {}}
      />,
    )
    expect(
      screen.getByText(`Not sent, and never will be: ${needed} was deleted in InvenTree.`),
    ).toBeVisible()
    view.unmount()
  }
})

test('a confirmed effect whose Part was found deleted says what it wrote may be left on nothing', () => {
  render(
    <EffectOutcome
      effect={fill({ certainty: 'confirmed', remote_pks: ['5501'], parent_deleted: true })}
      busy={false}
      recover={() => {}}
    />,
  )
  expect(
    screen.getByText(
      'InvenTree confirmed this when it was sent, but Part 144 has since been found deleted. What was written may have gone too, or be left on nothing in InvenTree.',
    ),
  ).toBeVisible()
  expect(screen.getByText('Attributed IDs: 5501')).toBeVisible()
  expect(screen.queryByText('Historical effect confirmed')).not.toBeInTheDocument()
})

test('a record moved to a Part found deleted since names that Part, not the one it was made on', () => {
  render(
    <EffectOutcome
      effect={fill({
        kind: 'manufacturer',
        certainty: 'confirmed',
        remote_pks: ['5501'],
        parent_deleted: true,
        moved_to_part: '201',
      })}
      busy={false}
      recover={() => {}}
    />,
  )
  expect(
    screen.getByText(
      /^InvenTree confirmed this when it was sent, but what it made was moved to Part 201, which has since been found deleted\./,
    ),
  ).toBeVisible()
  expect(screen.queryByText(/Part 144/)).not.toBeInTheDocument()
})

test('an unsent effect whose record was deleted says it never will be sent, with no action', () => {
  const view = render(
    <EffectOutcome effect={fill({ target_deleted: true })} busy={false} recover={() => {}} />,
  )
  expect(
    screen.getByText('Not sent, and never will be: Part 144 was deleted in InvenTree.'),
  ).toBeVisible()
  expect(screen.queryByRole('button')).not.toBeInTheDocument()
  view.unmount()
  render(
    <EffectOutcome
      effect={fill({
        kind: 'stock_attachment',
        inputs: {},
        stock_item: '7101',
        target_deleted: true,
      })}
      busy={false}
      recover={() => {}}
    />,
  )
  expect(
    screen.getByText('Not sent, and never will be: stock item #7101 was deleted in InvenTree.'),
  ).toBeVisible()
})

test('an upload InvenTree didn’t confirm may have been kept, whether its reply was lost or a 400', () => {
  render(
    <EffectOutcome
      effect={line({
        kind: 'stock_attachment',
        label: 'Attach selected photo to the stock item',
        inputs: { artifact: id(6), version: id(7) },
        remote_pks: [],
        verification: null,
        recovery_action: null,
        effect_answers: lostAnswers(),
        stock_item: '7101',
      })}
      lost={{ noun: 'attachment', look: 'a file on stock item #7101', listPath: null }}
      busy={false}
      recover={() => {}}
      answer={() => {}}
    />,
  )
  expect(
    screen.getByText(
      'It isn’t known whether InvenTree kept this. Look there for a file on stock item #7101. This round never sends it again.',
    ),
  ).toBeVisible()
  expect(screen.queryByText(/nothing was created/)).not.toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Nothing was made' })).toBeEnabled()
})

test('a lost tags update offers another read, then the tags again', () => {
  const tags = {
    kind: 'stock_tags' as const,
    label: 'Set tags on Packet A',
    certainty: 'unknown' as const,
    remote_pks: ['7101'],
    stock_item: '7101',
  }
  const recover = vi.fn()
  const { rerender } = render(
    <EffectOutcome
      effect={line({ ...tags, verification: null, recovery_action: 'verify_effect' })}
      busy={false}
      recover={recover}
    />,
  )
  expect(screen.getByText(/It isn’t known whether the tags were set/)).toBeVisible()
  rerender(
    <EffectOutcome
      effect={line({ ...tags, verification: 'missing_or_changed', recovery_action: 'resend_tags' })}
      busy={false}
      recover={recover}
    />,
  )
  fireEvent.click(screen.getByRole('button', { name: 'Set the tags again: Set tags on Packet A' }))
  expect(recover).toHaveBeenCalledOnce()
})

test('tags left alone say nothing was changed only when no update was sent', () => {
  const show = (remote_pks: string[], conflict: 'tags_conflict' | 'own_record_missing') => {
    const view = render(
      <EffectOutcome
        effect={line({
          kind: 'stock_tags',
          certainty: 'none',
          remote_pks,
          verification: null,
          recovery_action: null,
          conflict,
          stock_item: '7101',
        })}
        busy={false}
        recover={() => {}}
      />,
    )
    const text = view.container.textContent
    view.unmount()
    return text
  }

  expect(show([], 'tags_conflict')).toContain(
    'Not written: the stock item already had tags. Nothing was changed. It isn’t sent again.',
  )
  const sent = show(['7101'], 'tags_conflict')
  expect(sent).toContain('stock item #7101 has tags other than the ones planned')
  expect(sent).not.toContain('Nothing was changed')
  expect(show(['7101'], 'own_record_missing')).toContain(
    'stock item #7101 was deleted, with any tags this run set on it. They aren’t sent again.',
  )
})

test('what was to go on a Part that is never made blames the record its Part needs', () => {
  const view = render(
    <EffectOutcome
      effect={fill({ kind: 'parameter', inputs: {}, target_deleted: true })}
      partNeverMade
      busy={false}
      recover={() => {}}
    />,
  )
  expect(screen.getByText(/a record its Part needs was deleted in InvenTree/)).toBeVisible()
  view.unmount()
  render(
    <EffectOutcome
      effect={fill({ kind: 'create_stock', inputs: {}, target_deleted: true })}
      partNeverMade
      busy={false}
      recover={() => {}}
    />,
  )
  expect(
    screen.getByText(/its Part, a location it needs, or a record its Part needs, was deleted/),
  ).toBeVisible()
})

test('a long list of records held back ends with a count', () => {
  render(
    <EffectOutcome
      effect={fill({ kind: 'create_category', inputs: { name: 'Memory' }, certainty: 'unknown' })}
      heldBack={Array.from({ length: 11 }, (_, index) => `category “C${index + 1}”`)}
      busy={false}
      recover={() => {}}
    />,
  )
  expect(screen.getByText(/^Not sent, because they need it: /)).toHaveTextContent(
    /category “C8” and 3 more\.$/,
  )
})

test('an effect that waits for changed records names each', () => {
  render(
    <EffectOutcome
      effect={fill({ kind: 'create_part', inputs: { name: '27C256' } })}
      waitingFor={['the new category “EPROM”', 'the new manufacturer “SEEQ”']}
      busy={false}
      recover={() => {}}
    />,
  )
  expect(screen.getByText(/^Not sent: it waits for/)).toHaveTextContent(
    'the new category “EPROM”, the new manufacturer “SEEQ”. The latest inspection found each changed',
  )
})

test('a manufacturer part’s datasheet says what was there, or what was deleted', () => {
  const file = (extra: Partial<SupportedEffectResultDto>) =>
    fill({
      kind: 'manufacturer_datasheet',
      label: 'Attach “Datasheet” to the manufacturer part',
      inputs: { manufacturer_part: '88', comment: 'Datasheet' },
      ...extra,
    })

  const text = (effect: SupportedEffectResultDto) => {
    const view = render(<EffectOutcome effect={effect} busy={false} recover={() => {}} />)
    const status = view.container.querySelector('p')!.textContent
    view.unmount()
    return status
  }

  expect(text(file({ conflict: 'datasheet_present' }))).toBe(
    'Not written: manufacturer part #88 had a datasheet in InvenTree before this run could add one. Nothing was changed. It isn’t sent again.',
  )
  // The run's own pages went first, so whoever added one may have done it after them.
  const book = { manufacturer_part: '88', comment: 'Datasheet (full document)' }
  expect(text(file({ inputs: book, conflict: 'datasheet_present' }))).toBe(
    'Not written: manufacturer part #88 had a datasheet in InvenTree that this run didn’t add. Nothing was changed. It isn’t sent again.',
  )
  expect(text(fill({ kind: 'datasheet_fill', conflict: 'datasheet_present' }))).toMatch(
    /^Not written: the Part had a datasheet/,
  )
  expect(text(file({ certainty: 'confirmed', remote_pks: ['900'], parent_deleted: true }))).toMatch(
    /^InvenTree confirmed this when it was sent, but manufacturer part #88 has since been found deleted\./,
  )
  const gone = file({ target_deleted: true, dependencies: [id(9)] })
  expect(text(gone)).toBe(
    'Not sent, and never will be: manufacturer part #88, or another record it needs, was deleted in InvenTree.',
  )
  expect(text(file({ target_deleted: true }))).toMatch(/: manufacturer part #88 was deleted in/)
  expect(text(file({ not_sent_because: 'not_made' }))).toBe(
    'Not sent, and never will be: a record it needs was never made.',
  )
})

const changeRow = (n: number, results: Results, props: object = {}) =>
  render(
    <EffectOutcome
      effect={partRun(results).supported_effects![n]}
      part={{ name: 'RES-0144', href: 'https://inventree.example.test/web/part/144/' }}
      busy={false}
      recover={() => {}}
      followsCatalogue
      {...props}
    />,
  )

test('a change to an existing Part says what it did, and on which Part', () => {
  const view = changeRow(0, MADE)
  expect(screen.getByText('Changed from “5%” to “1%”')).toBeVisible()
  expect(screen.getByRole('link', { name: 'RES-0144' })).toHaveAttribute(
    'href',
    'https://inventree.example.test/web/part/144/',
  )
  view.unmount()
  changeRow(2, MADE, { part: { name: 'RES-0144' } })
  expect(screen.getByText('Added to the Part as manufacturer part #8101')).toBeVisible()
  expect(screen.queryByRole('link')).not.toBeInTheDocument()
  expect(screen.getByText('On RES-0144')).toBeVisible()
})

test('a refused change names what InvenTree held, and that nothing was changed', () => {
  changeRow(0, {
    tolerance: {
      conflict: 'existing_value_changed',
      existing_record: { pk: '3001', value: '2%' },
    },
  })
  expect(
    screen.getByText(
      'Not written: the parameter held “2%” in InvenTree (parameter #3001), not the “5%” it was to replace. Nothing was changed. It isn’t sent again.',
    ),
  ).toBeVisible()
})

test('a supplier part ruled out by its manufacturer part blames that, not the Part', () => {
  changeRow(
    3,
    { manufacturerPart: { conflict: 'part_not_purchaseable' } },
    {
      neededPart: { name: 'RC0603 · Yageo', kept: false },
      waitingFor: ['the new manufacturer “SEEQ”'],
    },
  )
  expect(
    screen.getByText(
      'Not sent, and never will be: the manufacturer part “RC0603 · Yageo” it is of was never added.',
    ),
  ).toBeVisible()
})

test.each([
  [0, 'tolerance', 'the Part, or the parameter template it names,'],
  [2, 'manufacturerPart', 'the Part, or the company it names,'],
  [3, 'supplierPart', 'the Part, its manufacturer part, or a company either names,'],
] as const)(
  'a change never sent names each record whose deletion could stop it',
  (n, key, what) => {
    changeRow(n, { [key]: { target_deleted: true } })
    expect(
      screen.getByText(`Not sent, and never will be: ${what} was deleted in InvenTree.`),
    ).toBeVisible()
  },
)

test('a supplier part of no manufacturer part doesn’t blame one', () => {
  const effect = partRun({ supplierPart: { target_deleted: true } }).supported_effects![3]
  const { manufacturer_part_operation_key: _, ...inputs } = effect.inputs
  render(
    <EffectOutcome
      effect={{ ...effect, inputs, dependencies: [] }}
      busy={false}
      recover={() => {}}
      followsCatalogue
    />,
  )
  expect(screen.getByText(/the Part, or the company it names, was deleted/)).toBeVisible()
})

const orderStep = (extra: Partial<SupportedEffectResultDto>): SupportedEffectResultDto => ({
  ...fill({}),
  kind: 'issue_order',
  label: 'Issue the order',
  inputs: { order: '12' },
  ...extra,
})

test('an issue whose result isn’t known offers a check, one more send, then its end', () => {
  const recover = vi.fn()
  const lost = { certainty: 'unknown' as const, remote_pks: ['12'] }

  const show = (extra: Partial<SupportedEffectResultDto>) => (
    <EffectOutcome effect={orderStep({ ...lost, ...extra })} busy={false} recover={recover} />
  )

  const { rerender } = render(show({ recovery_action: 'verify_effect' }))
  expect(screen.getByText(/A check reads the order’s status\.$/)).toBeVisible()

  rerender(show({ recovery_action: 'resend_order_action' }))
  expect(screen.getByText(/hasn’t changed the order\. This can be sent once more\.$/)).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: 'Send it once more: Issue the order' }))

  rerender(show({ recovery_action: 'leave_order_as_is' }))
  expect(screen.getByText(/didn’t change the order either time/)).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: 'Leave the order as it is: Issue the order' }))
  expect(recover).toHaveBeenCalledTimes(2)
})

test('a stopped step of an order says what stopped it, and never that nothing changed', () => {
  const show = (extra: Partial<SupportedEffectResultDto>) => {
    const { container, unmount } = render(
      <EffectOutcome effect={orderStep(extra)} busy={false} recover={() => {}} />,
    )
    const text = container.querySelector('p')!.textContent
    unmount()
    return text
  }

  expect(
    show({
      conflict: 'order_status_changed',
      existing_record: { pk: '12', value: 'Cancelled' },
    }),
  ).toBe('Stopped: the order is “Cancelled” in InvenTree. It isn’t sent again.')
  expect(show({ conflict: 'order_left_as_is' })).toMatch(/^Stopped: InvenTree didn’t change/)
  expect(show({ kind: 'create_order_line', conflict: 'own_record_missing' })).toBe(
    'No longer in InvenTree: the purchase order was deleted, with anything this round added to it. It isn’t sent again.',
  )
  expect(show({ rejected: true, remote_pks: ['12'] })).toBe(
    'InvenTree refused this change, so the order wasn’t issued. It isn’t sent again.',
  )
  expect(show({ kind: 'create_order_line', rejected: true })).toBe(
    'InvenTree refused this order line without naming a field, so nothing was created. It isn’t sent again.',
  )
  // A line's own `part` is a supplier part.
  expect(
    show({ kind: 'create_order_line', inputs: { part: '5001' }, target_deleted: true }),
  ).toMatch(/: the purchase order, or the supplier part it names, was deleted/)
})
