import { useId, type ComponentProps, type ReactNode } from 'react'
import { COOKIE_PATH } from './cookie'
import { Icon, type IconName } from './Icon'

const cx = (...names: (string | false | undefined)[]) => names.filter(Boolean).join(' ')

type ButtonVariant = 'filled' | 'tonal' | 'outlined' | 'text' | 'danger' | 'fab'

interface ButtonProps extends ComponentProps<'button'> {
  variant?: ButtonVariant
  small?: boolean
  icon?: IconName
  /** Renders a link that looks like a button. */
  href?: string
}

export function Button({ variant = 'filled', small, icon, href, className, children, ...rest }: ButtonProps) {
  const cls = cx('btn', `btn-${variant}`, small && 'btn-small', icon && !children && 'btn-icon', className)
  const inner = (
    <>
      {icon && <Icon name={icon} size={small ? 18 : 22} />}
      {children}
    </>
  )
  if (href) {
    return (
      <a className={cls} href={href} aria-label={rest['aria-label']}>
        {inner}
      </a>
    )
  }
  return (
    <button type="button" className={cls} {...rest}>
      {inner}
    </button>
  )
}

type ChipTone = 'primary' | 'secondary' | 'strong' | 'tertiary' | 'success' | 'error' | 'neutral'

/** A status label. With onClick it becomes a filter chip that can be selected. */
export function Chip({
  tone = 'primary',
  selected,
  onClick,
  children,
}: {
  tone?: ChipTone
  selected?: boolean
  onClick?: () => void
  children: ReactNode
}) {
  if (!onClick) return <span className={cx('chip', `chip-${tone}`)}>{children}</span>
  return (
    <button type="button" className="chip chip-filter" aria-pressed={!!selected} onClick={onClick}>
      {selected && <Icon name="check" size={18} />}
      {children}
    </button>
  )
}

/** An on/off switch. With a description it renders the settings row layout. */
export function Switch({
  label,
  description,
  checked,
  onChange,
}: {
  label: string
  description?: string
  checked: boolean
  onChange: (checked: boolean) => void
}) {
  const sw = (
    <button type="button" role="switch" className="switch" aria-checked={checked} aria-label={label} onClick={() => onChange(!checked)}>
      <span />
    </button>
  )
  if (description === undefined) return sw
  return (
    <div className="switch-row">
      <span className="switch-text">
        <span className="switch-title">{label}</span>
        <span className="muted">{description}</span>
      </span>
      {sw}
    </div>
  )
}

/** Asymmetric connected buttons: pick one of a few options. */
export function SegmentedGroup<T extends string>({
  label,
  options,
  value,
  onChange,
  hint,
  hideLabel,
}: {
  label: string
  options: { value: T; label: string }[]
  value: T
  onChange: (value: T) => void
  /** A note under the buttons. */
  hint?: string
  /** Only screen readers get the label: the card's heading says it. */
  hideLabel?: boolean
}) {
  return (
    <div className="field">
      {!hideLabel && <span className="field-label">{label}</span>}
      <div role="radiogroup" aria-label={label} className="segmented segmented-fill">
        {options.map((o) => (
          <button
            key={o.value}
            type="button"
            role="radio"
            className="segment"
            aria-checked={o.value === value}
            onClick={() => onChange(o.value)}
          >
            {o.label}
          </button>
        ))}
      </div>
      {hint && <span className="field-hint">{hint}</span>}
    </div>
  )
}

export function Card({
  title,
  danger,
  tight,
  children,
}: {
  title?: string
  danger?: boolean
  /** 14 px between items instead of 18, as in the design's "Getting set up" card. */
  tight?: boolean
  children: ReactNode
}) {
  return (
    <section className={cx('card', danger && 'card-danger', tight && 'card-tight')}>
      {title && <h2>{title}</h2>}
      {children}
    </section>
  )
}

interface FieldProps extends ComponentProps<'input'> {
  label: string
  hint?: string
  error?: string
}

export function Field({ label, hint, error, id, ...input }: FieldProps) {
  const autoId = useId()
  const inputId = id ?? autoId
  const note = error ?? hint
  return (
    <div className={cx('field', error && 'field-error')}>
      <label htmlFor={inputId}>{label}</label>
      <input id={inputId} aria-invalid={!!error} aria-describedby={note ? `${inputId}-note` : undefined} {...input} />
      {note && (
        <span id={`${inputId}-note`} className="field-hint">
          {note}
        </span>
      )}
    </div>
  )
}

/** The cookie shape with an icon on top, in the primary container colour. */
export function EmptyState({
  icon = 'galleries',
  title,
  children,
  action,
}: {
  icon?: IconName
  title: string
  children?: ReactNode
  action?: ReactNode
}) {
  return (
    <div className="empty">
      <span className="empty-art">
        <svg aria-hidden="true" width="140" height="140" viewBox="0 0 100 100">
          <path d={COOKIE_PATH} fill="var(--md-primary-container)" />
        </svg>
        <span>
          <Icon name={icon} size={56} strokeWidth={1.6} />
        </span>
      </span>
      <h2>{title}</h2>
      {children && <p>{children}</p>}
      {action}
    </div>
  )
}

/** The SITE_NOTICE banner. Renders nothing when the notice is empty. */
export function SiteNotice({ text }: { text: string }) {
  if (!text.trim()) return null
  return (
    <div role="status" className="site-notice">
      <Icon name="info" size={20} />
      <span>{text}</span>
    </div>
  )
}
