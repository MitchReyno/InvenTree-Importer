import { useEffect, useState } from 'react'
import { localDayBounds } from './session-list'

/** The browser's local day, moving on at local midnight, or on return to a tab that slept past it. */
export function useLocalDay() {
  const [day, setDay] = useState(() => localDayBounds(new Date()))
  useEffect(() => {
    const roll = () => {
      const now = localDayBounds(new Date())
      setDay((held) => (held.day_start === now.day_start ? held : now))
    }

    const timer = setTimeout(roll, Math.max(0, Date.parse(day.day_end!) - Date.now()))
    document.addEventListener('visibilitychange', roll)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', roll)
    }
  }, [day])

  return day
}
