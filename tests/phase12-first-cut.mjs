import assert from 'node:assert/strict'
import { readFile, readdir, writeFile, mkdtemp, mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import ts from 'typescript'

/**
 * Phase 12 Track A First Cut tests:
 *  1. Recurring Draft Schedules (monthly/quarterly/annual + month-end/leap-day edge cases + never auto-sending)
 *  2. Audit-Safe Credit Notes & Partial Payments (cent-exact BigInt math, status transitions, immutability, moneyShare)
 *  3. Pure-JS SVG QR Code (ISO/IEC 18004 ECC-M), EPC069-12 SEPA payload + IBAN mod-97 validation, HTTPS payment link sanitization
 */
const dir = await mkdtemp(join(tmpdir(), 'invoice-phase12-'))
try {
  await writeFile(join(dir, 'package.json'), '{"type":"module"}')
  const fontCss = await readFile('src/lib/invoices/fonts/embedded.css', 'utf8')
  const transpile = (source, name) => {
    const patched = name === 'presentation.ts'
      ? source.replace("import fontCss from './fonts/embedded.css?raw'", `const fontCss = ${JSON.stringify(fontCss)}`)
      : source
    return ts.transpileModule(patched, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } })
      .outputText
      .replace(/(from\s+['"])(\.[^'"]+)(['"])/g, '$1$2.js$3')
  }
  await mkdir(join(dir, 'src/lib/invoices'), { recursive: true })
  await mkdir(join(dir, 'src/bridge'), { recursive: true })
  for (const file of await readdir('src/lib/invoices')) {
    if (!file.endsWith('.ts') || file === 'workspace.ts') continue
    await writeFile(join(dir, 'src/lib/invoices', file.replace(/\.ts$/, '.js')), transpile(await readFile(`src/lib/invoices/${file}`, 'utf8'), file))
  }
  await writeFile(
    join(dir, 'src/bridge/invoiceStorageCapabilities.js'),
    transpile(await readFile('src/bridge/invoiceStorageCapabilities.ts', 'utf8'), 'invoiceStorageCapabilities.ts'),
  )

  const load = name => import(pathToFileURL(join(dir, `src/lib/invoices/${name}.js`)).href)
  const { emptyStore } = await load('defaults')
  const { parseStore, assertForwardTransition } = await load('parse')
  const { advanceScheduleDate, previewUpcomingDates, saveRecurringSchedule, updateRecurringSchedule, toggleRecurringSchedule, deleteRecurringSchedule, stageDueDrafts, scheduleDueState } = await load('recurring')
  const { calculateInvoiceBalance, issueCreditNote, recordPartialPayment, invoiceCreditNotes, creditNoteHtml } = await load('ledger')
  const { encodeQrMatrix, renderQrSvg } = await load('qrCode')
  const { validateIban, validateBic, buildEpcSepaPayload, buildInvoiceSepaQr } = await load('epcSepa')
  const { validatePaymentLinkUrl, buildPaymentLinkQr } = await load('paymentLinks')
  const { invoiceHtml } = await load('presentation')
  const { invoicingShare } = await load('moneyShare')
  const { applyDefaults, createDraft, updateBusiness } = await load('updates')

  // ---------------------------------------------------------------------------
  // 1. Recurring Draft Schedules (Human-Reviewed Drafts ONLY — NEVER Auto-Sent)
  // ---------------------------------------------------------------------------
  // Month-end preservation across non-leap and leap years:
  assert.equal(advanceScheduleDate('2026-01-31', 'monthly', 31), '2026-02-28')
  assert.equal(advanceScheduleDate('2026-02-28', 'monthly', 31), '2026-03-31')
  assert.equal(advanceScheduleDate('2026-03-31', 'monthly', 31), '2026-04-30')
  assert.equal(advanceScheduleDate('2026-04-30', 'monthly', 31), '2026-05-31')
  assert.equal(advanceScheduleDate('2028-01-31', 'monthly', 31), '2028-02-29')
  assert.equal(advanceScheduleDate('2028-02-29', 'monthly', 31), '2028-03-31')
  // Quarterly month-end edge cases:
  assert.equal(advanceScheduleDate('2026-01-31', 'quarterly', 31), '2026-04-30')
  assert.equal(advanceScheduleDate('2026-04-30', 'quarterly', 31), '2026-07-31')
  assert.equal(advanceScheduleDate('2026-07-31', 'quarterly', 31), '2026-10-31')
  assert.equal(advanceScheduleDate('2026-10-31', 'quarterly', 31), '2027-01-31')
  // Annual leap-day edge case:
  assert.equal(advanceScheduleDate('2024-02-29', 'annual', 29), '2025-02-28')
  assert.equal(advanceScheduleDate('2027-02-28', 'annual', 29), '2028-02-29')

  assert.deepEqual(
    previewUpcomingDates({ startDate: '2026-01-31', nextRunDate: '2026-01-31', cadence: 'monthly' }, 4),
    ['2026-01-31', '2026-02-28', '2026-03-31', '2026-04-30'],
  )

  let store = emptyStore()
  store.business = {
    name: 'Pure Science GmbH',
    address: 'Torstrasse 100\n10119 Berlin',
    defaultPaymentInstructions: 'SEPA transfer within 14 days.',
    defaultTermsDays: 14,
    sepaIban: 'DE89370400440532013000',
    sepaBic: 'COBADEFFXXX',
    defaultPaymentLinkUrl: 'https://buy.stripe.com/test_purescience',
  }
  store.sequence = { verified: true, nextNumber: 10, reservedNumbers: [9], history: [], format: { pattern: 'INV-{YYYY}-{NNN}' } }

  // Save monthly, quarterly, and paused annual schedules
  const mSaved = saveRecurringSchedule(store, {
    id: 'sched-monthly',
    title: 'Nordic Bio Retainer',
    recipient: { name: 'Nordic Bio AB', address: 'Sveavagen 12\nStockholm' },
    currency: 'EUR',
    lineItems: [{ description: 'Advisory retainer', quantity: 1, unitPrice: 2500, taxPercent: 0 }],
    cadence: 'monthly',
    startDate: '2026-01-31',
    nextRunDate: '2026-01-31',
    termsDays: 14,
    notes: 'Monthly retainer',
  }, '2026-01-15T08:00:00Z')
  store = mSaved.store

  const qSaved = saveRecurringSchedule(store, {
    id: 'sched-quarterly',
    title: 'Helios Quarterly Platform',
    recipient: { name: 'Helios Labs', address: '42 Research Park\nZurich' },
    currency: 'EUR',
    lineItems: [{ description: 'Quarterly license', quantity: 1, unitPrice: 6000, taxPercent: 0 }],
    cadence: 'quarterly',
    startDate: '2026-01-31',
    nextRunDate: '2026-01-31',
    termsDays: 30,
    notes: '',
  }, '2026-01-15T08:00:00Z')
  store = qSaved.store

  const aSaved = saveRecurringSchedule(store, {
    id: 'sched-annual',
    title: 'Paused Annual Support',
    recipient: { name: 'Atlas Media', address: '10 Fleet St\nLondon' },
    currency: 'GBP',
    lineItems: [{ description: 'Annual SLA', quantity: 1, unitPrice: 12000, taxPercent: 0 }],
    cadence: 'annual',
    startDate: '2026-01-01',
    nextRunDate: '2026-01-01',
    termsDays: 30,
    notes: '',
    status: 'paused',
  }, '2026-01-15T08:00:00Z')
  store = aSaved.store

  // Reject unsafe paymentLinkUrl on recurring schedule
  assert.throws(() => saveRecurringSchedule(store, {
    title: 'Bad link',
    recipient: { name: 'X', address: 'Y' },
    currency: 'EUR',
    lineItems: [{ description: 'Item', quantity: 1, unitPrice: 10 }],
    cadence: 'monthly',
    startDate: '2026-01-01',
    termsDays: 14,
    paymentLinkUrl: 'javascript:alert(1)',
  }), /blocked/i)

  assert.equal(scheduleDueState(store.recurringSchedules['sched-monthly'], '2026-01-31').dueToday, true)
  assert.equal(scheduleDueState(store.recurringSchedules['sched-monthly'], '2026-02-03').overdueDays, 3)
  assert.equal(scheduleDueState(store.recurringSchedules['sched-annual'], '2026-02-03').due, false)

  // Stage due drafts on 2026-01-31: ONLY monthly + quarterly stage; paused annual does NOT; NO invoices auto-issued!
  const seqBefore = structuredClone(store.sequence)
  const staged1 = stageDueDrafts(store, { today: '2026-01-31', now: '2026-01-31T09:00:00Z' })
  store = parseStore(staged1.store)
  assert.equal(staged1.stagedDrafts.length, 2)
  assert.equal(Object.keys(store.invoices).length, 0, 'recurring scheduler must NEVER auto-finalize or auto-issue invoices')
  assert.deepEqual(store.sequence, seqBefore, 'recurring scheduler must NEVER reserve sequence numbers')
  assert.equal(store.recurringSchedules['sched-monthly'].nextRunDate, '2026-02-28')
  assert.equal(store.recurringSchedules['sched-quarterly'].nextRunDate, '2026-04-30')
  assert.equal(store.recurringSchedules['sched-annual'].stagedDraftIds.length, 0)
  const monthlyDraft1 = staged1.stagedDrafts.find(d => d.sourceScheduleId === 'sched-monthly')
  assert.ok(monthlyDraft1)
  assert.equal(monthlyDraft1.scheduledForDate, '2026-01-31')
  assert.equal(monthlyDraft1.content.dueDate, '2026-02-14')
  assert.equal(monthlyDraft1.content.sepaIban, 'DE89370400440532013000')
  assert.equal(monthlyDraft1.content.paymentLinkUrl, 'https://buy.stripe.com/test_purescience')

  // Running again on the same day stages 0 drafts (idempotent)
  const stagedRepeat = stageDueDrafts(store, { today: '2026-01-31', now: '2026-01-31T10:00:00Z' })
  assert.equal(stagedRepeat.stagedDrafts.length, 0)

  // Next month (Feb 28): monthly stages again and advances to Mar 31 (anchor day 31 preserved!)
  const staged2 = stageDueDrafts(store, { today: '2026-02-28', now: '2026-02-28T09:00:00Z' })
  store = parseStore(staged2.store)
  assert.equal(staged2.stagedDrafts.length, 1)
  assert.equal(staged2.stagedDrafts[0].scheduledForDate, '2026-02-28')
  assert.equal(store.recurringSchedules['sched-monthly'].nextRunDate, '2026-03-31')

  // Toggle pause / resume, partial update preserving concurrent nextRunDate, explicit clears, expectedRuns guard, deleted schedule guard & restage guard
  const patchedSched = updateRecurringSchedule(store, 'sched-monthly', { notes: 'Updated note only', paymentLinkUrl: null }, '2026-03-01T00:00:00Z')
  assert.equal(patchedSched.schedule.nextRunDate, '2026-03-31', 'partial patch must preserve advanced nextRunDate')
  assert.equal(patchedSched.schedule.paymentLinkUrl, undefined, 'explicit null must clear paymentLinkUrl')
  store = patchedSched.store

  // Concurrency guard: expectedRuns skips a schedule whose nextRunDate already advanced in another copy
  const staleRunAttempt = stageDueDrafts(store, {
    today: '2026-04-01',
    now: '2026-04-01T09:00:00Z',
    expectedRuns: [{ scheduleId: 'sched-monthly', runDate: '2026-02-28' }],
  })
  assert.equal(staleRunAttempt.stagedDrafts.length, 0, 'expectedRuns must skip schedules already advanced by another copy')

  // Setting nextRunDate back to an already-staged date after its draft was removed must NOT restage duplicate
  const withoutDraft = { ...store, drafts: {} }
  const rewound = updateRecurringSchedule(withoutDraft, 'sched-monthly', { nextRunDate: '2026-01-31' }, '2026-03-01T00:01:00Z').store
  const restageAttempt = stageDueDrafts(rewound, { scheduleId: 'sched-monthly', today: '2026-01-31', now: '2026-03-01T00:02:00Z' })
  assert.equal(restageAttempt.stagedDrafts.length, 0, 'previously staged run date must not restage after draft removal/issuance')

  store = toggleRecurringSchedule(store, 'sched-monthly', 'paused', '2026-03-01T00:00:00Z').store
  assert.equal(stageDueDrafts(store, { today: '2026-03-31', now: '2026-03-31T09:00:00Z' }).stagedDrafts.length, 0)
  store = deleteRecurringSchedule(store, 'sched-annual')
  assert.equal(store.recurringSchedules['sched-annual'], undefined)
  assert.throws(() => updateRecurringSchedule(store, 'sched-annual', { title: 'Zombie' }), /deleted in another window/i)
  store = parseStore(store)

  // ---------------------------------------------------------------------------
  // 2. Audit-Safe Credit Notes & Partial Payments (Cent-Exact Math & Immutability)
  // ---------------------------------------------------------------------------
  const issuedContent = {
    sender: { name: 'Pure Science GmbH', address: 'Torstrasse 100\n10119 Berlin' },
    recipient: { name: 'Nordic Bio AB', address: 'Sveavagen 12\nStockholm' },
    invoiceDate: '2026-10-01',
    dueDate: '2026-10-15',
    termsDays: 14,
    reference: 'SOW-2026-01',
    currency: 'EUR',
    lineItems: [
      { description: 'Research sprint', quantity: 1, unitPrice: 1000.10, taxPercent: 0 },
      { description: 'Data audit', quantity: 1, unitPrice: 234.46, taxPercent: 0 },
    ],
    notes: 'Thank you for your business.',
    paymentInstructions: 'Wire or scan SEPA QR.',
    sepaIban: 'DE89 3704 0044 0532 0130 00',
    sepaBic: 'COBADEFFXXX',
    paymentLinkUrl: 'https://buy.stripe.com/test_inv9',
    presentation: store.template,
  }
  const issuedInvoice = {
    id: 'inv-9',
    number: 9,
    numberText: 'INV-2026-009',
    historical: false,
    createdAt: '2026-10-01T10:00:00Z',
    updatedAt: '2026-10-01T10:00:00Z',
    currentVersionId: 'v1',
    versions: [{ id: 'v1', issuedAt: '2026-10-01T10:00:00Z', content: issuedContent }],
    history: [{ id: 'h1', at: '2026-10-01T10:00:00Z', kind: 'issued', versionId: 'v1' }],
  }
  store = parseStore({ ...store, invoices: { 'inv-9': issuedInvoice } })
  const frozenVersions = structuredClone(store.invoices['inv-9'].versions)

  // Initial balance: 1000.10 + 234.46 = 1234.56 (exact cent math!)
  let bal = calculateInvoiceBalance(store.invoices['inv-9'], invoiceCreditNotes(store, 'inv-9'))
  assert.equal(bal.originalTotal, '1234.56')
  assert.equal(bal.balanceDue, '1234.56')
  assert.equal(bal.ledgerStatus, 'issued')

  // Partial payment #1: SEPA 400.10
  const pmt1 = recordPartialPayment(store, {
    invoiceId: 'inv-9',
    amount: '400.10',
    date: '2026-10-05',
    method: 'sepa',
    reference: 'E2E-SEPA-001',
    note: 'Installment 1',
  }, '2026-10-05T12:00:00Z')
  store = parseStore(pmt1.store)
  assert.equal(pmt1.balance.paidTotal, '400.10')
  assert.equal(pmt1.balance.balanceDue, '834.46')
  assert.equal(pmt1.balance.ledgerStatus, 'partially_paid')
  assert.deepEqual(store.invoices['inv-9'].versions, frozenVersions, 'partial payment must NEVER mutate issued invoice versions')

  // Reject future payment date, stale currency/version, and overpayment guard
  assert.throws(() => recordPartialPayment(store, {
    invoiceId: 'inv-9',
    amount: '10.00',
    date: '2026-10-10',
    method: 'wire',
  }, '2026-10-06T12:00:00Z'), /future/i)
  assert.throws(() => recordPartialPayment(store, {
    invoiceId: 'inv-9',
    amount: '10.00',
    date: '2026-10-06',
    method: 'wire',
    expectedCurrency: 'USD',
  }, '2026-10-06T12:00:00Z'), /currency changed/i)
  assert.throws(() => recordPartialPayment(store, {
    invoiceId: 'inv-9',
    amount: '10.00',
    date: '2026-10-06',
    method: 'wire',
    expectedVersionId: 'stale-version',
  }, '2026-10-06T12:00:00Z'), /correction was published/i)
  assert.throws(() => recordPartialPayment(store, {
    invoiceId: 'inv-9',
    amount: '834.47',
    date: '2026-10-06',
    method: 'stripe',
  }, '2026-10-06T12:00:00Z'), /Overpayment guard/i)

  // Linked Credit Note #1: CN-2026-001 for 234.46 (immutable)
  const cn1 = issueCreditNote(store, {
    originalInvoiceId: 'inv-9',
    reason: 'Data audit waived per addendum',
    issueDate: '2026-10-06',
    lineItems: [{ description: 'Data audit credit', quantity: 1, unitPrice: 234.46 }],
  }, '2026-10-06T14:00:00Z')
  store = parseStore(cn1.store)
  assert.equal(cn1.creditNote.numberText, 'CN-2026-001')
  assert.equal(cn1.creditNote.immutable, true)
  assert.equal(cn1.balance.creditedTotal, '234.46')
  assert.equal(cn1.balance.paidTotal, '400.10')
  assert.equal(cn1.balance.balanceDue, '600.00')
  assert.equal(cn1.balance.remainingCreditable, '1000.10')
  assert.equal(cn1.balance.ledgerStatus, 'partially_paid')
  assert.deepEqual(store.invoices['inv-9'].versions, frozenVersions, 'credit note must NEVER mutate issued invoice versions')

  // Reject credit note exceeding remaining creditable amount
  assert.throws(() => issueCreditNote(store, {
    originalInvoiceId: 'inv-9',
    reason: 'Too much',
    issueDate: '2026-10-06',
    lineItems: [{ description: 'Overcredit', quantity: 1, unitPrice: 1000.11 }],
  }, '2026-10-06T15:00:00Z'), /exceeds the remaining creditable amount/i)

  // Check moneyShare reflects exact remaining balance (600.00) while partially paid!
  const midShare = invoicingShare(store, new Date('2026-10-07T09:00:00Z'))
  assert.equal(midShare.owedToUs.length, 1)
  assert.equal(midShare.owedToUs[0].amount, 600)

  // Partial payment #2: Stripe 600.00 settles remaining balance cleanly -> status = 'paid'
  const pmt2 = recordPartialPayment(store, {
    invoiceId: 'inv-9',
    amount: '600.00',
    date: '2026-10-08',
    method: 'stripe',
    reference: 'ch_3Qxyz',
  }, '2026-10-08T10:00:00Z')
  store = parseStore(pmt2.store)
  assert.equal(pmt2.balance.paidTotal, '1000.10')
  assert.equal(pmt2.balance.creditedTotal, '234.46')
  assert.equal(pmt2.balance.balanceDue, '0.00')
  assert.equal(pmt2.balance.ledgerStatus, 'paid')

  // Settled moneyShare reports actual cash collected (1000.10) in paid[], nothing in owedToUs[]
  const settledShare = invoicingShare(store, new Date('2026-10-09T09:00:00Z'))
  assert.equal(settledShare.owedToUs.length, 0)
  assert.equal(settledShare.paid.length, 1)
  assert.equal(settledShare.paid[0].amount, 1000.1)

  // Immutability enforcement in assertForwardTransition:
  // 1) Cannot modify or delete an issued credit note
  const mutatedCn = structuredClone(store)
  mutatedCn.creditNotes[cn1.creditNote.id].reason = 'Tampered'
  assert.throws(() => assertForwardTransition(store, mutatedCn), /credit notes are immutable/i)
  const deletedCn = structuredClone(store)
  delete deletedCn.creditNotes[cn1.creditNote.id]
  assert.throws(() => assertForwardTransition(store, deletedCn), /credit notes are immutable/i)
  // 2) Cannot modify or delete recorded partial payments
  const mutatedPmt = structuredClone(store)
  mutatedPmt.invoices['inv-9'].payments[0].amount = '1.00'
  assert.throws(() => assertForwardTransition(store, mutatedPmt), /immutable/i)
  const deletedPmt = structuredClone(store)
  deletedPmt.invoices['inv-9'].payments.pop()
  assert.throws(() => assertForwardTransition(store, deletedPmt), /immutable/i)

  // Full credit note scenario -> status = 'credited', sequential number CN-2026-002
  const inv10 = {
    ...structuredClone(issuedInvoice),
    id: 'inv-10',
    number: 10,
    numberText: 'INV-2026-010',
    versions: [{ id: 'v10', issuedAt: '2026-10-10T10:00:00Z', content: { ...issuedContent, lineItems: [{ description: 'Cancelled workshop', quantity: 1, unitPrice: 500 }] } }],
    currentVersionId: 'v10',
  }
  store = parseStore({
    ...store,
    sequence: { ...store.sequence, nextNumber: 11, reservedNumbers: [9, 10] },
    invoices: { ...store.invoices, 'inv-10': inv10 },
  })
  const cnFull = issueCreditNote(store, {
    originalInvoiceId: 'inv-10',
    reason: 'Workshop cancelled before delivery',
    issueDate: '2026-10-11',
    lineItems: [{ description: 'Full cancellation credit', quantity: 1, unitPrice: 500 }],
  }, '2026-10-11T09:00:00Z')
  store = parseStore(cnFull.store)
  assert.equal(cnFull.creditNote.numberText, 'CN-2026-002')
  assert.equal(cnFull.balance.balanceDue, '0.00')
  assert.equal(cnFull.balance.ledgerStatus, 'credited')
  const cnHtml = creditNoteHtml(cnFull.creditNote, store.invoices['inv-10'])
  assert.match(cnHtml, /CN-2026-002/)
  assert.match(cnHtml, /INV-2026-010/)
  assert.match(cnHtml, /Workshop cancelled before delivery/)

  // Overpaid guard status when a credit note reduces net below already-collected cash
  const cnRefund = issueCreditNote(store, {
    originalInvoiceId: 'inv-9',
    reason: 'Post-payment goodwill rebate',
    issueDate: '2026-10-12',
    lineItems: [{ description: 'Goodwill rebate', quantity: 1, unitPrice: 50 }],
  }, '2026-10-12T09:00:00Z')
  assert.equal(cnRefund.creditNote.numberText, 'CN-2026-003')
  assert.equal(cnRefund.balance.ledgerStatus, 'overpaid_guard')
  assert.equal(cnRefund.balance.overpaidAmount, '50.00')
  assert.equal(cnRefund.balance.signedBalance, '-50.00')
  assert.equal(cnRefund.balance.balanceDue, '0.00')

  // Legacy Paid mark preserved when a credit note is subsequently issued (moves to overpaid_guard, not reopened as owed)
  const legacyPaidInv = {
    ...structuredClone(issuedInvoice),
    id: 'inv-legacy-paid',
    number: 11,
    numberText: 'INV-2026-011',
    marks: { paidAt: '2026-10-05', paidReference: 'LEGACY-WIRE' },
    versions: [{ id: 'v11', issuedAt: '2026-10-01T10:00:00Z', content: { ...issuedContent, lineItems: [{ description: 'Work', quantity: 1, unitPrice: 100 }] } }],
    currentVersionId: 'v11',
  }
  const legacyStore = parseStore({
    ...store,
    sequence: { ...store.sequence, nextNumber: 12, reservedNumbers: [9, 10, 11] },
    invoices: { ...store.invoices, 'inv-legacy-paid': legacyPaidInv },
  })
  const legacyCredit = issueCreditNote(legacyStore, {
    originalInvoiceId: 'inv-legacy-paid',
    reason: 'Post-settlement adjustment',
    issueDate: '2026-10-12',
    lineItems: [{ description: 'Adjustment', quantity: 1, unitPrice: 20 }],
  }, '2026-10-12T10:00:00Z')
  assert.equal(legacyCredit.balance.paidTotal, '100.00')
  assert.equal(legacyCredit.balance.creditedTotal, '20.00')
  assert.equal(legacyCredit.balance.ledgerStatus, 'overpaid_guard')
  assert.equal(legacyCredit.balance.overpaidAmount, '20.00')

  // Credit note freezes parties at issuance even if a later correction updates the recipient on the invoice
  const mutatedRecipientInv = {
    ...legacyCredit.store.invoices['inv-legacy-paid'],
    versions: [
      ...legacyCredit.store.invoices['inv-legacy-paid'].versions,
      {
        id: 'v11-corr',
        issuedAt: '2026-10-15T10:00:00Z',
        content: { ...legacyPaidInv.versions[0].content, recipient: { name: 'Renamed Corp', address: 'New Street' } },
      },
    ],
    currentVersionId: 'v11-corr',
  }
  const frozenCnHtml = creditNoteHtml(legacyCredit.creditNote, mutatedRecipientInv)
  assert.match(frozenCnHtml, /Nordic Bio AB/)
  assert.doesNotMatch(frozenCnHtml, /Renamed Corp/)

  // Applying payment defaults clears retired SEPA IBAN / payment link fields on older drafts
  let defStore = createDraft(store, undefined, undefined, 'd-defaults', '2026-10-01T10:00:00Z', '2026-10-01')
  assert.equal(defStore.drafts['d-defaults'].content.sepaIban, 'DE89370400440532013000')
  defStore = updateBusiness(defStore, { sepaIban: '', defaultPaymentLinkUrl: '' })
  defStore = applyDefaults(defStore, 'd-defaults', ['paymentInstructions'])
  assert.equal(defStore.drafts['d-defaults'].content.sepaIban, undefined)
  assert.equal(defStore.drafts['d-defaults'].content.paymentLinkUrl, undefined)

  // ---------------------------------------------------------------------------
  // 3. Pure-JS SVG QR Code, EPC069-12 SEPA Payload, IBAN Mod-97 & Payment Links
  // ---------------------------------------------------------------------------
  // Valid IBANs (ISO 13616 + Mod-97-10)
  for (const good of ['DE89 3704 0044 0532 0130 00', 'NL91 ABNA 0417 1643 00', 'FR76 3000 6000 0112 3456 7890 189', 'GB29 NWBK 6016 1331 9268 19']) {
    const check = validateIban(good)
    assert.equal(check.valid, true, `Expected valid IBAN: ${good}`)
  }
  // Invalid IBANs -> actionable fixHint
  for (const bad of ['', 'DE89370400440532013001', 'DE89370400', 'NOT-AN-IBAN']) {
    const check = validateIban(bad)
    assert.equal(check.valid, false, `Expected invalid IBAN: ${bad}`)
    assert.ok(check.fixHint && check.fixHint.length > 10, 'Invalid IBAN must return an actionable fix hint')
  }
  assert.equal(validateBic('COBADEFFXXX').valid, true)
  assert.equal(validateBic('').valid, true)
  assert.equal(validateBic('BADBIC').valid, false)

  // Exact EPC069-12 v002 payload format
  const epc = buildEpcSepaPayload({
    bic: 'COBADEFFXXX',
    beneficiaryName: 'Pure Science GmbH',
    iban: 'DE89 3704 0044 0532 0130 00',
    amount: '1234.56',
    currency: 'EUR',
    structuredReference: '',
    remittance: 'Invoice INV-2026-009',
  })
  assert.equal(epc.ok, true)
  assert.equal(
    epc.payload,
    'BCD\n002\n1\nSCT\nCOBADEFFXXX\nPure Science GmbH\nDE89370400440532013000\nEUR1234.56\n\n\nInvoice INV-2026-009',
  )
  assert.equal(epc.payload.split('\n').length, 11)

  // Missing/invalid IBAN on EUR invoice returns actionable error + applicable=true
  const badSepaQr = buildInvoiceSepaQr({ ...issuedContent, sepaIban: 'DE89370400440532013001' }, 'INV-2026-009')
  assert.equal(badSepaQr.ok, false)
  assert.equal(badSepaQr.applicable, true)
  assert.match(badSepaQr.error, /mod-97/i)
  assert.ok(badSepaQr.fixHint.length > 10)

  // Pure-JS SVG QR matrix verification (finder patterns, timing patterns, dark module, ECC-M capacity)
  const matrix = encodeQrMatrix(epc.payload)
  assert.equal(matrix.size, 17 + 4 * matrix.version)
  // Top-left, top-right, bottom-left 7x7 finder outer border & 3x3 center
  for (const [top, left] of [[0, 0], [0, matrix.size - 7], [matrix.size - 7, 0]]) {
    for (let i = 0; i < 7; i++) {
      assert.equal(matrix.modules[top][left + i], true)
      assert.equal(matrix.modules[top + 6][left + i], true)
      assert.equal(matrix.modules[top + i][left], true)
      assert.equal(matrix.modules[top + i][left + 6], true)
    }
    assert.equal(matrix.modules[top + 3][left + 3], true)
  }
  // Dark module at (4 * version + 9, 8)
  assert.equal(matrix.modules[4 * matrix.version + 9][8], true)
  // Timing pattern alternates
  assert.equal(matrix.modules[6][8], true)
  assert.equal(matrix.modules[6][9], false)
  // Version 7+ (e.g. 110-byte payload) MUST draw alignment patterns centered on timing lines (6, 22) and (22, 6)!
  const v7Matrix = encodeQrMatrix('https://buy.stripe.com/test_' + 'x'.repeat(85))
  assert.equal(v7Matrix.version, 7)
  for (const [cr, cc] of [[6, 22], [22, 6], [22, 22], [22, 38], [38, 22], [38, 38]]) {
    assert.equal(v7Matrix.modules[cr][cc], true, `alignment center (${cr},${cc}) must be dark`)
    assert.equal(v7Matrix.modules[cr - 1][cc - 1], false, `alignment inner ring (${cr - 1},${cc - 1}) must be light`)
    assert.equal(v7Matrix.modules[cr - 2][cc - 2], true, `alignment outer ring (${cr - 2},${cc - 2}) must be dark`)
  }
  // Long 320-byte payload (near EPC069-12 331-byte max) encodes cleanly at Version <= 15
  const longQr = renderQrSvg('BCD\n002\n1\nSCT\nCOBADEFFXXX\n' + 'A'.repeat(60) + '\nDE89370400440532013000\nEUR9999.99\n\n\n' + 'R'.repeat(130))
  assert.match(longQr, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/)
  assert.match(longQr, /<path fill="#111111" d="M/)
  assert.doesNotMatch(longQr, /https?:\/\/.*qr/i, 'QR generator must be 100% offline with zero external image APIs')

  // Extra-long (>412 byte) valid HTTPS URL falls back gracefully to clickable link with null QR
  const hugeUrl = 'https://checkout.stripe.com/c/pay/' + 'a'.repeat(450)
  const hugeQr = buildPaymentLinkQr(hugeUrl)
  assert.equal(hugeQr.validation.valid, true)
  assert.equal(hugeQr.validation.url, hugeUrl)
  assert.equal(hugeQr.svg, null)

  // Payment Link URL Sanitization
  const stripeLink = validatePaymentLinkUrl('https://buy.stripe.com/test_abc123')
  assert.equal(stripeLink.valid, true)
  assert.equal(stripeLink.provider, 'stripe')
  assert.equal(stripeLink.label, 'Pay Online with Stripe')

  const hostedLink = validatePaymentLinkUrl('https://pay.example.org/invoices/9')
  assert.equal(hostedLink.valid, true)
  assert.equal(hostedLink.provider, 'hosted')
  assert.equal(hostedLink.label, 'Pay Online')

  for (const unsafe of [
    'javascript:alert(1)',
    'JAVASCRIPT:void(0)',
    'data:text/html,<script>alert(1)</script>',
    'http://buy.stripe.com/insecure',
    'file:///etc/passwd',
    'vbscript:msgbox(1)',
    'https://user:pass@buy.stripe.com/test',
    'https://buy.stripe.com/has space',
    'not a url',
  ]) {
    const res = validatePaymentLinkUrl(unsafe)
    assert.equal(res.valid, false, `Unsafe URL must be rejected: ${unsafe}`)
    assert.equal(res.url, null)
  }
  assert.equal(buildPaymentLinkQr('javascript:alert(1)').svg, null)
  assert.match(buildPaymentLinkQr('https://buy.stripe.com/test_abc123').svg, /^<svg /)

  // invoiceHtml embeds inline EPC-SEPA SVG QR and Stripe Pay Online link on full-balance invoice
  const htmlFullBalance = invoiceHtml(issuedContent, 'INV-2026-009')
  assert.match(htmlFullBalance, /SEPA Credit Transfer \(EPC QR\)/)
  assert.match(htmlFullBalance, /<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/)
  assert.match(htmlFullBalance, /Pay Online with Stripe/)
  assert.match(htmlFullBalance, /href="https:\/\/buy\.stripe\.com\/test_inv9"/)

  // Once a partial payment reduces the balance, invoiceHtml keeps the updated SEPA QR + audit trail and hides the fixed-amount link
  const htmlPartial = invoiceHtml(issuedContent, 'INV-2026-009', undefined, pmt1.balance)
  assert.match(htmlPartial, /SEPA Credit Transfer \(EPC QR\)/)
  assert.match(htmlPartial, /EUR834\.46/)
  assert.match(htmlPartial, /Account Statement &amp; Audit Trail/)
  assert.match(htmlPartial, /E2E-SEPA-001/)
  assert.doesNotMatch(htmlPartial, /href="https:\/\/buy\.stripe\.com\/test_inv9"/)

  const htmlUnsafeBlocked = invoiceHtml({ ...issuedContent, paymentLinkUrl: 'javascript:alert(1)' }, 'INV-2026-009')
  assert.doesNotMatch(htmlUnsafeBlocked, /javascript:/i)

  console.log('Phase 12 First Cut: recurring draft schedules (monthly/quarterly/annual + month-end/leap-day + never auto-sent), audit-safe credit notes & partial payments (cent-exact BigInt math, immutability, moneyShare), pure-JS SVG EPC069-12 SEPA QR + IBAN mod-97, and HTTPS payment link sanitization passed.')
} finally {
  await rm(dir, { recursive: true, force: true })
}
