import { calculateInvoice, currencyPrecision, validDate } from './calculations'
import { localToday, newId } from './defaults'
import { formatAmount, formatMoney } from './money'
import { longDate } from './dates'
import { getIssued, issuedLabel } from './updates'
import type {
  CreditNote,
  CreditNoteLineItem,
  InvoiceLedgerStatus,
  InvoiceStore,
  IssuedInvoice,
  PaymentEntry,
  PaymentMethod,
} from './types'

export const PAYMENT_METHODS: ReadonlyArray<{ id: PaymentMethod; label: string }> = [
  { id: 'sepa', label: 'SEPA transfer' },
  { id: 'stripe', label: 'Stripe' },
  { id: 'wire', label: 'Wire transfer' },
  { id: 'card', label: 'Card' },
  { id: 'ach', label: 'ACH' },
  { id: 'cash', label: 'Cash' },
  { id: 'other', label: 'Other' },
]

export function paymentMethodLabel(method: PaymentMethod): string {
  return PAYMENT_METHODS.find(m => m.id === method)?.label ?? method
}

type Fraction = { n: bigint; d: bigint }

function decimalToFraction(value: number): Fraction {
  const [mantissa, exponent = '0'] = String(value).toLowerCase().split('e')
  const [whole, fraction = ''] = mantissa.split('.')
  const scale = fraction.length - Number(exponent)
  return scale >= 0
    ? { n: BigInt(whole + fraction), d: 10n ** BigInt(scale) }
    : { n: BigInt(whole + fraction) * 10n ** BigInt(-scale), d: 1n }
}

function roundHalfUp(a: Fraction, precision: number): bigint {
  const n = a.n * 10n ** BigInt(precision)
  return (2n * n + a.d) / (2n * a.d)
}

export function moneyToMinor(amount: string, precision: number): bigint {
  const trimmed = amount.trim()
  const negative = trimmed.startsWith('-')
  const unsigned = negative ? trimmed.slice(1) : trimmed
  if (!/^\d+(\.\d+)?$/.test(unsigned)) throw new Error(`Invalid monetary amount: "${amount}".`)
  const [whole, fraction = ''] = unsigned.split('.')
  if (fraction.length > precision) {
    // Reject extra precision digits beyond currency's minor units so no silent truncation occurs.
    const extra = fraction.slice(precision)
    if (!/^0*$/.test(extra)) throw new Error(`Amount "${amount}" exceeds ${precision} decimal place${precision === 1 ? '' : 's'} for this currency.`)
  }
  const padded = (whole || '0') + fraction.padEnd(precision, '0').slice(0, precision)
  const value = BigInt(padded)
  return negative ? -value : value
}

export function minorToMoney(minor: bigint, precision: number): string {
  const negative = minor < 0n
  const abs = negative ? -minor : minor
  const text = String(abs).padStart(precision + 1, '0')
  const body = precision ? `${text.slice(0, -precision)}.${text.slice(-precision)}` : text
  return negative ? `-${body}` : body
}

/** Sequential Credit Note number: CN-YYYY-NNN (e.g. CN-2026-001). */
export function formatCreditNoteNumber(number: number, issueDate: string): string {
  const year = /^\d{4}/.test(issueDate) ? issueDate.slice(0, 4) : String(new Date().getFullYear())
  return `CN-${year}-${String(number).padStart(3, '0')}`
}

export function nextCreditNoteNumber(store: InvoiceStore): number {
  const seq = store.creditNoteSequence
  if (!seq) {
    const existing = Object.values(store.creditNotes ?? {}).reduce((max, cn) => Math.max(max, cn.number), 0)
    return existing + 1
  }
  return seq.reservedNumbers.reduce((next, n) => Math.max(next, n + 1), seq.nextNumber)
}

export interface CreditNoteCalculation {
  currency: string | null
  precision: number
  subtotal: string
  tax: string
  total: string
  subtotalMinor: bigint
  taxMinor: bigint
  totalMinor: bigint
}

/** Exact minor-unit totals for credit note line items (same half-up rounding as calculateInvoice). */
export function calculateCreditNoteTotals(lineItems: CreditNoteLineItem[], currency: string | null): CreditNoteCalculation {
  const precision = currencyPrecision(currency)
  let subtotalMinor = 0n
  let taxMinor = 0n
  for (const item of lineItems) {
    if (!Number.isFinite(item.quantity) || item.quantity <= 0) throw new Error('Credit note line quantity must be greater than zero.')
    if (!Number.isFinite(item.unitPrice) || item.unitPrice < 0) throw new Error('Credit note unit price cannot be negative.')
    const taxRate = item.taxPercent ?? 0
    if (!Number.isFinite(taxRate) || taxRate < 0) throw new Error('Credit note tax rate cannot be negative.')
    const lineNet = roundHalfUp(
      { n: decimalToFraction(item.quantity).n * decimalToFraction(item.unitPrice).n, d: decimalToFraction(item.quantity).d * decimalToFraction(item.unitPrice).d },
      precision,
    )
    const taxFrac = decimalToFraction(taxRate)
    const lineTax = roundHalfUp(
      { n: lineNet * taxFrac.n, d: 10n ** BigInt(precision) * taxFrac.d * 100n },
      precision,
    )
    subtotalMinor += lineNet
    taxMinor += lineTax
  }
  const totalMinor = subtotalMinor + taxMinor
  return {
    currency,
    precision,
    subtotal: minorToMoney(subtotalMinor, precision),
    tax: minorToMoney(taxMinor, precision),
    total: minorToMoney(totalMinor, precision),
    subtotalMinor,
    taxMinor,
    totalMinor,
  }
}

export function invoiceCreditNotes(store: InvoiceStore, invoiceId: string): CreditNote[] {
  return Object.values(store.creditNotes ?? {})
    .filter(cn => cn.originalInvoiceId === invoiceId)
    .sort((a, b) => a.number - b.number || a.issuedAt.localeCompare(b.issuedAt))
}

export interface InvoiceBalance {
  currency: string | null
  precision: number
  originalTotal: string
  originalTotalMinor: bigint
  creditedTotal: string
  creditedTotalMinor: bigint
  paidTotal: string
  paidTotalMinor: bigint
  /** Clamped open balance due (0.00 when settled or overpaid). */
  balanceDue: string
  balanceDueMinor: bigint
  /** Exact signed balance: originalTotal - sum(issuedCreditNotes) - sum(payments). Negative indicates overpaid_guard. */
  signedBalance: string
  signedBalanceMinor: bigint
  /** Maximum additional amount that can still be credited on this invoice. */
  remainingCreditable: string
  remainingCreditableMinor: bigint
  /** Positive overpayment magnitude when signedBalance < 0, else 0.00. */
  overpaidAmount: string
  overpaidMinor: bigint
  ledgerStatus: InvoiceLedgerStatus
  latestPaymentDate: string | null
  creditNotes: CreditNote[]
  payments: PaymentEntry[]
  /** True when the invoice was settled exclusively via legacy marks.paidAt without payment ledger rows. */
  legacyPaidMarkOnly: boolean
}

/**
 * Deterministic cent-exact ledger calculation for an issued invoice:
 *   signedBalance = originalTotal - sum(issuedCreditNotes) - sum(payments)
 * Status transitions: issued | partially_paid | paid | credited | overpaid_guard.
 */
export function calculateInvoiceBalance(invoice: IssuedInvoice, creditNotes: CreditNote[] = []): InvoiceBalance {
  const version = invoice.versions.find(v => v.id === invoice.currentVersionId) ?? invoice.versions[invoice.versions.length - 1]
  const content = version.content
  const currency = content.currency
  const precision = currencyPrecision(currency)
  const originalTotal = calculateInvoice(content).total
  const originalTotalMinor = moneyToMinor(originalTotal, precision)

  const sortedCredits = [...creditNotes].sort((a, b) => a.number - b.number || a.issuedAt.localeCompare(b.issuedAt))
  const sortedPayments = [...(invoice.payments ?? [])].sort((a, b) => a.date.localeCompare(b.date) || a.recordedAt.localeCompare(b.recordedAt))

  const creditedTotalMinor = sortedCredits.reduce((acc, cn) => acc + moneyToMinor(cn.total, precision), 0n)
  let paidTotalMinor = sortedPayments.reduce((acc, p) => acc + moneyToMinor(p.amount, precision), 0n)

  // Preserve full backward compatibility with legacy mark-paid invoices that have no payment ledger rows,
  // even after a credit note is subsequently issued (so the recorded payment never disappears).
  const legacyPaidMarkOnly = !!invoice.marks?.paidAt && sortedPayments.length === 0
  if (legacyPaidMarkOnly) {
    paidTotalMinor = originalTotalMinor
  }

  const signedBalanceMinor = originalTotalMinor - creditedTotalMinor - paidTotalMinor
  const balanceDueMinor = signedBalanceMinor > 0n ? signedBalanceMinor : 0n
  const overpaidMinor = signedBalanceMinor < 0n ? -signedBalanceMinor : 0n
  const remainingCreditableMinor = originalTotalMinor > creditedTotalMinor ? originalTotalMinor - creditedTotalMinor : 0n

  let ledgerStatus: InvoiceLedgerStatus
  if (signedBalanceMinor < 0n) {
    ledgerStatus = 'overpaid_guard'
  } else if (signedBalanceMinor === 0n) {
    if (creditedTotalMinor > 0n && paidTotalMinor === 0n) ledgerStatus = 'credited'
    else if (paidTotalMinor > 0n || legacyPaidMarkOnly) ledgerStatus = 'paid'
    else ledgerStatus = 'issued'
  } else if (paidTotalMinor > 0n) {
    ledgerStatus = 'partially_paid'
  } else {
    ledgerStatus = 'issued'
  }

  const latestPaymentDate = sortedPayments.length
    ? sortedPayments.reduce((latest, p) => (p.date > latest ? p.date : latest), sortedPayments[0].date)
    : (invoice.marks?.paidAt ?? null)

  return {
    currency,
    precision,
    originalTotal,
    originalTotalMinor,
    creditedTotal: minorToMoney(creditedTotalMinor, precision),
    creditedTotalMinor,
    paidTotal: minorToMoney(paidTotalMinor, precision),
    paidTotalMinor,
    balanceDue: minorToMoney(balanceDueMinor, precision),
    balanceDueMinor,
    signedBalance: minorToMoney(signedBalanceMinor, precision),
    signedBalanceMinor,
    remainingCreditable: minorToMoney(remainingCreditableMinor, precision),
    remainingCreditableMinor,
    overpaidAmount: minorToMoney(overpaidMinor, precision),
    overpaidMinor,
    ledgerStatus,
    latestPaymentDate,
    creditNotes: sortedCredits,
    payments: sortedPayments,
    legacyPaidMarkOnly,
  }
}

export interface SerializableInvoiceBalance {
  currency: string | null
  precision: number
  originalTotal: string
  creditedTotal: string
  paidTotal: string
  balanceDue: string
  signedBalance: string
  remainingCreditable: string
  overpaidAmount: string
  ledgerStatus: InvoiceLedgerStatus
  latestPaymentDate: string | null
  creditNotes: CreditNote[]
  payments: PaymentEntry[]
  legacyPaidMarkOnly: boolean
}

export function serializeInvoiceBalance(balance: InvoiceBalance): SerializableInvoiceBalance {
  return {
    currency: balance.currency,
    precision: balance.precision,
    originalTotal: balance.originalTotal,
    creditedTotal: balance.creditedTotal,
    paidTotal: balance.paidTotal,
    balanceDue: balance.balanceDue,
    signedBalance: balance.signedBalance,
    remainingCreditable: balance.remainingCreditable,
    overpaidAmount: balance.overpaidAmount,
    ledgerStatus: balance.ledgerStatus,
    latestPaymentDate: balance.latestPaymentDate,
    creditNotes: balance.creditNotes,
    payments: balance.payments,
    legacyPaidMarkOnly: balance.legacyPaidMarkOnly,
  }
}

export interface IssueCreditNoteInput {
  originalInvoiceId: string
  reason: string
  issueDate?: string
  lineItems: CreditNoteLineItem[]
}

/**
 * Issue an immutable Credit Note linked to an issued invoice.
 * Never mutates issued invoice versions or totals; assigns a monotonic CN-YYYY-NNN number.
 */
export function issueCreditNote(
  store: InvoiceStore,
  input: IssueCreditNoteInput,
  now: string = new Date().toISOString(),
  id: string = newId(),
): { store: InvoiceStore; creditNote: CreditNote; balance: InvoiceBalance } {
  const invoice = getIssued(store, input.originalInvoiceId)
  const version = invoice.versions.find(v => v.id === invoice.currentVersionId) ?? invoice.versions[invoice.versions.length - 1]
  const currency = version.content.currency
  if (!currency) throw new Error('Issued invoice has no currency.')
  const reason = input.reason.trim()
  if (!reason) throw new Error('Enter a reason for the credit note.')
  if (!input.lineItems.length) throw new Error('Add at least one line item to the credit note.')
  for (const item of input.lineItems) {
    if (!item.description.trim()) throw new Error('Every credit note line item needs a description.')
  }
  const issueDate = input.issueDate ?? localToday()
  if (!validDate(issueDate)) throw new Error('Use a valid ISO date (YYYY-MM-DD) for the credit note.')

  const existingCredits = invoiceCreditNotes(store, invoice.id)
  const beforeBalance = calculateInvoiceBalance(invoice, existingCredits)
  const totals = calculateCreditNoteTotals(input.lineItems, currency)
  if (totals.totalMinor <= 0n) throw new Error('Credit note total must be greater than zero.')
  if (totals.totalMinor > beforeBalance.remainingCreditableMinor) {
    throw new Error(
      `Credit note total (${formatMoney(totals.total, currency)}) exceeds the remaining creditable amount (${formatMoney(beforeBalance.remainingCreditable, currency)}).`,
    )
  }

  const number = nextCreditNoteNumber(store)
  const numberText = formatCreditNoteNumber(number, issueDate)
  const originalInvoiceNumberText = issuedLabel(store, invoice)
  const creditNote: CreditNote = {
    id,
    number,
    numberText,
    originalInvoiceId: invoice.id,
    originalVersionId: version.id,
    originalInvoiceNumberText,
    sender: structuredClone(version.content.sender),
    recipient: structuredClone(version.content.recipient),
    issuedAt: now,
    issueDate,
    currency,
    reason,
    lineItems: input.lineItems.map(item => ({
      description: item.description.trim(),
      quantity: item.quantity,
      unitPrice: item.unitPrice,
      ...(item.taxPercent ? { taxPercent: item.taxPercent } : {}),
    })),
    subtotal: totals.subtotal,
    tax: totals.tax,
    total: totals.total,
    immutable: true,
  }

  const prevSeq = store.creditNoteSequence ?? { nextNumber: number, reservedNumbers: [] }
  const nextSeq = {
    nextNumber: Math.max(prevSeq.nextNumber, number + 1),
    reservedNumbers: [...prevSeq.reservedNumbers, number].sort((a, b) => a - b),
  }

  const updatedInvoice: IssuedInvoice = {
    ...invoice,
    updatedAt: now,
    history: [
      ...invoice.history,
      {
        id: newId(),
        at: now,
        kind: 'credited',
        note: `Issued credit note ${numberText} for −${formatMoney(creditNote.total, currency)}: ${reason}`,
      },
    ],
  }

  const nextStore: InvoiceStore = {
    ...store,
    invoices: { ...store.invoices, [invoice.id]: updatedInvoice },
    creditNotes: { ...store.creditNotes, [creditNote.id]: creditNote },
    creditNoteSequence: nextSeq,
  }
  const balance = calculateInvoiceBalance(updatedInvoice, [...existingCredits, creditNote])
  return { store: nextStore, creditNote, balance }
}

export interface RecordPartialPaymentInput {
  invoiceId: string
  amount: string | number
  date?: string
  method: PaymentMethod
  reference?: string
  note?: string
  /** Optional concurrency guard: reject if the invoice's currency changed since the user opened the payment form. */
  expectedCurrency?: string
  /** Optional concurrency guard: reject if a newer correction version was published since the user opened the form. */
  expectedVersionId?: string
}

/**
 * Record an immutable partial (or final) payment entry against an issued invoice.
 * Strictly guards against overpayment (`amount > balanceDue`), future payment dates (in local calendar),
 * and stale currency/version races.
 */
export function recordPartialPayment(
  store: InvoiceStore,
  input: RecordPartialPaymentInput,
  now: string = new Date().toISOString(),
  id: string = newId(),
): { store: InvoiceStore; payment: PaymentEntry; balance: InvoiceBalance } {
  const invoice = getIssued(store, input.invoiceId)
  if (input.expectedVersionId && invoice.currentVersionId !== input.expectedVersionId) {
    throw new Error('A correction was published since you opened this dialog. Review the updated invoice before recording payment.')
  }
  const existingCredits = invoiceCreditNotes(store, invoice.id)
  const before = calculateInvoiceBalance(invoice, existingCredits)
  if (!before.currency) throw new Error('Issued invoice has no currency.')
  if (input.expectedCurrency && input.expectedCurrency !== before.currency) {
    throw new Error(`Invoice currency changed from ${input.expectedCurrency} to ${before.currency}. Refresh and confirm the amount in ${before.currency}.`)
  }

  const parsedNow = new Date(now)
  const today = Number.isNaN(parsedNow.getTime()) ? localToday() : localToday(parsedNow)
  const date = input.date ?? today
  if (!validDate(date)) throw new Error('Use a valid ISO date such as 2026-09-19.')
  if (date > today) throw new Error('A payment date cannot be in the future.')
  if (!PAYMENT_METHODS.some(m => m.id === input.method)) throw new Error(`Unsupported payment method: "${input.method}".`)

  const rawAmount = typeof input.amount === 'number' ? input.amount.toFixed(before.precision) : input.amount.trim()
  const amountMinor = moneyToMinor(rawAmount, before.precision)
  if (amountMinor <= 0n) throw new Error('Payment amount must be greater than zero.')
  if (amountMinor > before.balanceDueMinor) {
    throw new Error(
      `Overpayment guard: payment (${formatMoney(minorToMoney(amountMinor, before.precision), before.currency)}) exceeds remaining balance due (${formatMoney(before.balanceDue, before.currency)}).`,
    )
  }

  const normalizedAmount = minorToMoney(amountMinor, before.precision)
  const payment: PaymentEntry = {
    id,
    invoiceId: invoice.id,
    date,
    amount: normalizedAmount,
    method: input.method,
    ...(input.reference?.trim() ? { reference: input.reference.trim() } : {}),
    ...(input.note?.trim() ? { note: input.note.trim() } : {}),
    recordedAt: now,
  }

  const payments = [...(invoice.payments ?? []), payment]
  const remainingAfter = before.balanceDueMinor - amountMinor
  const nextMarks = remainingAfter === 0n
    ? {
        ...invoice.marks,
        paidAt: date,
        ...(payment.reference ? { paidReference: payment.reference } : {}),
      }
    : invoice.marks

  const updatedInvoice: IssuedInvoice = {
    ...invoice,
    updatedAt: now,
    payments,
    ...(nextMarks ? { marks: nextMarks } : {}),
    history: [
      ...invoice.history,
      {
        id: newId(),
        at: now,
        kind: 'partialPayment',
        note: `Recorded ${paymentMethodLabel(payment.method)} payment of ${formatMoney(payment.amount, before.currency)} on ${payment.date}${payment.reference ? ` (ref ${payment.reference})` : ''}${remainingAfter === 0n ? ' — balance settled.' : ` — ${formatMoney(minorToMoney(remainingAfter, before.precision), before.currency)} remaining.`}`,
      },
    ],
  }

  const nextStore: InvoiceStore = {
    ...store,
    invoices: { ...store.invoices, [invoice.id]: updatedInvoice },
  }
  const balance = calculateInvoiceBalance(updatedInvoice, existingCredits)
  return { store: nextStore, payment, balance }
}

const escapeHtml = (text: unknown) =>
  String(text ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)

/** Render a clean, self-contained printable HTML document for an issued Credit Note. */
export function creditNoteHtml(creditNote: CreditNote, invoice: IssuedInvoice): string {
  const version = (creditNote.originalVersionId ? invoice.versions.find(v => v.id === creditNote.originalVersionId) : undefined)
    ?? invoice.versions.find(v => v.id === invoice.currentVersionId)
    ?? invoice.versions[invoice.versions.length - 1]
  const sender = creditNote.sender ?? version.content.sender
  const recipient = creditNote.recipient ?? version.content.recipient
  const cur = creditNote.currency
  const e = escapeHtml
  const rows = creditNote.lineItems.map(item => {
    const lineTotals = calculateCreditNoteTotals([item], cur)
    return `<tr><td>${e(item.description)}</td><td class="n">${e(item.quantity)}</td><td class="n">${formatAmount(String(item.unitPrice), cur)}</td><td class="n">-${formatAmount(lineTotals.total, cur)}</td></tr>`
  }).join('')
  return `<!doctype html><html><head><meta charset="utf-8"><title>Credit Note ${e(creditNote.numberText)}</title><style>
* { box-sizing: border-box; }
body { margin: 28px; color: #171717; background: #fff; font: 11pt/1.45 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
.head { display: flex; justify-content: space-between; border-bottom: 2px solid #284B63; padding-bottom: 12px; margin-bottom: 18px; }
.doc { font-size: 9pt; letter-spacing: 0.16em; text-transform: uppercase; color: #284B63; }
.no { font-size: 16pt; font-weight: 700; margin: 4px 0; }
.meta { text-align: right; font-size: 9.5pt; color: #474c54; }
table { width: 100%; border-collapse: collapse; margin: 16px 0; }
th { text-align: left; font-size: 8.5pt; text-transform: uppercase; letter-spacing: 0.06em; border-bottom: 1.5px solid #284B63; padding: 6px; }
td { border-bottom: 1px solid #e1e3e8; padding: 7px 6px; }
.n { text-align: right; font-variant-numeric: tabular-nums; }
.totals { margin-left: auto; width: 260px; }
.totals td { border: 0; padding: 4px 0; }
.totals tr.due td { font-weight: 700; border-top: 1.5px solid #284B63; padding-top: 6px; font-size: 12pt; }
.reason { background: #f6f7f8; border: 1px solid #d5d9df; padding: 10px 12px; margin: 12px 0; font-size: 10pt; }
</style></head><body>
<header class="head">
  <div><div style="font-weight:700">${e(sender.name)}</div><div style="white-space:pre-wrap">${e(sender.address)}</div></div>
  <div class="meta"><div class="doc">Credit Note</div><div class="no">${e(creditNote.numberText)}</div><div>Date: ${e(longDate(creditNote.issueDate))}</div><div>References Invoice: ${e(creditNote.originalInvoiceNumberText)}</div></div>
</header>
<div><strong>Credit to:</strong> ${e(recipient.name)}<div style="white-space:pre-wrap;color:#474c54">${e(recipient.address)}</div></div>
<div class="reason"><strong>Reason:</strong> ${e(creditNote.reason)}</div>
<table><thead><tr><th>Description</th><th class="n">Qty</th><th class="n">Rate</th><th class="n">Credit (${e(cur)})</th></tr></thead><tbody>${rows}</tbody></table>
<table class="totals">
  <tr><td>Subtotal</td><td class="n">-${formatAmount(creditNote.subtotal, cur)}</td></tr>
  ${creditNote.tax !== '0.00' && creditNote.tax !== '0' ? `<tr><td>Tax</td><td class="n">-${formatAmount(creditNote.tax, cur)}</td></tr>` : ''}
  <tr class="due"><td>Total Credit (${e(cur)})</td><td class="n">-${formatMoney(creditNote.total, cur)}</td></tr>
</table>
</body></html>`
}
