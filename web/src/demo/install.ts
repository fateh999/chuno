// Runs before any of the app's modules: the demo keeps everything in this
// page's memory. The API and the bucket answer from memory (server.ts), and
// localStorage, sessionStorage and IndexedDB are in-memory stand-ins, so a
// reload starts from the seed again and nothing is left behind in the browser.
import { indexedDB } from 'fake-indexeddb'
import { createDemoServer, type DemoServer } from './server'

class MemoryStorage implements Storage {
  private items = new Map<string, string>()
  get length() {
    return this.items.size
  }
  clear() {
    this.items.clear()
  }
  getItem(key: string) {
    return this.items.get(key) ?? null
  }
  key(i: number) {
    return [...this.items.keys()][i] ?? null
  }
  removeItem(key: string) {
    this.items.delete(key)
  }
  setItem(key: string, value: string) {
    this.items.set(key, String(value))
  }
}

const replace = (name: string, value: unknown) => Object.defineProperty(window, name, { value, configurable: true, writable: true })

export function installDemo(): DemoServer {
  const base = import.meta.env.BASE_URL
  const server = createDemoServer({ baseURL: location.origin + base.replace(/\/$/, ''), assets: base })
  replace('localStorage', new MemoryStorage())
  replace('sessionStorage', new MemoryStorage())
  replace('indexedDB', indexedDB)
  replace('fetch', server.fetch)
  return server
}
