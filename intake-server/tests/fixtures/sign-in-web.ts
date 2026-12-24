import '#/time/install.ts'
import { startWeb } from '#/main.ts'

// The web process with sign-in mode allowed, which `src/main.ts` still refuses.
startWeb(undefined, { allowSignIn: true })
