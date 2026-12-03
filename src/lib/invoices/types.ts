export interface Party {
  name: string
  address: string
  contactName?: string
  email?: string
  phone?: string
  website?: string
  registrationIdentifier?: string
  taxIdentifier?: string
}
/** A file kept elsewhere (a contract, statement of work, purchase order) that an invoice or client rests on. Linked by path; never copied. */
export interface LinkedDocument {
  id: string
  path: string
  name: string
  kind: 'contract' | 'sow' | 'purchase-order' | 'other'
  addedAt: string
}
/** A working note on an issued invoice, such as a follow-up to do; ticked off when done. */
export interface InvoiceNote { id: string; text: string; at: string; doneAt?: string }
export interface Business extends Party {
  defaultPaymentInstructions: string
  defaultTermsDays?: number
  /** Default SEPA IBAN for EPC069-12 EUR payment QR codes. */
  sepaIban?: string
  /** Optional SEPA BIC/SWIFT code (8 or 11 characters). */
  sepaBic?: string
  /** Optional SEPA beneficiary name (defaults to business name). */
  sepaBeneficiary?: string
  /** Optional validated https:// payment link (e.g. Stripe Payment Link). */
  defaultPaymentLinkUrl?: string
}
export interface Client {
  id: string
  name: string
  billingAddress: string
  contactName?: string
  email?: string
  phone?: string
  taxIdentifier?: string
  /** Usual payment terms for this client, in days after the invoice date. */
  termsDays?: number
  /** Usual invoicing currency for this client. */
  currency?: string
  /** Contracts, SOWs and other agreements with this client. */
  documents?: LinkedDocument[]
  updatedAt: string
}
export interface Presentation {
  logoAssetId: string | null
  logoWidthMm: number
  logoPlacement: 'left' | 'center' | 'right'
  letterheadText: string
  letterheadAlignment: 'left' | 'center' | 'right'
  letterheadTextSizePt: number
  footerText: string
  footerAlignment: 'left' | 'center' | 'right'
  footerTextSizePt: number
  typeStyle: string
  bodyTextSizePt: number
  lineSpacing: number
  sectionSpacingMm: number
  accentColor: string
  pageSize: string
  marginsMm: { top: number; right: number; bottom: number; left: number }
  showPageNumbers: boolean
}
export interface LineItem {
  description: string
  quantity: number | null
  unitPrice: number | null
  discountPercent?: number | null
  taxPercent?: number | null
}
export interface InvoiceContent {
  sender: Party
  recipient: Party
  clientId?: string
  invoiceDate: string | null
  dueDate: string | null
  /** Payment terms in days; the due date follows from the invoice date while set. Null means a custom due date. */
  termsDays?: number | null
  reference: string
  currency: string | null
  lineItems: LineItem[]
  notes: string
  paymentInstructions: string
  /** Optional per-invoice SEPA IBAN for EPC069-12 EUR payment QR codes. */
  sepaIban?: string
  /** Optional per-invoice SEPA BIC/SWIFT code. */
  sepaBic?: string
  /** Optional per-invoice SEPA beneficiary name (defaults to sender.name). */
  sepaBeneficiary?: string
  /** Optional validated https:// hosted payment link (e.g. Stripe). */
  paymentLinkUrl?: string
  presentation: Presentation
}
export type ContentPatch = Partial<Omit<InvoiceContent, 'sender' | 'recipient' | 'clientId' | 'presentation'>> & {
  sender?: Partial<Party>; recipient?: Partial<Party>
}
export interface SourceLink { invoiceId: string; versionId?: string }
export interface Draft {
  id: string
  revision: number
  createdAt: string
  updatedAt: string
  content: InvoiceContent
  source?: SourceLink
  correctionOf?: string
  currencyReviewRequired: boolean
  /** The accepted proposal version this draft was made from. */
  proposalSource?: { proposalId: string; versionId: string }
  /** The recurring schedule that staged this human-reviewed draft (never auto-sent). */
  sourceScheduleId?: string
  /** The scheduled billing date (YYYY-MM-DD) this recurring draft covers. */
  scheduledForDate?: string
}
export interface IssuedVersion {
  id: string
  issuedAt: string
  content: InvoiceContent
  changeNote?: string
  /** The number this version printed, when a registered invoice was renumbered from this version on. */
  numberText?: string
  pdf?: { assetId: string; fileName: string; provenance: 'app-produced' }
}
export type PaymentMethod = 'sepa' | 'stripe' | 'wire' | 'card' | 'ach' | 'cash' | 'other'
/** A single immutable partial or full payment entry recorded against an issued invoice. */
export interface PaymentEntry {
  id: string
  invoiceId: string
  /** ISO date YYYY-MM-DD the funds arrived. */
  date: string
  /** Exact positive decimal string in the invoice's currency precision. */
  amount: string
  method: PaymentMethod
  reference?: string
  note?: string
  recordedAt: string
}
export interface CreditNoteLineItem {
  description: string
  quantity: number
  unitPrice: number
  taxPercent?: number
}
/** An audit-safe, immutable Credit Note linked to an issued invoice (sequential CN-... numbering). */
export interface CreditNote {
  id: string
  number: number
  /** Frozen sequential credit note label, e.g. CN-2026-001. */
  numberText: string
  originalInvoiceId: string
  /** The exact issued invoice version this credit note was issued against. */
  originalVersionId?: string
  originalInvoiceNumberText: string
  /** Frozen party snapshots at credit note issuance so later corrections never alter this document. */
  sender?: Party
  recipient?: Party
  issuedAt: string
  issueDate: string
  currency: string
  reason: string
  lineItems: CreditNoteLineItem[]
  subtotal: string
  tax: string
  total: string
  immutable: true
}
export interface CreditNoteSequence {
  nextNumber: number
  reservedNumbers: number[]
}
export type InvoiceLedgerStatus = 'issued' | 'partially_paid' | 'paid' | 'credited' | 'overpaid_guard'
export type RecurringCadence = 'monthly' | 'quarterly' | 'annual'
export type RecurringScheduleStatus = 'active' | 'paused'
/** A recurring invoice schedule that stages human-reviewed Draft Invoices only — never auto-issued or auto-sent. */
export interface RecurringSchedule {
  id: string
  title: string
  clientId?: string
  recipient: Party
  currency: string
  lineItems: LineItem[]
  cadence: RecurringCadence
  startDate: string
  nextRunDate: string
  termsDays: number | null
  notes: string
  paymentInstructions?: string
  paymentLinkUrl?: string
  status: RecurringScheduleStatus
  stagedDraftIds: string[]
  /** Persisted billing dates (YYYY-MM-DD) already staged by this schedule, independent of draft lifecycle. */
  stagedRunDates?: string[]
  lastStagedAt?: string
  lastRunDate?: string
  createdAt: string
  updatedAt: string
}
export interface HistoryEntry {
  id: string
  at: string
  kind: 'issued' | 'corrected' | 'reissued' | 'historical' | 'referenceChanged' | 'sent' | 'paid' | 'unmarked' | 'partialPayment' | 'credited'
  versionId?: string
  note?: string
}
/** Marks the person sets; never inferred. */
export interface InvoiceMarks { sentAt?: string; sentTo?: string; paidAt?: string; paidReference?: string; paidNote?: string }
export interface IssuedInvoice {
  id: string
  number: number
  /** The label the client saw, frozen at issue (the number through the pattern of the day). */
  numberText?: string
  marks?: InvoiceMarks
  /** Append-only ledger of recorded partial/full payments against this issued invoice. */
  payments?: PaymentEntry[]
  historical: boolean
  createdAt: string
  updatedAt: string
  currentVersionId: string
  versions: IssuedVersion[]
  history: HistoryEntry[]
  source?: SourceLink
  historicalPdf?: { assetId: string; provenance: 'unverified-historical-original' }
  /** Working notes; never printed. */
  notes?: InvoiceNote[]
  /** The agreements this invoice bills against (its client's documents are offered too). */
  documents?: LinkedDocument[]
}
export interface Sequence {
  verified: boolean
  /** How the counter is written, e.g. PS-{YYYY}-{NNN}; absent means the bare counter. */
  format?: { pattern: string }
  nextNumber: number
  reservedNumbers: number[]
  history: { at: string; from: number; to: number; kind: 'configured' | 'reserved' }[]
}
export interface RetainedAsset {
  id: string; name: string; mimeType: string; readable: boolean
  path?: string; sha256?: string; byteLength?: number
}
export interface RetainedDocument {
  id: string; htmlAssetId: string; pdfAssetId?: string; pageCount: number
}
export type FinalizationAction = { kind: 'issue' } | { kind: 'publishCorrection'; changeNote: string }
  | { kind: 'registerHistorical'; originalNumber: number; originalPdfAssetId?: string }
export interface PublicationReceipt {
  confirmationToken: string
  invoiceId: string
  versionId: string
  number: number
  numberText?: string
  issuedAt: string
  action: FinalizationAction
  total: string
  currency: string
}
/** Agreements: master services agreements, statements of work, change orders, NDAs and contractor agreements. */
export type AgreementKind = 'msa' | 'sow' | 'change-order' | 'nda' | 'contractor'
/** client: your business does the work and invoices; contractor: someone does work for your business and bills it. */
export type AgreementDirection = 'client' | 'contractor'
export type AgreementStatus = 'draft' | 'sent' | 'signed' | 'complete' | 'ended'
export interface AgreementSection { id: string; heading: string; body: string }
export interface AgreementMilestone {
  id: string
  label: string
  amount: number
  /** When it may be invoiced: on signature, when marked done, on acceptance, or a month of a retainer. */
  trigger: 'signature' | 'done' | 'acceptance' | 'period'
  /** A retainer month, YYYY-MM. */
  period?: string
  doneAt?: string
  /** The invoice draft made for it; the id carries over when the draft is issued. */
  invoiceId?: string
}
/** An invoice a contractor sent, checked against the agreement's rate and cap. */
export interface ContractorBill { id: string; reference: string; period: string; hours?: number; amount: number; receivedAt: string; paidAt?: string; path?: string; approvedOverCap?: boolean }
export interface AgreementFee { kind: 'fixed' | 'monthly' | 'hourly' | 'none'; amount?: number; rate?: number; cap?: number }
export interface Agreement {
  id: string
  kind: AgreementKind
  direction: AgreementDirection
  /** Given when it is sent for signature (or typed when registering one already signed). */
  numberText?: string
  title: string
  clientId?: string
  contractorId?: string
  /** The MSA a SOW sits under, or the agreement a change order amends. */
  parentId?: string
  status: AgreementStatus
  /** Registered: signed elsewhere and recorded here; its text is the signed file. */
  registered?: boolean
  sections: AgreementSection[]
  currency: string
  fee: AgreementFee
  paymentDays?: number
  startDate?: string
  endDate?: string
  milestones: AgreementMilestone[]
  /** Other invoices billed against it (linked by hand). */
  invoiceIds: string[]
  bills: ContractorBill[]
  signatures: { party: 'us' | 'them'; name: string; at: string }[]
  signedPdfPath?: string
  sentAt?: string
  signedAt?: string
  closedAt?: string
  documents?: LinkedDocument[]
  notes?: InvoiceNote[]
  history: { id: string; at: string; note: string }[]
  createdAt: string
  updatedAt: string
}
/**
 * A blank in a template. Filled ones come from the agreement's context (the
 * party, the agreement it sits under, the business); asked ones are answered
 * once when the template is used. In the wording a field is written {{key}}.
 */
export type TemplateFieldSource = 'party' | 'partyContact' | 'business' | 'parentTitle' | 'parentNumber' | 'parentDate' | 'paymentDays' | 'sequence' | 'today' | 'ask'
export interface TemplateField { key: string; label: string; source: TemplateFieldSource; type?: 'text' | 'number' | 'money' | 'date'; default?: string }
/** A reusable agreement: the person's wording with fields and [prompts], its fee shape and milestones as shares of the fee. */
export interface AgreementTemplate {
  id: string
  name: string
  description?: string
  kind: AgreementKind
  direction: AgreementDirection
  /** The title with fields, e.g. "Statement of Work #{{sequence}} — {{project}}". */
  title: string
  sections: { heading: string; body: string }[]
  fields: TemplateField[]
  /** fixed/monthly: the amount comes from an asked money field; hourly: rate and cap may be preset or asked. */
  fee: { kind: 'fixed' | 'monthly' | 'hourly' | 'none'; amountField?: string; rateField?: string; capField?: string }
  /** Percent of a fixed fee, adding up to 100. */
  milestones: { label: string; share: number; trigger: 'signature' | 'done' | 'acceptance' }[]
  /** Payment days: a number, or taken from the agreement it sits under (else the client), or the client's usual terms. */
  paymentDays?: number | 'parent' | 'client'
  isDefault?: boolean
  /** Where it came from, in words: "Made from SOW #1 with Example Training". */
  origin?: string
  createdAt: string
  updatedAt: string
}
/** Someone who does work for your business. */
export interface Contractor {
  id: string
  name: string
  contactName?: string
  email?: string
  address?: string
  taxIdentifier?: string
  currency?: string
  documents?: LinkedDocument[]
  updatedAt: string
}
/** What a kept document is for: the kind decides where it is offered (a client's rules beside their invoices, a tax note beside the business). */
export type LibraryKind = 'invoice-rules' | 'process' | 'template' | 'tax' | 'contract-terms' | 'reference'
/**
 * A document kept for invoicing: a client's invoice rules, a process note,
 * a template to follow, tax guidance. A copy is retained (an asset), its
 * text read once so the drawer can use it; it is never printed on an
 * invoice.
 */
export interface LibraryDocument {
  id: string
  title: string
  kind: LibraryKind
  /** The client it belongs to, when it is one client's. */
  clientId?: string
  /** The retained copy. */
  assetId: string
  fileName: string
  mimeType: string
  /** The document's words, as read when it was added (PDF text, a Word document's text, a text file as it is); empty when the file has no readable text. */
  text: string
  notes?: string
  addedAt: string
  updatedAt: string
}
/**
 * Proposals: an enquiry answered with an offer. Each offer is a version; a
 * version once offered keeps its content for good, edits after that make the
 * next draft version, and acceptance names the exact version accepted.
 */
export type ProposalStatus = 'draft' | 'offered' | 'accepted' | 'declined'
export interface ProposalCustomer {
  name: string
  address: string
  contactName?: string
  email?: string
  phone?: string
  taxIdentifier?: string
}
export interface ProposalItem { description: string; quantity: number | null; unitPrice: number | null }
export interface ProposalContent {
  title: string
  /** What was asked for, in the person's words; kept for the record, not printed on the offer. */
  enquiry: string
  /** When the enquiry came in, YYYY-MM-DD. */
  enquiryDate: string | null
  customer: ProposalCustomer
  /** The directory client the customer was copied from; editing the proposal never edits the client. */
  clientId?: string
  scope: string
  deliverables: string
  exclusions: string
  timing: string
  items: ProposalItem[]
  currency: string | null
  /** Payment terms in words, printed on the offer and carried into the invoice. */
  paymentTerms: string
  /** Days after the invoice date; sets the invoice's due date on conversion. */
  paymentTermsDays: number | null
}
export interface ProposalVersion {
  id: string
  /** 1, 2, 3… in the order the versions were made. */
  number: number
  status: ProposalStatus
  revision: number
  content: ProposalContent
  createdAt: string
  updatedAt: string
  /** The version this one was revised from. */
  basedOnVersionId?: string
  offeredAt?: string
  decidedAt?: string
}
export interface Proposal {
  id: string
  versions: ProposalVersion[]
  /** The exact offered version the customer accepted. */
  acceptedVersionId?: string
  /** The invoice made from the accepted version; a retry returns this same invoice. */
  conversion?: { versionId: string; invoiceId: string; at: string }
  history: { id: string; at: string; note: string; versionId?: string }[]
  createdAt: string
  updatedAt: string
}

export interface InvoiceStore {
  schemaVersion: 1
  business: Business
  template: Presentation
  clients: Record<string, Client>
  drafts: Record<string, Draft>
  invoices: Record<string, IssuedInvoice>
  sequence: Sequence
  assets: Record<string, RetainedAsset>
  documents?: Record<string, RetainedDocument>
  publications?: Record<string, PublicationReceipt>
  agreements?: Record<string, Agreement>
  contractors?: Record<string, Contractor>
  templates?: Record<string, AgreementTemplate>
  /** Documents kept for invoicing (not the rendered-invoice cache, which is `documents`). */
  library?: Record<string, LibraryDocument>
  /** Offers made in answer to enquiries; kept apart from invoices until one is explicitly converted. */
  proposals?: Record<string, Proposal>
  /** Immutable Credit Notes referencing issued invoices (sequential CN-... numbering). */
  creditNotes?: Record<string, CreditNote>
  /** Monotonic counter for sequential Credit Note numbering. */
  creditNoteSequence?: CreditNoteSequence
  /** Recurring billing schedules that stage human-reviewed drafts only (never auto-sent). */
  recurringSchedules?: Record<string, RecurringSchedule>
  /** Superseded by templates; kept so older workspaces still load. */
  agreementTemplates?: Partial<Record<AgreementKind, { heading: string; body: string }[]>>
}
export interface Diagnostic { field: string; message: string }
export interface ArchiveQuery {
  query?: string; status?: 'all' | 'draft' | 'issued' | 'open' | 'sent' | 'overdue' | 'partially_paid' | 'paid' | 'credited'; clientId?: string; historicalOnly?: boolean
  sortBy?: 'updatedAt' | 'invoiceDate' | 'number' | 'client'
  sortDirection?: 'ascending' | 'descending'; cursor?: string; limit?: number
}
export interface ClientQuery { query?: string; clientId?: string; cursor?: string; limit?: number }
export type DefaultSource = 'businessIdentity' | 'paymentInstructions' | 'template' | 'client'
export interface NavigationPreferences {
  destination: 'invoices' | 'recurring' | 'proposals' | 'agreements' | 'clients' | 'contractors' | 'library' | 'business'
  archive: ArchiveQuery
  selectedInvoiceId: string | null
  selectedClientId?: string | null
  selectedAgreementId?: string | null
  selectedLibraryId?: string | null
  selectedContractorId?: string | null
  selectedProposalId?: string | null
  selectedScheduleId?: string | null
  scrollTop: number
}
