// Installs the real clock. An entry point imports this first, before anything that may read time.
import { installClock, systemClock } from './clock.ts'

installClock(systemClock)
