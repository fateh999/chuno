import { createContext, useContext } from 'react'
import { setFavicon } from './favicon'
import { applyTheme, DEFAULT_PRIMARY } from './theme'
import { DEFAULT_WATERMARK, type WatermarkSettings } from './watermark'

/** The studio's branding (Settings → Branding). Client links always use it. */
export interface Branding {
  studioName: string
  primaryColor: string
  /** A signed link to the logo, or '' for the default mark. Only ever shown as an <img>. */
  logoUrl: string
  /** For "Message studio" buttons: + and digits, or '' for none. */
  whatsapp: string
  showMadeWith: boolean
  /** The photographer's dashboard uses the colour and logo too. */
  dashboardTheme: boolean
}

/** What GET /api/config returns. */
export interface AppConfig {
  version: string
  branding: Branding
  /** The studio watermark, drawn over client photos of galleries that have it on. */
  watermark: WatermarkSettings
  features: {
    storageSettingsEditable: boolean
    updateCheck: boolean
    backups: boolean
    setupCode: boolean
    /** S3_* sets the storage, so restoring at setup needs no bucket details. */
    installStorage: boolean
    /** Notifications can be emailed: the install has an email key. */
    email: boolean
  }
  siteNotice: string
}

export type Feature = keyof AppConfig['features']

/** Used until /api/config answers, and if it can't be reached. */
export const FALLBACK_CONFIG: AppConfig = {
  version: '',
  branding: {
    studioName: 'Chuno Photos',
    primaryColor: DEFAULT_PRIMARY,
    logoUrl: '',
    whatsapp: '',
    showMadeWith: true,
    dashboardTheme: true,
  },
  watermark: DEFAULT_WATERMARK,
  features: { storageSettingsEditable: true, updateCheck: true, backups: true, setupCode: true, installStorage: false, email: false },
  siteNotice: '',
}

/** GET /api/config; without an answer, the fallback. */
export async function loadConfig(fetchFn: typeof fetch = fetch, fallback = FALLBACK_CONFIG): Promise<AppConfig> {
  try {
    const res = await fetchFn('/api/config', { headers: { Accept: 'application/json' } })
    if (!res.ok) throw new Error(`GET /api/config: ${res.status}`)
    return (await res.json()) as AppConfig
  } catch (err) {
    console.error(err)
    return fallback
  }
}

/** Themes the dashboard: the studio's colour, or Chuno's when "Use theme in my dashboard" is off. */
export function applyDashboardTheme(config: AppConfig) {
  const { primaryColor, dashboardTheme } = config.branding
  applyTheme(dashboardTheme ? primaryColor : DEFAULT_PRIMARY)
  // The tab shows the same mark as the rail (StudioMark).
  setFavicon(dashboardTheme ? config.branding.logoUrl : '', dashboardTheme ? primaryColor : DEFAULT_PRIMARY)
  document.title = config.branding.studioName
}

export const ConfigContext = createContext<AppConfig>(FALLBACK_CONFIG)

export const useConfig = () => useContext(ConfigContext)

/** Loads /api/config and the session again, after something they hold is saved. */
export const ReloadConfigContext = createContext<() => Promise<void>>(async () => {})

export const useReloadConfig = () => useContext(ReloadConfigContext)

/** Whether a feature is switched on for this install. */
export const useFeature = (name: Feature) => useConfig().features[name]
