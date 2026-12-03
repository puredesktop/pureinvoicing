import { validatePaymentLinkUrl, type PaymentLinkValidation } from '../../lib/invoices/paymentLinks'
import { Btn, Hint } from './deskStyles'

/** The https:// form of a link typed as http:// or with no scheme, when that form passes the same check; otherwise null. */
function httpsVersion(raw: string): string | null {
  const trimmed = raw.trim().replace(/\s+/g, '')
  if (!trimmed) return null
  const candidate = /^http:\/\//i.test(trimmed) ? `https://${trimmed.slice(7)}` : /^[a-z][a-z0-9+.-]*:/i.test(trimmed) ? null : `https://${trimmed.replace(/^\/+/, '')}`
  if (!candidate || candidate === raw) return null
  return validatePaymentLinkUrl(candidate).valid ? candidate : null
}

/**
 * Under a payment-link field that failed the check: what is wrong, and the fix one press away. Offers the https:// form
 * when that is all that is missing, a known-good link from elsewhere (the Business default) when there is one, and always
 * a way to clear the field.
 */
export function PaymentLinkFix({ value, check, onChange, fallback, fallbackLabel = 'Use Business link', disabled }: {
  value: string | null | undefined
  check: PaymentLinkValidation
  onChange: (next: string) => void
  fallback?: string | null
  fallbackLabel?: string
  disabled?: boolean
}): React.ReactElement | null {
  if (check.valid) return null
  const https = httpsVersion(value ?? '')
  const usableFallback = fallback && fallback !== value && validatePaymentLinkUrl(fallback).valid ? fallback : null
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <Hint $err>{check.error} {check.fixHint}</Hint>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
        {https ? <Btn type="button" $sm disabled={disabled} onClick={() => onChange(https)} title={https}>Use https://</Btn> : null}
        {usableFallback ? <Btn type="button" $sm disabled={disabled} onClick={() => onChange(usableFallback)} title={usableFallback}>{fallbackLabel}</Btn> : null}
        <Btn type="button" $sm $quiet disabled={disabled} onClick={() => onChange('')}>Clear link</Btn>
      </div>
    </div>
  )
}
