import { newId } from './defaults'
import type { InvoiceRepository } from './repository'
import {
  calculateInvoiceBalance,
  invoiceCreditNotes,
  issueCreditNote,
  recordPartialPayment,
  serializeInvoiceBalance,
  type IssueCreditNoteInput,
  type RecordPartialPaymentInput,
} from './ledger'
import { getIssued } from './updates'

export function createLedgerCommands(repository: InvoiceRepository) {
  return {
    async issueCreditNote(input: IssueCreditNoteInput) {
      // Allocate a stable ID before entering guardedTransact so lost-ack recovery replays idempotently.
      const id = newId()
      const at = new Date().toISOString()
      let result: { creditNote: ReturnType<typeof issueCreditNote>['creditNote']; balance: ReturnType<typeof calculateInvoiceBalance> } | undefined
      await repository.guardedTransact(store => {
        const existing = store.creditNotes?.[id]
        if (existing) {
          const invoice = getIssued(store, existing.originalInvoiceId)
          result = { creditNote: existing, balance: calculateInvoiceBalance(invoice, invoiceCreditNotes(store, invoice.id)) }
          return store
        }
        const created = issueCreditNote(store, input, at, id)
        result = { creditNote: created.creditNote, balance: created.balance }
        return created.store
      })
      return { creditNote: result!.creditNote, balance: serializeInvoiceBalance(result!.balance), saveStatus: 'saved' as const }
    },
    async recordPartialPayment(input: RecordPartialPaymentInput) {
      // Allocate a stable ID before entering guardedTransact so lost-ack recovery replays idempotently.
      const id = newId()
      const at = new Date().toISOString()
      let result: { payment: ReturnType<typeof recordPartialPayment>['payment']; balance: ReturnType<typeof calculateInvoiceBalance> } | undefined
      await repository.guardedTransact(store => {
        const invoice = getIssued(store, input.invoiceId)
        const existing = invoice.payments?.find(p => p.id === id)
        if (existing) {
          result = { payment: existing, balance: calculateInvoiceBalance(invoice, invoiceCreditNotes(store, invoice.id)) }
          return store
        }
        const recorded = recordPartialPayment(store, input, at, id)
        result = { payment: recorded.payment, balance: recorded.balance }
        return recorded.store
      })
      return { payment: result!.payment, balance: serializeInvoiceBalance(result!.balance), saveStatus: 'saved' as const }
    },
    async getInvoiceLedger(args: { invoiceId: string }) {
      const store = await repository.current()
      const invoice = getIssued(store, args.invoiceId)
      const credits = invoiceCreditNotes(store, invoice.id)
      return { balance: serializeInvoiceBalance(calculateInvoiceBalance(invoice, credits)), saveStatus: repository.getSnapshot().status }
    },
  }
}
