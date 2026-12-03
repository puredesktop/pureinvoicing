import { renderQrSvg } from './qrCode'

export interface PaymentLinkValidation {
  valid: boolean
  url: string | null
  provider: 'stripe' | 'hosted'
  label: string
  host: string | null
  error?: string
  fixHint?: string
}

/**
 * Strictly validate and sanitize a hosted payment link (e.g. Stripe Payment Link).
 * Only `https://` URLs without embedded credentials or control characters are permitted;
 * `javascript:`, `data:`, `http:`, `file:`, and malformed schemes are strictly rejected.
 */
export function validatePaymentLinkUrl(raw: string | null | undefined): PaymentLinkValidation {
  const trimmed = (raw ?? '').trim()
  if (!trimmed) {
    return { valid: true, url: null, provider: 'hosted', label: 'Pay Online', host: null }
  }
  if (/[\u0000-\u001f\u007f\s]/.test(trimmed)) {
    return {
      valid: false,
      url: null,
      provider: 'hosted',
      label: 'Pay Online',
      host: null,
      error: 'Payment link cannot contain spaces or control characters.',
      fixHint: 'Paste a clean https:// payment URL (e.g. https://buy.stripe.com/...).',
    }
  }
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return {
      valid: false,
      url: null,
      provider: 'hosted',
      label: 'Pay Online',
      host: null,
      error: 'Payment link must be a valid https:// URL.',
      fixHint: 'Include the https:// prefix (e.g. https://buy.stripe.com/test_abc123).',
    }
  }
  if (parsed.protocol !== 'https:') {
    return {
      valid: false,
      url: null,
      provider: 'hosted',
      label: 'Pay Online',
      host: null,
      error: `Insecure or unsupported scheme "${parsed.protocol}" is blocked. Only https:// payment links are allowed.`,
      fixHint: 'Replace the link with a secure https:// payment URL.',
    }
  }
  if (parsed.username || parsed.password) {
    return {
      valid: false,
      url: null,
      provider: 'hosted',
      label: 'Pay Online',
      host: null,
      error: 'Payment links with embedded credentials are not allowed.',
      fixHint: 'Remove any username or password from the payment URL.',
    }
  }
  if (!parsed.hostname || !parsed.hostname.includes('.')) {
    return {
      valid: false,
      url: null,
      provider: 'hosted',
      label: 'Pay Online',
      host: null,
      error: 'Payment link must point to a valid domain.',
      fixHint: 'Use a hosted payment link such as https://buy.stripe.com/...',
    }
  }
  const host = parsed.hostname.toLowerCase()
  const isStripe = host === 'stripe.com' || host.endsWith('.stripe.com')
  return {
    valid: true,
    url: parsed.href,
    provider: isStripe ? 'stripe' : 'hosted',
    label: isStripe ? 'Pay Online with Stripe' : 'Pay Online',
    host,
  }
}

export function buildPaymentLinkQr(raw: string | null | undefined, sizePx = 112): {
  validation: PaymentLinkValidation
  svg: string | null
} {
  const validation = validatePaymentLinkUrl(raw)
  if (!validation.valid || !validation.url) return { validation, svg: null }
  try {
    const svg = renderQrSvg(validation.url, {
      sizePx,
      quietZone: 4,
      label: `${validation.label} QR code`,
    })
    return { validation, svg }
  } catch {
    // Valid long URL exceeds QR capacity — fall back cleanly to clickable link without blocking preview/issuance.
    return { validation, svg: null }
  }
}
