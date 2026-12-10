import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '@fontsource-variable/roboto-flex'
import './styles/tokens.css'
import './styles/components.css'
import { App } from './App'
import { loadConfig } from './config'
import { applyTheme } from './theme'

const config = await loadConfig()
applyTheme(config.branding.primaryColor)
document.title = config.branding.studioName

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App config={config} />
  </StrictMode>,
)
