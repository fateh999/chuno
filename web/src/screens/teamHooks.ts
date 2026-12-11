import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { useConfig } from '../config'
import { requestJSON, type ApiError, type ApiResult } from '../session'
import { inviteMessage, whatsAppURL, type CreatedInvite, type CreatedReset, type Invite, type InviteRole, type Member, type Team } from '../team'

const loadTeam = () => requestJSON<Team>('/api/team', undefined, 'GET')

/** GET /api/team, with a way to load it again after a change. */
export function useTeam() {
  const [team, setTeam] = useState<Team | null>(null)
  const [error, setError] = useState<string | null>(null)
  const apply = useCallback((res: ApiResult<Team>) => {
    if (res.error) setError(res.error.error)
    else setTeam(res.data)
  }, [])
  const reload = useCallback(() => loadTeam().then(apply), [apply])
  useEffect(() => {
    let live = true
    void loadTeam().then((res) => live && apply(res))
    return () => {
      live = false
    }
  }, [apply])
  return { team, error, setError, reload }
}

/** Team actions: each changes the server, then reloads the list. */
export function useTeamActions(reload: () => Promise<void>, setError: (e: string | null) => void) {
  const act = async (path: string, body?: unknown) => {
    const res = await requestJSON(path, body)
    await reload()
    setError(res.error ? res.error.error : null)
  }
  return {
    revoke: (inv: Invite) => act(`/api/invites/${inv.id}/revoke`),
    setRole: (m: Member, role: InviteRole) => act(`/api/team/${m.id}/role`, { role }),
    remove: (m: Member) => {
      const name = m.name || m.email
      if (window.confirm(`Remove ${name}? They'll be logged out on every device.`)) void act(`/api/team/${m.id}/remove`)
    },
  }
}

/**
 * Reset links from the Team page. Only the newest is kept: making one for a
 * member cancels their older link on the server.
 */
export function useResetLink(setError: (e: string | null) => void) {
  const [reset, setReset] = useState<{ memberId: string; created: CreatedReset } | null>(null)
  const send = async (m: Member) => {
    const res = await requestJSON<CreatedReset>(`/api/team/${m.id}/reset-link`)
    setError(res.error ? res.error.error : null)
    setReset(res.data ? { memberId: m.id, created: res.data } : null)
  }
  return { reset, send }
}

/** The invite form's state: name, email, role, and the link once made. */
export function useInviteForm(onCreated: () => void) {
  const [values, setValues] = useState({ name: '', email: '', role: 'editor' as InviteRole })
  const [error, setError] = useState<ApiError | null>(null)
  const [busy, setBusy] = useState(false)
  const [created, setCreated] = useState<CreatedInvite | null>(null)

  const submit = async (e?: FormEvent) => {
    e?.preventDefault()
    setBusy(true)
    setError(null)
    const res = await requestJSON<CreatedInvite>('/api/invites', values)
    setBusy(false)
    if (res.error) {
      setError(res.error)
      return
    }
    setCreated(res.data)
    onCreated()
  }

  const field = (name: 'name' | 'email') => ({
    name,
    value: values[name],
    onChange: (e: { target: { value: string } }) => setValues((v) => ({ ...v, [name]: e.target.value })),
    error: error?.field === name ? error.error : undefined,
  })

  return {
    values,
    setRole: (role: InviteRole) => setValues((v) => ({ ...v, role })),
    field,
    submit,
    busy,
    /** An error that isn't shown under the name or email field. */
    formError: error && error.field !== 'name' && error.field !== 'email' ? error.error : null,
    created,
    reset: () => setCreated(null),
  }
}

/** Copies text, and says so for a moment. */
export function useCopy() {
  const [copied, setCopied] = useState(false)
  const copy = async (text: string, fallback = 'Copy this link:') => {
    try {
      await navigator.clipboard.writeText(text)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch {
      window.prompt(fallback, text)
    }
  }
  return { copied, copy }
}

/** The "Send on WhatsApp" link for an invite, with the design's message. */
export function useWhatsApp(created: CreatedInvite) {
  const { branding } = useConfig()
  return whatsAppURL(inviteMessage(created.invite.name, branding.studioName, created.invite.role as InviteRole, created.link))
}
