import { useEffect, useState } from 'react'
import { localDayBounds } from './session-list'

/** The browser's local day, moving on at local midnight, or on return to a tab that slept past it. */
export function useLocalDay() {
  const [day, setDay] = useState(() => localDayBounds(new Date()))
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined

    // Armed again each time, since a clock set back can fire it before midnight.
    function roll() {
      clearTimeout(timer)
      const now = localDayBounds(new Date())
      setDay((held) => (held.day_start === now.day_start ? held : now))
      timer = setTimeout(roll, Math.max(0, Date.parse(now.day_end!) - Date.now()))
    }

    roll()
    document.addEventListener('visibilitychange', roll)

    return () => {
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', roll)
    }
  }, [])

  return day
}
