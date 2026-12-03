import { calculateInvoice } from './calculations'
import { renderQrSvg } from './qrCode'
import type { InvoiceContent } from './types'

/** Country-specific IBAN lengths (ISO 13616, covering SEPA & common European IBANs). */
const IBAN_LENGTHS: Record<string, number> = {
  AD: 24, AT: 20, BE: 16, BG: 22, CH: 21, CY: 28, CZ: 24, DE: 22, DK: 18,
  EE: 20, ES: 24, FI: 18, FR: 27, GB: 22, GI: 23, GR: 27, HR: 21, HU: 28,
  IE: 22, IS: 26, IT: 27, LI: 21, LT: 20, LU: 20, LV: 21, MC: 27, MT: 31,
  NL: 18, NO: 15, PL: 28, PT: 25, RO: 24, SE: 24, SI: 19, SK: 24, SM: 27, VA: 22,
}

export function normalizeIban(raw: string | null | undefined): string {
  return (raw ?? '').replace(/[\s-]+/g, '').toUpperCase()
}

export function formatIban(raw: string | null | undefined): string {
  const clean = normalizeIban(raw)
  return clean.replace(/(.{4})(?=.)/g, '$1 ')
}

export interface IbanValidation {
  valid: boolean
  normalized: string
  formatted: string
  error?: string
  fixHint?: string
}

/** Validate an IBAN using ISO 13616 length checks and exact ISO 7064 Mod-97-10 arithmetic. */
export function validateIban(raw: string | null | undefined): IbanValidation {
  const normalized = normalizeIban(raw)
  const formatted = formatIban(normalized)
  if (!normalized) {
    return {
      valid: false,
      normalized,
      formatted,
      error: 'SEPA IBAN is missing.',
      fixHint: 'Add a valid IBAN in Business → Payment details (or this invoice’s payment section) to embed an EPC-SEPA QR code.',
    }
  }
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(normalized)) {
    return {
      valid: false,
      normalized,
      formatted,
      error: 'IBAN format is invalid.',
      fixHint: 'An IBAN starts with a 2-letter country code, 2 check digits, and 11–30 alphanumeric characters (e.g. DE89 3704 0044 0532 0130 00).',
    }
  }
  const country = normalized.slice(0, 2)
  const expectedLength = IBAN_LENGTHS[country]
  if (expectedLength && normalized.length !== expectedLength) {
    return {
      valid: false,
      normalized,
      formatted,
      error: `${country} IBAN must be ${expectedLength} characters (got ${normalized.length}).`,
      fixHint: `Check for missing or extra digits in your ${country} IBAN in Payment details.`,
    }
  }
  const rearranged = normalized.slice(4) + normalized.slice(0, 4)
  let numeric = ''
  for (const ch of rearranged) {
    const code = ch.charCodeAt(0)
    numeric += code >= 65 && code <= 90 ? String(code - 55) : ch
  }
  if (BigInt(numeric) % 97n !== 1n) {
    return {
      valid: false,
      normalized,
      formatted,
      error: 'IBAN check digits failed mod-97 validation.',
      fixHint: 'Verify there are no transposed digits in your IBAN under Payment details.',
    }
  }
  return { valid: true, normalized, formatted }
}

export function validateBic(raw: string | null | undefined): { valid: boolean; normalized: string; error?: string; fixHint?: string } {
  const normalized = (raw ?? '').replace(/\s+/g, '').toUpperCase()
  if (!normalized) return { valid: true, normalized: '' }
  if (!/^[A-Z]{4}[A-Z]{2}[A-Z0-9]{2}([A-Z0-9]{3})?$/.test(normalized)) {
    return {
      valid: false,
      normalized,
      error: 'BIC/SWIFT code must be 8 or 11 characters.',
      fixHint: 'Enter an 8- or 11-character BIC (e.g. COBADEFFXXX) or leave BIC blank for EEA SEPA transfers.',
    }
  }
  return { valid: true, normalized }
}

const singleLine = (value: string | undefined, maxLen: number): string =>
  (value ?? '').replace(/[\r\n]+/g, ' ').trim().slice(0, maxLen)

/** Format an exact numeric string as EPC069-12 EUR amount (`EUR1234.56`). */
export function formatEpcEurAmount(amount: string | number): { valid: boolean; text: string; error?: string } {
  const raw = typeof amount === 'number' ? amount.toFixed(2) : amount.trim()
  if (!/^\d+(\.\d{1,2})?$/.test(raw)) {
    return { valid: false, text: '', error: 'EPC-SEPA amount must be a positive EUR value with up to 2 decimals.' }
  }
  const [whole, frac = ''] = raw.split('.')
  const cents = BigInt(whole) * 100n + BigInt(frac.padEnd(2, '0'))
  if (cents < 1n || cents > 99999999999n) {
    return { valid: false, text: '', error: 'EPC-SEPA amount must be between EUR 0.01 and EUR 999,999,999.99.' }
  }
  const normalized = `${BigInt(whole)}.${frac.padEnd(2, '0')}`
  return { valid: true, text: `EUR${normalized}` }
}

export interface EpcSepaInput {
  bic?: string
  beneficiaryName: string
  iban: string
  amount: string | number
  currency?: string | null
  structuredReference?: string
  remittance?: string
}

export type EpcSepaPayloadResult =
  | {
      ok: true
      payload: string
      bic: string
      beneficiary: string
      iban: string
      formattedIban: string
      amountText: string
      reference: string
      remittance: string
    }
  | {
      ok: false
      field: 'currency' | 'iban' | 'bic' | 'beneficiary' | 'amount' | 'payload'
      error: string
      fixHint: string
    }

/**
 * Build a spec-compliant EPC069-12 v002 SEPA Credit Transfer payload:
 *   BCD\n002\n1\nSCT\n<BIC>\n<Beneficiary Name>\n<IBAN>\nEUR<amount>\n\n<Reference>\n<Remittance>
 */
export function buildEpcSepaPayload(input: EpcSepaInput): EpcSepaPayloadResult {
  const currency = (input.currency ?? 'EUR').toUpperCase()
  if (currency !== 'EUR') {
    return {
      ok: false,
      field: 'currency',
      error: `EPC-SEPA QR supports EUR invoices only (this invoice is ${currency}).`,
      fixHint: 'Switch the invoice currency to EUR for SEPA QR, or attach an HTTPS online payment link instead.',
    }
  }
  const ibanCheck = validateIban(input.iban)
  if (!ibanCheck.valid) {
    return { ok: false, field: 'iban', error: ibanCheck.error!, fixHint: ibanCheck.fixHint! }
  }
  const bicCheck = validateBic(input.bic)
  if (!bicCheck.valid) {
    return { ok: false, field: 'bic', error: bicCheck.error!, fixHint: bicCheck.fixHint! }
  }
  const beneficiary = singleLine(input.beneficiaryName, 70)
  if (!beneficiary) {
    return {
      ok: false,
      field: 'beneficiary',
      error: 'Beneficiary name is required for EPC-SEPA QR.',
      fixHint: 'Set your Business name or SEPA beneficiary name in Business settings.',
    }
  }
  const amountCheck = formatEpcEurAmount(input.amount)
  if (!amountCheck.valid) {
    return {
      ok: false,
      field: 'amount',
      error: amountCheck.error!,
      fixHint: 'Add billable line items with a positive EUR balance to generate an EPC-SEPA QR code.',
    }
  }
  const reference = singleLine(input.structuredReference, 35)
  const remittance = singleLine(input.remittance, 140)
  const lines = [
    'BCD',
    '002',
    '1',
    'SCT',
    bicCheck.normalized,
    beneficiary,
    ibanCheck.normalized,
    amountCheck.text,
    '',
    reference,
    remittance,
  ]
  const payload = lines.join('\n')
  if (new TextEncoder().encode(payload).length > 331) {
    return {
      ok: false,
      field: 'payload',
      error: 'EPC-SEPA payload exceeds the 331-byte EPC069-12 limit.',
      fixHint: 'Shorten the beneficiary name or invoice reference.',
    }
  }
  return {
    ok: true,
    payload,
    bic: bicCheck.normalized,
    beneficiary,
    iban: ibanCheck.normalized,
    formattedIban: ibanCheck.formatted,
    amountText: amountCheck.text,
    reference,
    remittance,
  }
}

export type InvoiceSepaQrResult =
  | {
      ok: true
      applicable: true
      payload: string
      svg: string
      bic: string
      beneficiary: string
      iban: string
      formattedIban: string
      amountText: string
      reference: string
      remittance: string
    }
  | {
      ok: false
      applicable: boolean
      field: 'currency' | 'iban' | 'bic' | 'beneficiary' | 'amount' | 'payload'
      error: string
      fixHint: string
    }

/**
 * Build an EPC069-12 SEPA Credit Transfer QR SVG for an invoice.
 * Applicable whenever currency is EUR OR the user entered a SEPA IBAN (so invalid IBANs are always flagged).
 */
export function buildInvoiceSepaQr(
  content: InvoiceContent,
  label: string,
  amountOverride?: string,
  svgSizePx = 128,
): InvoiceSepaQrResult {
  const isEur = (content.currency ?? '').toUpperCase() === 'EUR'
  const hasIban = !!(content.sepaIban ?? '').trim()
  if (!isEur && !hasIban) {
    return {
      ok: false,
      applicable: false,
      field: 'currency',
      error: 'EPC-SEPA QR applies to EUR invoices.',
      fixHint: 'Set currency to EUR and configure a SEPA IBAN in Payment details to embed a SEPA QR code.',
    }
  }
  const amount = amountOverride ?? calculateInvoice(content).total
  const beneficiary = (content.sepaBeneficiary ?? '').trim() || content.sender.name
  const trimmedRef = content.reference.trim()
  const isStructuredRf = /^RF\d{2}[A-Z0-9]{1,21}$/i.test(trimmedRef.replace(/\s+/g, ''))
  const structuredReference = isStructuredRf ? trimmedRef.replace(/\s+/g, '').toUpperCase() : ''
  const remittance = isStructuredRf ? '' : `Invoice ${label}${trimmedRef ? ` - ${trimmedRef}` : ''}`
  const built = buildEpcSepaPayload({
    bic: content.sepaBic,
    beneficiaryName: beneficiary,
    iban: content.sepaIban ?? '',
    amount,
    currency: content.currency,
    structuredReference,
    remittance,
  })
  if (!built.ok) {
    return { ok: false, applicable: true, field: built.field, error: built.error, fixHint: built.fixHint }
  }
  const svg = renderQrSvg(built.payload, {
    sizePx: svgSizePx,
    quietZone: 4,
    label: `SEPA EPC QR code for ${built.amountText} to ${built.beneficiary}`,
  })
  return { ...built, applicable: true, svg }
}
