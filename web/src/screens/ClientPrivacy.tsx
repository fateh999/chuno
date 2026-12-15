import { studioChat, useClientTheme } from '../client'
import { useConfig } from '../config'
import { Icon } from '../components/Icon'
import { ClientHeader } from './ClientLink'

/** /s/<token>/privacy: what the client link keeps about the family, in plain words. */
export function ClientPrivacy({ token }: { token: string }) {
  const { branding } = useConfig()
  const studio = branding.studioName
  const chat = studioChat(branding.whatsapp)
  useClientTheme('Privacy')
  return (
    <main className="client-page client-privacy-page">
      <ClientHeader />
      <a className="client-back" href={`/s/${token}`}>
        <Icon name="back" size={20} />
        Back to the photos
      </a>
      <h1>Privacy</h1>
      <section>
        <h2>Your photos</h2>
        <p>
          {studio} shared these photos with you privately. Only people with this link can see them, and they are never used for face
          recognition or to train AI.
        </p>
      </section>
      <section>
        <h2>What we save</h2>
        <p>
          Only your picks, which everyone using this link shares with {studio}, and a random ID for this phone, so {studio} can see
          how many phones opened the link. No name, email, phone number or account.
        </p>
      </section>
      <section>
        <h2>What we don't do</h2>
        <p>No ads, no tracking and no analytics.</p>
      </section>
      <section>
        <h2>How long</h2>
        <p>
          The photos here are deleted 7 days after you submit your picks, or 14 days after the link expires, whichever comes first.{' '}
          {studio} keeps your list of picks to make your album.
        </p>
      </section>
      {branding.showMadeWith && (
        <section>
          <h2>Who hosts this</h2>
          <p>This gallery runs on Chuno Photos, open-source software that {studio} runs for their clients.</p>
        </section>
      )}
      {chat && (
        <a className="client-ask" href={chat} target="_blank" rel="noreferrer">
          Questions? Message {studio}
        </a>
      )}
    </main>
  )
}
