import { createContext, useContext } from 'react'
import { DEFAULT_PRIMARY } from './theme'

/** What GET /api/config returns. */
export interface AppConfig {
  version: string
  branding: { studioName: string; primaryColor: string; logoUrl: string }
  features: {
    storageSettingsEditable: boolean
    updateCheck: boolean
    backups: boolean
    setupCode: boolean
  }
  siteNotice: string
}

export type Feature = keyof AppConfig['features']

/** Used until /api/config answers, and if it can't be reached. */
export const FALLBACK_CONFIG: AppConfig = {
  version: '',
  branding: { studioName: 'Chuno', primaryColor: DEFAULT_PRIMARY, logoUrl: '' },
  features: { storageSettingsEditable: true, updateCheck: true, backups: true, setupCode: true },
  siteNotice: '',
}

export async function loadConfig(fetchFn: typeof fetch = fetch): Promise<AppConfig> {
  try {
    const res = await fetchFn('/api/config', { headers: { Accept: 'application/json' } })
    if (!res.ok) throw new Error(`GET /api/config: ${res.status}`)
    return (await res.json()) as AppConfig
  } catch (err) {
    console.error(err)
    return FALLBACK_CONFIG
  }
}

export const ConfigContext = createContext<AppConfig>(FALLBACK_CONFIG)

export const useConfig = () => useContext(ConfigContext)

/** Whether a feature is switched on for this install. */
export const useFeature = (name: Feature) => useConfig().features[name]
