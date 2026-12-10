import { useState, type FormEvent } from 'react'
import { nav, postJSON, type ApiError } from '../session'

/**
 * Form state for Setup and Login: posts the values as JSON, then reloads into
 * the app so the new session and studio name are picked up.
 */
export function useAuthForm<T extends Record<string, string>>(path: string, initial: T) {
  const [values, setValues] = useState(initial)
  const [error, setError] = useState<ApiError | null>(null)
  const [busy, setBusy] = useState(false)

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError(null)
    const err = await postJSON(path, values)
    if (!err) {
      nav.go('/')
      return
    }
    setError(err)
    setBusy(false)
  }

  /** Props for a Field bound to one value, with its server error. */
  const field = (name: keyof T & string) => ({
    name,
    value: values[name],
    onChange: (e: { target: { value: string } }) => setValues((v) => ({ ...v, [name]: e.target.value })),
    error: error?.field === name ? error.error : undefined,
  })

  /** An error that isn't about one field, like a wrong password. */
  const formError = error && !error.field ? error.error : null

  return { submit, field, formError, busy }
}
