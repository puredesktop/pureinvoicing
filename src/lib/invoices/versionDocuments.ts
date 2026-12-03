import { digest } from './assets'
import { serializeInvoiceBalance, type InvoiceBalance } from './ledger'
import type { InvoiceContent, InvoiceStore } from './types'
/** The retained-document key. The label and ledger join only when needed so documents kept before number formats or ledger entries still resolve. */
export async function documentIdForVersion(
  _store: InvoiceStore,
  content: InvoiceContent,
  number: number,
  label: string = String(number),
  ledger?: InvoiceBalance,
) {
  const hasLedger = !!ledger && (ledger.paidTotalMinor > 0n || ledger.creditedTotalMinor > 0n)
  const payload = hasLedger
    ? { content, number, ...(label === String(number) ? {} : { label }), ledger: serializeInvoiceBalance(ledger!) }
    : label === String(number) ? { content, number } : { content, number, label }
  return digest(new TextEncoder().encode(JSON.stringify(payload)))
}
