import { useRef, useState } from 'react'

/**
 * Why each action's last press was refused, while that is said. A refusal ends on the action's
 * next press, when `end` says what it was about changed, or when the page showing it closes.
 *
 * Nothing read from the server ends one: a list's times and states, and a sign-in status, also
 * move when the server only looks again, or shows what it held before the press.
 */
export function useRefusals<Action extends string>() {
  const [texts, setTexts] = useState<Partial<Record<Action, string>>>({})
  // The press each action's answer must come from; a press `end` ended has no answer to give.
  const presses = useRef(new Map<Action, symbol>())

  /** Drops what is said of these actions, and any answer still out to their last press. */
  function end(...actions: Action[]) {
    for (const action of actions) {
      presses.current.delete(action)
    }
    setTexts((held) => ({
      ...held,
      ...Object.fromEntries(actions.map((action) => [action, undefined])),
    }))
  }

  /** Starts a press, and returns what says why it was refused. */
  function press(action: Action) {
    end(action)
    const own = Symbol(action)
    presses.current.set(action, own)

    return (text: string) => {
      if (presses.current.get(action) === own) {
        setTexts((held) => ({ ...held, [action]: text }))
      }
    }
  }

  return { said: (action: Action) => texts[action] ?? null, press, end }
}
