import { expect, test } from 'vitest'
import { color } from '#/theme/generated/tokens'
import { render } from '#/test/render'
import { ConnectionDot } from './ConnectionDot'

test.each(['ok', 'info', 'warn', 'bad', 'muted'] as const)(
  'the %s dot is drawn in its tone and hidden from assistive technology',
  (tone) => {
    const dot = render(<ConnectionDot tone={tone} />).container.firstElementChild!

    expect(dot).toHaveAttribute('aria-hidden', 'true')
    expect(dot).toHaveAttribute('data-tone', tone)
    // jsdom leaves out a background it can't resolve, so read the rule itself.
    const rules = document.head.textContent
    const own = [...dot.classList].map((name) => rules.split(`.${name}{`)[1]?.split('}')[0])
    expect(own.join()).toContain(`background:${color[tone]};`)
  },
)
