import { useState } from 'react'
import { useConfig } from '../config'
import { applyTheme, DEFAULT_PRIMARY } from '../theme'
import { AppShell, SettingsTabs } from '../components/navigation'
import { Button, Card, Chip, EmptyState, Field, SegmentedGroup, Switch } from '../components/ui'

// The design's Branding swatches.
const SWATCHES = [
  ['Rose', DEFAULT_PRIMARY],
  ['Indigo', '#4355B9'],
  ['Teal', '#006A6A'],
  ['Marigold', '#845400'],
  ['Forest', '#2E6B3A'],
]

/** Every component on one page, for checking against the design. Dev only. */
export default function Components() {
  const config = useConfig()
  const [primary, setPrimary] = useState(config.branding.primaryColor)
  const [switches, setSwitches] = useState({ maybe: true, pin: false })
  const [download, setDownload] = useState<'picks' | 'all'>('picks')
  const [fn, setFn] = useState('Haldi')

  const pick = (hex: string) => {
    setPrimary(hex)
    applyTheme(hex)
  }

  return (
    <AppShell active="settings">
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        <SettingsTabs active="branding" />
        <h1 className="page-title" style={{ marginTop: 12 }}>
          Components
        </h1>
        <span style={{ fontSize: 15, color: 'var(--md-on-surface-variant)' }}>
          Every building block, themed from one colour.
        </span>
      </div>

      <Card title="Theme colour">
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'flex-end' }}>
          {SWATCHES.map(([name, hex]) => (
            <Button key={hex} variant={primary.toLowerCase() === hex.toLowerCase() ? 'filled' : 'outlined'} small onClick={() => pick(hex)}>
              {name}
            </Button>
          ))}
          <div style={{ width: 160 }}>
            <Field label="Custom" type="color" value={primary} onChange={(e) => pick(e.target.value)} />
          </div>
        </div>
      </Card>

      <Card title="Buttons">
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
          <Button>Save branding</Button>
          <Button variant="tonal">+7 days</Button>
          <Button variant="outlined">Reset</Button>
          <Button variant="text">New PIN</Button>
          <Button variant="fab" icon="plus">
            New gallery
          </Button>
          <Button variant="fab" icon="plus" aria-label="New gallery" />
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
          <Button small variant="tonal" icon="check">
            Small tonal
          </Button>
          <Button small variant="outlined">
            Close selections
          </Button>
          <Button small variant="danger">
            Delete gallery
          </Button>
          <Button small disabled>
            Disabled
          </Button>
        </div>
      </Card>

      <Card title="Chips">
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
          <Chip>In progress · 212 picked</Chip>
          <Chip tone="strong">New</Chip>
          <Chip tone="success">Submitted · 300 picks</Chip>
          <Chip tone="neutral">Not started</Chip>
          <Chip tone="tertiary">6 days left</Chip>
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
          {['Haldi', 'Mehendi', 'Wedding', 'Reception'].map((f) => (
            <Chip key={f} selected={f === fn} onClick={() => setFn(f)}>
              {f}
            </Chip>
          ))}
        </div>
      </Card>

      <Card title="Selection">
        <Field label="Album limit" type="number" defaultValue={300} />
        <Field label="PIN" defaultValue="48" error="PIN must be 4 digits" />
        <Switch
          label="Allow “Maybe”"
          description="Family can park photos to decide later"
          checked={switches.maybe}
          onChange={(maybe) => setSwitches({ ...switches, maybe })}
        />
        <Switch
          label="Ask for a PIN"
          description="Family enters a code before seeing photos"
          checked={switches.pin}
          onChange={(pin) => setSwitches({ ...switches, pin })}
        />
        <SegmentedGroup
          label="They can download"
          value={download}
          onChange={setDownload}
          options={[
            { value: 'picks', label: 'Their picks' },
            { value: 'all', label: 'All photos' },
          ]}
        />
      </Card>

      <Card title="Danger zone" danger>
        <span className="muted">The link stops working. Picks so far are kept.</span>
      </Card>

      <Card>
        <EmptyState
          title="Create your first gallery"
          action={
            <Button variant="fab" icon="plus" href="/galleries/new">
              New gallery
            </Button>
          }
        >
          Upload a wedding, share a link with the family, and get their album picks back.
        </EmptyState>
      </Card>

      <Card title="Features from /api/config">
        <pre style={{ margin: 0, fontSize: 13 }}>{JSON.stringify(config.features, null, 2)}</pre>
      </Card>
    </AppShell>
  )
}
