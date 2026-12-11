import { describe, expect, it } from 'vitest'
import { aiInstructions, exportURL, guessOS } from './export'

describe('Export for album design', () => {
  it('links to the CSV', () => {
    expect(exportURL('g 1')).toBe('/api/galleries/g%201/export.csv')
  })

  it('guesses the computer from the browser', () => {
    expect(guessOS('Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131')).toBe('Windows')
    expect(guessOS('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari/605')).toBe('Mac')
  })

  it('explains the CSV and asks for copy-only commands', () => {
    const mac = aiInstructions('Riya & Kabir', 'Mac')
    for (const column of ['function', 'filename', 'status', 'picked_at']) expect(mac).toContain(`- ${column}:`)
    expect(mac).toContain('Terminal on my Mac')
    expect(mac).toContain('"Riya & Kabir - album picks"')
    expect(mac).toContain('whose status is "picked"')
    expect(mac).toContain('Never move, rename, delete or overwrite any file.')
    const win = aiInstructions('Riya & Kabir', 'Windows')
    expect(win).toContain('PowerShell on my Windows computer')
    expect(win).not.toContain('Mac')
  })
})
