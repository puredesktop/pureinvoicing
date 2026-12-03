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
      let created: ReturnType<typeof issueCreditNote> | undefined
      await repository.guardedTransact(store => {
        created = issueCreditNote(store, input)
        return created.store
      })
      return { creditNote: created!.creditNote, balance: serializeInvoiceBalance(created!.balance), saveStatus: 'saved' as const }
    },
    async recordPartialPayment(input: RecordPartialPaymentInput) {
      let recorded: ReturnType<typeof recordPartialPayment> | undefined
      await repository.guardedTransact(store => {
        recorded = recordPartialPayment(store, input)
        return recorded.store
      })
      return { payment: recorded!.payment, balance: serializeInvoiceBalance(recorded!.balance), saveStatus: 'saved' as const }
    },
    async getInvoiceLedger(args: { invoiceId: string }) {
      const store = await repository.current()
      const invoice = getIssued(store, args.invoiceId)
      const credits = invoiceCreditNotes(store, invoice.id)
      return { balance: serializeInvoiceBalance(calculateInvoiceBalance(invoice, credits)), saveStatus: repository.getSnapshot().status }
    },
  }
}
