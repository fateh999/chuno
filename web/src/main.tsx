import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
// Weight + optical size axes: large headings use the tighter display cut, as in the design.
import '@fontsource-variable/roboto-flex/opsz.css'
import './styles/tokens.css'
import './styles/components.css'
import { App } from './App'
import { loadConfig } from './config'
import { loadSession } from './session'
import { applyTheme } from './theme'

const [config, session] = await Promise.all([loadConfig(), loadSession()])
applyTheme(config.branding.primaryColor)
document.title = config.branding.studioName

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App config={config} session={session} />
  </StrictMode>,
)
