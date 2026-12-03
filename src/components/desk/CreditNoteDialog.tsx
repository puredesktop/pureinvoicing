import { useEffect, useRef, useState } from 'react'
import { calculateInvoice, currencyPrecision } from '../../lib/invoices/calculations'
import { defaultPresentation, localToday } from '../../lib/invoices/defaults'
import {
  calculateCreditNoteTotals,
  formatCreditNoteNumber,
  minorToMoney,
  type InvoiceBalance,
  type IssueCreditNoteInput,
} from '../../lib/invoices/ledger'
import { formatMoney } from '../../lib/invoices/money'
import type { CreditNoteLineItem, LineItem } from '../../lib/invoices/types'
import { Icon } from './bits'
import { Btn, Callout, Field, Grid, Hint, IconBtn, Input, Kicker, LineGrid, Meta, Mono, Scrim, Sheet, SheetBody, SheetFoot, SheetHead, SummaryStrip } from './deskStyles'

export interface CreditNoteDialogProps {
  invoiceId: string
  invoiceNumberText: string
  clientName: string
  nextNumber: number
  originalLines: LineItem[]
  balance: InvoiceBalance
  disabled: boolean
  onIssue: (input: IssueCreditNoteInput) => void
  onClose: () => void
}

interface EditableCreditLine {
  description: string
  quantity: string
  unitPrice: string
  taxPercent: string
}

/**
 * Issue an audit-safe, immutable Credit Note linked to an issued invoice.
 * Original invoice versions are never altered; credit total is strictly bounded by remaining creditable amount.
 */
export function CreditNoteDialog({
  invoiceId,
  invoiceNumberText,
  clientName,
  nextNumber,
  originalLines,
  balance,
  disabled,
  onIssue,
  onClose,
}: CreditNoteDialogProps): React.ReactElement {
  const [issueDate, setIssueDate] = useState(localToday())
  const [reason, setReason] = useState('')
  const [lines, setLines] = useState<EditableCreditLine[]>(() => {
    if (originalLines.length > 0 && balance.creditedTotalMinor === 0n) {
      // Preserve line discounts accurately: when a line had a discount, prefill from its exact rounded net amount.
      const hasDiscount = originalLines.some(line => (line.discountPercent ?? 0) > 0)
      if (hasDiscount) {
        const calc = calculateInvoice({
          sender: { name: 'S', address: 'A' },
          recipient: { name: 'R', address: 'A' },
          invoiceDate: localToday(),
          dueDate: localToday(),
          reference: '',
          currency: balance.currency ?? 'USD',
          lineItems: originalLines,
          notes: '',
          paymentInstructions: '',
          presentation: defaultPresentation,
        })
        const precision = currencyPrecision(balance.currency)
        return originalLines.map((line, idx) => {
          const lineNet = calc.lines[idx]?.net
          if ((line.discountPercent ?? 0) > 0 && lineNet !== null && lineNet !== undefined) {
            return {
              description: `${line.description} (${line.discountPercent}% disc. applied)`,
              quantity: '1',
              unitPrice: lineNet,
              taxPercent: String(line.taxPercent ?? 0),
            }
          }
          return {
            description: line.description,
            quantity: String(line.quantity ?? 1),
            unitPrice: line.unitPrice !== null ? line.unitPrice.toFixed(precision) : '0',
            taxPercent: String(line.taxPercent ?? 0),
          }
        })
      }
      return originalLines.map(line => ({
        description: line.description,
        quantity: String(line.quantity ?? 1),
        unitPrice: String(line.unitPrice ?? 0),
        taxPercent: String(line.taxPercent ?? 0),
      }))
    }
    return [{
      description: `Credit adjustment for ${invoiceNumberText}`,
      quantity: '1',
      unitPrice: balance.remainingCreditable,
      taxPercent: '0',
    }]
  })
  const reasonRef = useRef<HTMLInputElement>(null)
  useEffect(() => { reasonRef.current?.focus() }, [])
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const parsedItems: CreditNoteLineItem[] = []
  let parseError = ''
  let errorLine = -1
  let errorField: keyof EditableCreditLine = 'description'
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const qty = Number(line.quantity)
    const rate = Number(line.unitPrice)
    const tax = line.taxPercent.trim() === '' ? 0 : Number(line.taxPercent)
    errorLine = i
    if (!line.description.trim()) { parseError = `Line ${i + 1} needs a description.`; errorField = 'description'; break }
    if (!Number.isFinite(qty) || qty <= 0) { parseError = `Line ${i + 1} quantity must be positive.`; errorField = 'quantity'; break }
    if (!Number.isFinite(rate) || rate < 0) { parseError = `Line ${i + 1} rate must be zero or positive.`; errorField = 'unitPrice'; break }
    if (!Number.isFinite(tax) || tax < 0) { parseError = `Line ${i + 1} tax % must be zero or positive.`; errorField = 'taxPercent'; break }
    parsedItems.push({ description: line.description.trim(), quantity: qty, unitPrice: rate, ...(tax > 0 ? { taxPercent: tax } : {}) })
  }
  if (!parseError) errorLine = -1
  const lineIsBlank = (line: EditableCreditLine | undefined) => !!line && !line.description.trim() && (Number(line.unitPrice) || 0) === 0

  let totals: ReturnType<typeof calculateCreditNoteTotals> | null = null
  if (!parseError && parsedItems.length > 0) {
    try { totals = calculateCreditNoteTotals(parsedItems, balance.currency) }
    catch (err) { parseError = err instanceof Error ? err.message : String(err) }
  }

  const exceeds = !!totals && totals.totalMinor > balance.remainingCreditableMinor
  const zeroOrLess = !totals || totals.totalMinor <= 0n
  const canSubmit = !disabled && !!reason.trim() && !parseError && !exceeds && !zeroOrLess && !!issueDate
  const nextLabel = formatCreditNoteNumber(nextNumber, issueDate)
  const projectedSignedMinor = totals ? balance.signedBalanceMinor - totals.totalMinor : balance.signedBalanceMinor
  const projectedBalance = minorToMoney(projectedSignedMinor > 0n ? projectedSignedMinor : 0n, balance.precision)
  const wouldOverpay = projectedSignedMinor < 0n

  const setSingleRemaining = () => {
    setLines([{
      description: `Credit adjustment for ${invoiceNumberText}`,
      quantity: '1',
      unitPrice: balance.balanceDueMinor > 0n ? balance.balanceDue : balance.remainingCreditable,
      taxPercent: '0',
    }])
  }

  const updateLine = (idx: number, patch: Partial<EditableCreditLine>) => {
    setLines(prev => prev.map((row, i) => (i === idx ? { ...row, ...patch } : row)))
  }

  const submit = () => {
    if (!canSubmit) return
    onIssue({ originalInvoiceId: invoiceId, reason: reason.trim(), issueDate, lineItems: parsedItems })
    onClose()
  }

  return (
    <Scrim onMouseDown={event => { if (event.target === event.currentTarget) onClose() }}>
      <Sheet role="dialog" aria-label="Issue credit note" style={{ width: 'min(640px, 100%)' }}>
        <form onSubmit={event => { event.preventDefault(); submit() }} style={{ display: 'flex', flexDirection: 'column', minHeight: 0, overflow: 'hidden' }}>
          <SheetHead>
            <div>
              <Kicker>Issue credit note · <Mono>{nextLabel}</Mono></Kicker>
              <div className="t">
                Credit against <Mono>{invoiceNumberText}</Mono> <em>for</em> {clientName}
              </div>
              <div className="facts">
                <span>Original <b><Mono>{formatMoney(balance.originalTotal, balance.currency)}</Mono></b></span>
                <span>Creditable <b><Mono>{formatMoney(balance.remainingCreditable, balance.currency)}</Mono></b></span>
                <span>Open <b><Mono>{formatMoney(balance.balanceDue, balance.currency)}</Mono></b></span>
              </div>
            </div>
            <IconBtn type="button" onClick={onClose} aria-label="Close" title="Close"><Icon.x /></IconBtn>
          </SheetHead>

          <SheetBody>
            <Grid $cols="1.6fr 1fr">
              <Field>
                <span>Reason (printed on credit note)</span>
                <Input ref={reasonRef} required value={reason} placeholder="Scope reduction, billing adjustment, returned milestone…" onChange={e => setReason(e.target.value)} />
              </Field>
              <Field>
                <span>Credit note date</span>
                <Input type="date" required value={issueDate} onChange={e => setIssueDate(e.target.value)} />
              </Field>
            </Grid>

            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <Kicker>Credit lines</Kicker>
              <span style={{ flex: 1 }} />
              <Btn type="button" $sm $quiet onClick={setSingleRemaining}>Match open balance ({formatMoney(balance.balanceDueMinor > 0n ? balance.balanceDue : balance.remainingCreditable, balance.currency)})</Btn>
              <Btn type="button" $sm onClick={() => setLines(prev => [...prev, { description: '', quantity: '1', unitPrice: '0', taxPercent: '0' }])}><Icon.plus />Line</Btn>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {lines.map((line, i) => (
                <LineGrid key={i} $first={i === 0}>
                  <Field><span>Description</span><Input id={`credit-line-${i}-description`} value={line.description} aria-invalid={errorLine === i && errorField === 'description'} placeholder="Adjusted item" onChange={e => updateLine(i, { description: e.target.value })} /></Field>
                  <Field><span>Qty</span><Input id={`credit-line-${i}-quantity`} inputMode="decimal" style={{ textAlign: 'right' }} value={line.quantity} aria-invalid={errorLine === i && errorField === 'quantity'} onChange={e => updateLine(i, { quantity: e.target.value })} /></Field>
                  <Field><span>Rate ({balance.currency ?? ''})</span><Input id={`credit-line-${i}-unitPrice`} inputMode="decimal" style={{ textAlign: 'right' }} value={line.unitPrice} aria-invalid={errorLine === i && errorField === 'unitPrice'} onChange={e => updateLine(i, { unitPrice: e.target.value })} /></Field>
                  <Field><span>Tax %</span><Input id={`credit-line-${i}-taxPercent`} inputMode="decimal" style={{ textAlign: 'right' }} value={line.taxPercent} aria-invalid={errorLine === i && errorField === 'taxPercent'} onChange={e => updateLine(i, { taxPercent: e.target.value })} /></Field>
                  <IconBtn type="button" disabled={lines.length <= 1} aria-label={`Remove credit line ${i + 1}`} title="Remove line" onClick={() => setLines(prev => prev.filter((_, idx) => idx !== i))}><Icon.trash /></IconBtn>
                </LineGrid>
              ))}
            </div>

            {parseError ? (
              <Callout $tone="bad" style={{ alignItems: 'center' }}>
                <Icon.warn />
                <span>{parseError}</span>
                {errorLine >= 0 ? (
                  <>
                    <span className="sp" />
                    {lines.length > 1 && lineIsBlank(lines[errorLine])
                      ? <Btn type="button" $sm onClick={() => setLines(prev => prev.filter((_, idx) => idx !== errorLine))}>Remove line {errorLine + 1}</Btn>
                      : <Btn type="button" $sm onClick={() => document.getElementById(`credit-line-${errorLine}-${errorField}`)?.focus()}>Go to line {errorLine + 1}</Btn>}
                  </>
                ) : null}
              </Callout>
            ) : null}
            {exceeds ? (
              <Callout $tone="bad" style={{ alignItems: 'center' }}>
                <Icon.warn />
                <span><b>Too much to credit.</b> These lines total <Mono>{formatMoney(totals!.total, balance.currency)}</Mono>; at most <Mono>{formatMoney(balance.remainingCreditable, balance.currency)}</Mono> is left to credit on this invoice.</span>
                <span className="sp" />
                <Btn type="button" $sm onClick={setSingleRemaining}>Fit to remaining</Btn>
              </Callout>
            ) : null}
            {wouldOverpay && !exceeds ? (
              <Callout $tone="warn" style={{ alignItems: 'center' }}>
                <Icon.warn />
                <span><b>More than is unpaid.</b> Only <Mono>{formatMoney(balance.balanceDue, balance.currency)}</Mono> is open, so this credit leaves the invoice overpaid and the client owed a refund.</span>
                <span className="sp" />
                <Btn type="button" $sm onClick={setSingleRemaining}>Match open balance</Btn>
              </Callout>
            ) : null}

            <SummaryStrip aria-label="After this credit note">
              <div><span className="l">Credit note total</span><Mono className="v">{totals ? `−${formatMoney(totals.total, balance.currency)}` : '—'}</Mono></div>
              <div><span className="l">Creditable after</span><Mono className="v minor">{totals && !exceeds ? formatMoney(minorToMoney(balance.remainingCreditableMinor - totals.totalMinor, balance.precision), balance.currency) : '—'}</Mono></div>
              <div><span className="l">New balance due</span><Mono className="v">{totals && !exceeds ? formatMoney(projectedBalance, balance.currency) : '—'}</Mono></div>
            </SummaryStrip>

            <Hint>A credit note is fixed once issued and takes the next number, <Mono>{nextLabel}</Mono>. The invoice itself is never changed.</Hint>
          </SheetBody>

          <SheetFoot>
            <Meta>Linked for good to {invoiceNumberText}.</Meta>
            <span className="sp" />
            <Btn type="button" $quiet onClick={onClose}>Cancel</Btn>
            <Btn type="submit" $acc disabled={!canSubmit} title={!reason.trim() ? 'Add a reason to issue' : undefined}><Icon.check />Issue {nextLabel}</Btn>
          </SheetFoot>
        </form>
      </Sheet>
    </Scrim>
  )
}
