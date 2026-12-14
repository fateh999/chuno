// The browser demo's entry (vite --mode demo uses it instead of main.tsx).
// The stand-ins go in first; the app's modules load after them.
import { installDemo } from './install'

const server = installDemo()
const { boot } = await import('./boot')
await boot(server)
