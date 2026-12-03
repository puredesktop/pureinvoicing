import { useEffect, useRef, useState } from 'react'
import { localToday } from '../../lib/invoices/defaults'
import { formatMoney } from '../../lib/invoices/money'
import { currencyPrecision } from '../../lib/invoices/calculations'
import { minorToMoney, moneyToMinor, PAYMENT_METHODS, type RecordPartialPaymentInput } from '../../lib/invoices/ledger'
import type { MarkRequest } from '../../lib/invoices/lifecycle'
import type { InvoiceMarks, PaymentMethod } from '../../lib/invoices/types'
import { Icon, longDate } from './bits'
import { Area, Btn, Callout, Field, Grid, Hint, IconBtn, Input, Kicker, Meta, Mono, Scrim, Select, Sheet, SheetBody, SheetFoot, SheetHead } from './deskStyles'

export interface PaymentTarget {
  id: string
  numberText: string
  client: string
  total: string
  /** Remaining balance due when partial payments or credit notes exist; defaults to total. */
  balanceDue?: string
  creditedTotal?: string
  paidTotal?: string
  currency?: string
  dueDate?: string
  marks?: InvoiceMarks
  /** True when the invoice was settled via legacy mark-paid only (allows editing/clearing the mark). */
  legacyPaidMarkOnly?: boolean
  /** Current version ID reviewed in the UI; verified on commit to guard against concurrent corrections. */
  versionId?: string
}

/**
 * Recording a full or partial payment: amount (defaults to remaining balance due),
 * payment method (SEPA, Stripe, Wire, Card, ACH, Cash, Other), arrival date, reference, and note.
 * Strictly guards against overpayment and future dates while keeping issued invoice totals immutable.
 */
export function PaymentDialog({ target, disabled, onSave, onRecordPayment, onClose }: {
  target: PaymentTarget
  disabled: boolean
  onSave: (request: MarkRequest, invoiceId: string) => void
  onRecordPayment?: (input: RecordPartialPaymentInput) => void
  onClose: () => void
}): React.ReactElement {
  // Select legacy mark-edit mode strictly from the invoice's payment state so pre-upgrade Paid marks remain editable/clearable.
  const editingLegacy = !!target.marks?.paidAt && target.legacyPaidMarkOnly === true
  const useLedgerMode = !!onRecordPayment && !editingLegacy
  const balanceDue = target.balanceDue ?? target.total
  const precision = currencyPrecision(target.currency ?? null)
  const [amount, setAmount] = useState(balanceDue)
  const [method, setMethod] = useState<PaymentMethod>('sepa')
  const [at, setAt] = useState(editingLegacy ? (target.marks?.paidAt ?? localToday()) : localToday())
  const [reference, setReference] = useState(editingLegacy ? (target.marks?.paidReference ?? '') : '')
  const [note, setNote] = useState(editingLegacy ? (target.marks?.paidNote ?? '') : '')
  const first = useRef<HTMLInputElement>(null)
  useEffect(() => { first.current?.focus() }, [])
  useEffect(() => {
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose() }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [onClose])

  const today = localToday()
  const future = at > today

  let amountMinor: bigint | null = null
  let amountError = ''
  let overpaid = false
  if (useLedgerMode) {
    try {
      const parsed = moneyToMinor(amount, precision)
      const dueMinor = moneyToMinor(balanceDue, precision)
      if (parsed <= 0n) amountError = 'Enter a positive payment amount.'
      else if (parsed > dueMinor) {
        overpaid = true
        amountError = `Exceeds remaining balance due (${formatMoney(balanceDue, target.currency ?? null)}).`
      } else {
        amountMinor = parsed
      }
    } catch (err) {
      amountError = err instanceof Error ? err.message : 'Enter a valid amount.'
    }
  }

  const setHalfBalance = () => {
    try {
      const dueMinor = moneyToMinor(balanceDue, precision)
      const half = (dueMinor + 1n) / 2n
      setAmount(minorToMoney(half > 0n ? half : dueMinor, precision))
    } catch { /* noop */ }
  }

  const save = () => {
    if (!at || future) return
    if (useLedgerMode) {
      if (amountMinor === null || amountError) return
      onRecordPayment({
        invoiceId: target.id,
        amount: minorToMoney(amountMinor, precision),
        date: at,
        method,
        reference: reference.trim() || undefined,
        note: note.trim() || undefined,
        expectedCurrency: target.currency,
        expectedVersionId: target.versionId,
      })
      onClose()
      return
    }
    onSave({ kind: 'paid', at, reference, note }, target.id)
    onClose()
  }

  const quickDates = [{ label: 'Today', day: today }, ...(target.dueDate && target.dueDate <= today ? [{ label: 'On the due date', day: target.dueDate }] : [])]
  const canSubmit = !disabled && !!at && !future && (!useLedgerMode || (amountMinor !== null && !amountError))

  return (
    <Scrim onMouseDown={event => { if (event.target === event.currentTarget) onClose() }}>
      <Sheet role="dialog" aria-label={editingLegacy ? 'Edit payment' : 'Record payment'} style={{ width: 'min(500px, 100%)' }}>
        <form onSubmit={event => { event.preventDefault(); save() }} style={{ display: 'flex', flexDirection: 'column', minHeight: 0, overflow: 'hidden' }}>
          <SheetHead>
            <div>
              <Kicker>{editingLegacy ? 'Edit payment' : 'Record payment'}</Kicker>
              <div className="t">
                <Mono>{formatMoney(balanceDue, target.currency ?? null)}</Mono> <em>due from</em> {target.client}
              </div>
              <div className="facts">
                <span>Invoice <b><Mono>{target.numberText}</Mono></b></span>
                {balanceDue !== target.total ? <span>Original <b><Mono>{formatMoney(target.total, target.currency ?? null)}</Mono></b></span> : null}
                {target.dueDate ? <span>Due <b>{longDate(target.dueDate)}</b></span> : null}
              </div>
            </div>
            <IconBtn type="button" onClick={onClose} aria-label="Close" title="Close"><Icon.x /></IconBtn>
          </SheetHead>
          <SheetBody>
            {useLedgerMode ? (
              <Grid $cols="1.2fr 1fr">
                <Field>
                  <span>Amount ({target.currency ?? ''})</span>
                  <Input
                    ref={first}
                    id="payment-amount"
                    inputMode="decimal"
                    style={{ textAlign: 'right', fontWeight: 600 }}
                    value={amount}
                    aria-invalid={!!amountError}
                    onChange={event => setAmount(event.target.value)}
                  />
                  <div style={{ display: 'flex', gap: 6, marginTop: 4, flexWrap: 'wrap' }}>
                    <Btn type="button" $sm $quiet aria-pressed={amount === balanceDue} onClick={() => setAmount(balanceDue)}>Full balance</Btn>
                    <Btn type="button" $sm $quiet onClick={setHalfBalance}>50% partial</Btn>
                  </div>
                </Field>
                <Field>
                  <span>Payment method</span>
                  <Select id="payment-method" value={method} onChange={event => setMethod(event.target.value as PaymentMethod)}>
                    {PAYMENT_METHODS.map(m => <option key={m.id} value={m.id}>{m.label}</option>)}
                  </Select>
                </Field>
              </Grid>
            ) : null}

            {amountError ? (
              <Callout $tone="bad" style={{ alignItems: 'center' }}>
                <Icon.warn />
                <span>{overpaid ? <><b>More than is owed.</b> {amountError} Record up to the balance; anything paid on top is settled with the client outside this invoice.</> : amountError}</span>
                <span className="sp" />
                <Btn type="button" $sm onClick={() => setAmount(balanceDue)}>{overpaid ? 'Set to' : 'Use full balance'} {formatMoney(balanceDue, target.currency ?? null)}</Btn>
              </Callout>
            ) : null}

            <Field>
              <span>Date paid</span>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                <Input id="payment-date" type="date" required value={at} max={today} onChange={event => setAt(event.target.value)} style={{ flex: '0 1 170px' }} aria-invalid={future} />
                {quickDates.map(q => <Btn key={q.label} type="button" $sm $quiet aria-pressed={at === q.day} onClick={() => setAt(q.day)}>{q.label}</Btn>)}
              </div>
              {future ? <Hint $err role="alert">A payment date cannot be in the future. Press Today, or pick the day the money arrived.</Hint> : <Meta>The day the money arrived in your account.</Meta>}
            </Field>
            <Field>
              <span>Reference</span>
              <Input ref={useLedgerMode ? undefined : first} id="payment-reference" value={reference} placeholder="SEPA end-to-end ID, Stripe charge ID, wire ref" onChange={event => setReference(event.target.value)} />
            </Field>
            <Field>
              <span>Note</span>
              <Area id="payment-note" rows={2} value={note} placeholder="Installment 1 of 2, paid by parent company…" onChange={event => setNote(event.target.value)} />
            </Field>
          </SheetBody>
          <SheetFoot>
            {editingLegacy ? <Btn type="button" $sm $quiet disabled={disabled} onClick={() => { onSave({ kind: 'clear', which: 'paid' }, target.id); onClose() }}>Not paid</Btn> : <Meta>Added to the ledger; the issued invoice stays as it is.</Meta>}
            <span className="sp" />
            <Btn type="button" $quiet onClick={onClose}>Cancel</Btn>
            <Btn type="submit" $acc disabled={!canSubmit}><Icon.check />{editingLegacy ? 'Save payment' : useLedgerMode && amount !== balanceDue ? 'Record partial payment' : 'Record payment'}</Btn>
          </SheetFoot>
        </form>
      </Sheet>
    </Scrim>
  )
}
