import { useEffect, useState } from 'react'
import type { InvoiceProduct } from '../../hooks/useInvoiceProduct'
import { calculateInvoice } from '../../lib/invoices/calculations'
import { buildInvoiceSepaQr } from '../../lib/invoices/epcSepa'
import {
  calculateInvoiceBalance,
  creditNoteHtml,
  invoiceCreditNotes,
  nextCreditNoteNumber,
  paymentMethodLabel,
} from '../../lib/invoices/ledger'
import { invoiceStanding, termsLabel } from '../../lib/invoices/lifecycle'
import { formatMoney } from '../../lib/invoices/money'
import { buildPaymentLinkQr } from '../../lib/invoices/paymentLinks'
import { invoiceHtml } from '../../lib/invoices/presentation'
import type { CreditNote, InvoiceStore } from '../../lib/invoices/types'
import { Icon, Money, StandingChip, longDate, scrollWithin, shortDate } from './bits'
import {
  Body,
  Btn,
  Callout,
  Card,
  Chip,
  Entry,
  Field,
  Hint,
  Input,
  Kicker,
  Ledger,
  LinkBtn,
  Main,
  Meta,
  Mono,
  Panel,
  PayCard,
  QrFrame,
  Sec,
  SecHead,
  Timeline,
  TimelineItem,
  TopBar,
} from './deskStyles'
import { PreviewPane } from './PreviewPane'
import { PaymentDialog } from './PaymentDialog'
import { CreditNoteDialog } from './CreditNoteDialog'
import { DocumentsList, NotesList } from './Annotations'
import { invoiceDocuments } from '../../lib/invoices/annotations'
import { agentRefs, agreementRefs, invoiceRefs, versionRefs } from '../../lib/agentRefs'

/** An issued invoice: the document first, and beside it where it stands, its ledger, QR/payment links, versions and what to do next. */
export function IssuedView({ product: p, store, disabled, compact = false }: { product: InvoiceProduct; store: InvoiceStore; disabled: boolean; compact?: boolean }): React.ReactElement | null {
  const invoice = p.issued, version = p.version
  const [marking, setMarking] = useState<'sent' | null>(null)
  const [paying, setPaying] = useState(false)
  const [crediting, setCrediting] = useState(false)
  const [markDate, setMarkDate] = useState('')
  const [markExtra, setMarkExtra] = useState('')
  const [copiedPayload, setCopiedPayload] = useState(false)
  useEffect(() => { if (!compact && invoice && !p.preview && !p.busy) void p.preparePreview() }, [invoice?.id, version?.id, compact])
  if (!invoice || !version) return null

  const c = version.content, superseded = version.id !== invoice.currentVersionId, calculation = calculateInvoice(c)
  const creditNotes = invoiceCreditNotes(store, invoice.id)
  const balance = calculateInvoiceBalance(invoice, creditNotes)
  const standing = invoiceStanding(invoice, undefined, balance.ledgerStatus)
  const correction = Object.values(store.drafts).find(draft => draft.correctionOf === invoice.id)
  const source = invoice.source && store.invoices[invoice.source.invoiceId]
  const label = p.label
  const versionIndex = invoice.versions.findIndex(candidate => candidate.id === version.id) + 1

  const balanceChanged = balance.paidTotalMinor > 0n || balance.creditedTotalMinor > 0n
  const sepaQr = !superseded && balance.balanceDueMinor > 0n ? buildInvoiceSepaQr(c, label, balance.balanceDue, 128) : null
  const payLink = !superseded ? buildPaymentLinkQr(c.paymentLinkUrl, 108) : { validation: { valid: true, url: null, provider: 'hosted' as const, label: 'Pay Online', host: null }, svg: null }
  const hasInvalidPaymentLink = !superseded && !!c.paymentLinkUrl?.trim() && !payLink.validation.valid

  let fallbackHtml: string | null = null
  if (!p.preview?.pages?.length && typeof invoiceHtml === 'function') {
    try { fallbackHtml = invoiceHtml(c, label, undefined, superseded ? undefined : balance) } catch { fallbackHtml = null }
  }

  const submitMark = () => {
    if (!marking) return
    const at = markDate || undefined
    void p.markInvoice({ kind: 'sent', at, to: markExtra || undefined })
    setMarking(null); setMarkDate(''); setMarkExtra('')
  }

  const openCreditNoteHtml = (cn: CreditNote) => {
    const html = creditNoteHtml(cn, invoice)
    const blob = new Blob([html], { type: 'text/html;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    window.open(url, '_blank', 'noopener,noreferrer')
    window.setTimeout(() => URL.revokeObjectURL(url), 10_000)
  }

  const copySepaPayload = (payload: string) => {
    if (navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(payload).then(() => {
        setCopiedPayload(true)
        window.setTimeout(() => setCopiedPayload(false), 2200)
      })
    }
  }

  const hasCreditNoteAction = typeof p.issueCreditNote === 'function'
  const hasPartialPaymentAction = typeof p.recordPartialPayment === 'function'
  const hasNavigateAction = typeof p.navigate === 'function'
  const hasCorrectionAction = typeof p.startCorrection === 'function'
  const hasOpenInvoiceAction = typeof p.openInvoice === 'function'
  const showLedger = () => scrollWithin(document.getElementById(`ledger-${invoice.id}`))
  const canRecordPayment = !superseded && balance.balanceDueMinor > 0n
  const canIssueCreditNote = !superseded && balance.remainingCreditableMinor > 0n && hasCreditNoteAction

  return (
    <>
      {paying ? (
        <PaymentDialog
          target={{
            id: invoice.id,
            numberText: label,
            client: c.recipient.name || 'Unnamed client',
            total: balance.originalTotal,
            balanceDue: balance.balanceDue,
            creditedTotal: balance.creditedTotal,
            paidTotal: balance.paidTotal,
            currency: c.currency ?? undefined,
            dueDate: standing.dueDate ?? undefined,
            marks: invoice.marks,
            legacyPaidMarkOnly: balance.legacyPaidMarkOnly,
            versionId: invoice.currentVersionId,
          }}
          disabled={disabled}
          onSave={(request, id) => void p.markInvoice(request, id)}
          onRecordPayment={hasPartialPaymentAction ? (input => void p.recordPartialPayment(input)) : undefined}
          onClose={() => setPaying(false)}
        />
      ) : null}

      {crediting && hasCreditNoteAction ? (
        <CreditNoteDialog
          invoiceId={invoice.id}
          invoiceNumberText={label}
          clientName={c.recipient.name || 'Unnamed client'}
          nextNumber={nextCreditNoteNumber(store)}
          originalLines={c.lineItems}
          balance={balance}
          disabled={disabled}
          onIssue={input => void p.issueCreditNote(input)}
          onClose={() => setCrediting(false)}
        />
      ) : null}

      <TopBar as="div" style={{ height: 44, background: 'transparent' }}>
        <Mono style={{ fontSize: 14, fontWeight: 500 }}>{label}</Mono>
        <StandingChip mark={standing.mark} daysOverdue={standing.daysOverdue} paidAt={balance.latestPaymentDate ?? invoice.marks?.paidAt} sentAt={invoice.marks?.sentAt} />
        <Chip>{superseded ? `Superseded · v${versionIndex}` : `Issued ${shortDate(version.issuedAt.slice(0, 10))} · v${versionIndex}`}</Chip>
        {invoice.historical ? <Chip>Historical</Chip> : null}
        <span style={{ flex: 1 }} />
        {canRecordPayment ? <Btn disabled={disabled} onClick={() => setPaying(true)}>{balance.paidTotalMinor > 0n ? 'Record payment' : 'Mark paid'}</Btn> : null}
        {canIssueCreditNote ? <Btn disabled={disabled} onClick={() => setCrediting(true)}>Credit note…</Btn> : null}
        {!superseded && !invoice.marks?.sentAt ? <Btn disabled={disabled} onClick={() => setMarking('sent')}>Mark sent</Btn> : null}
        {!superseded ? <Btn disabled={disabled || !!correction} onClick={p.startCorrection} title="Same number, new version with a change note">Correct…</Btn> : null}
        {p.availability?.available ? <Btn disabled={disabled} onClick={p.openPdf} title="Opens the retained PDF in its own window; nothing is exported"><Icon.file />Open PDF</Btn> : null}
        <Btn $acc disabled={disabled} onClick={() => p.download({ kind: 'downloadVersion', versionId: version.id })}><Icon.download />{superseded ? 'Download superseded PDF' : 'Download PDF'}</Btn>
      </TopBar>

      <Body {...agentRefs(label, invoiceRefs(invoice.id), '@open')}>
        <Main>
          {marking ? (
            <Callout style={{ alignItems: 'center', gap: 10 }}>
              <span><b>Mark {marking}</b></span>
              <Field style={{ flex: '0 1 170px' }}><span>Date</span><Input type="date" value={markDate} onChange={event => setMarkDate(event.target.value)} /></Field>
              <Field style={{ flex: '1 1 180px' }}><span>Sent to</span><Input value={markExtra} placeholder={c.recipient.email ?? 'who received it'} onChange={event => setMarkExtra(event.target.value)} /></Field>
              <Btn $acc $sm onClick={submitMark}>Save mark</Btn>
              <Btn $quiet $sm onClick={() => setMarking(null)}>Cancel</Btn>
            </Callout>
          ) : null}
          {balance.ledgerStatus === 'overpaid_guard' ? (
            <Callout $tone="bad" style={{ alignItems: 'center' }}>
              <Icon.warn />
              <span><b>Overpaid by <Mono>{formatMoney(balance.overpaidAmount, c.currency)}</Mono>.</b> Credit notes plus payments are more than the original total. Refund the client outside this invoice, or check the ledger for a payment or credit recorded twice.</span>
              <span className="sp" />
              {balance.legacyPaidMarkOnly ? <Btn $sm disabled={disabled} onClick={() => setPaying(true)}>Edit paid mark</Btn> : null}
              <Btn $sm onClick={showLedger}>Review ledger</Btn>
            </Callout>
          ) : null}
          {correction ? <Callout $tone="warn" style={{ alignItems: 'center' }} {...agentRefs(`${label} · correction`, invoiceRefs(correction.id))}><Icon.info /><span><b>A correction is in progress.</b> The issued PDF stays as it is until you publish it.</span><span className="sp" /><Btn $sm disabled={disabled} onClick={() => p.openInvoice(correction.id)}>Continue correction</Btn></Callout> : null}
          {superseded ? <Callout $tone="info"><Icon.info /><span><b>Superseded version.</b> Kept for reference; downloading it never makes it current.{version.changeNote ? ` Replaced with the note: ${version.changeNote}` : ''}</span></Callout> : null}
          <PreviewPane
            pages={p.preview?.pages ?? null}
            fallbackHtml={fallbackHtml}
            diagnostics={p.preview?.diagnostics.filter(d => !d.field.startsWith('pages.')) ?? []}
            rendering={!p.preview && p.busy}
            caption={fallbackHtml ? 'live HTML preview (offline)' : 'the PDF as issued'}
            onRefresh={p.preparePreview}
            emptyText="Rendering the issued pages…"
          />
        </Main>

        <Panel $strong style={{ flex: '0 0 clamp(320px, 34vw, 400px)', overflow: 'auto' }}>
          <Sec>
            <SecHead>
              <h3>Where it stands</h3>
              <span className="sp" />
              <Meta>
                {balance.ledgerStatus === 'paid'
                  ? 'settled'
                  : balance.ledgerStatus === 'credited'
                    ? 'credited in full'
                    : balance.ledgerStatus === 'overpaid_guard'
                      ? `overpaid ${formatMoney(balance.overpaidAmount, c.currency)}`
                      : `${formatMoney(balance.balanceDue, c.currency)} open`}
              </Meta>
            </SecHead>

            <Ledger aria-label="Balance">
              <dt>Original total<small>as issued</small></dt>
              <dd><Mono>{formatMoney(balance.originalTotal, c.currency)}</Mono></dd>
              {balance.creditedTotalMinor > 0n ? (
                <>
                  <dt>Credit notes ({balance.creditNotes.length})</dt>
                  <dd><Mono>−{formatMoney(balance.creditedTotal, c.currency)}</Mono></dd>
                </>
              ) : null}
              {balance.paidTotalMinor > 0n ? (
                <>
                  <dt>Payments received{balance.payments.length > 0 ? ` (${balance.payments.length})` : ''}</dt>
                  <dd><Mono>−{formatMoney(balance.paidTotal, c.currency)}</Mono></dd>
                </>
              ) : null}
              <dt className="total">Balance due</dt>
              <dd className="total" style={{ color: balance.balanceDueMinor === 0n ? 'var(--d-ok-ink)' : standing.mark === 'overdue' ? 'var(--d-bad-ink)' : undefined }}>
                <Mono>{formatMoney(balance.balanceDue, c.currency)}</Mono>
              </dd>
            </Ledger>

            <Timeline>
              <TimelineItem><span className="k"><i /><s /></span><div><b>{invoice.historical ? 'Registered' : 'Issued'}</b> · version {invoice.versions.length}{invoice.versions.length > 1 ? ' current' : ''}<div className="w">{longDate(invoice.versions[invoice.versions.length - 1].issuedAt.slice(0, 10))}{p.availability ? p.availability.available ? ' · PDF retained' : ' · PDF not yet retained' : ''}</div></div></TimelineItem>
              <TimelineItem $tone={invoice.marks?.sentAt ? 'info' : 'neutral'} $pending={!invoice.marks?.sentAt}><span className="k"><i /><s /></span><div>{invoice.marks?.sentAt ? <><b>Sent</b>{invoice.marks.sentTo ? ` to ${invoice.marks.sentTo}` : ''}<div className="w">{longDate(invoice.marks.sentAt)}<LinkBtn style={{ marginLeft: 8 }} disabled={disabled} onClick={() => p.markInvoice({ kind: 'clear', which: 'sent' })}>clear</LinkBtn></div></> : <><Meta>Sent</Meta><div className="w">Mark it when it goes out.</div></>}</div></TimelineItem>
              <TimelineItem $tone={standing.mark === 'overdue' ? 'bad' : balance.balanceDueMinor === 0n ? 'ok' : 'neutral'}><span className="k"><i /><s /></span><div><b style={{ color: standing.mark === 'overdue' ? 'var(--d-bad-ink)' : undefined }}>Due {longDate(c.dueDate)}</b>{c.termsDays !== null && c.termsDays !== undefined ? ` · ${termsLabel(c.termsDays)}` : ''}<div className="w">{standing.mark === 'overdue' ? `${standing.daysOverdue} day${standing.daysOverdue === 1 ? '' : 's'} overdue` : balance.balanceDueMinor === 0n ? 'Settled' : standing.daysUntilDue === null ? 'No due date' : standing.daysUntilDue === 0 ? 'Due today' : `Due in ${standing.daysUntilDue} day${standing.daysUntilDue === 1 ? '' : 's'}`}</div></div></TimelineItem>
              <TimelineItem $last $tone={balance.ledgerStatus === 'paid' ? 'ok' : balance.ledgerStatus === 'credited' ? 'acc' : balance.ledgerStatus === 'partially_paid' ? 'warn' : 'neutral'} $pending={balance.balanceDueMinor > 0n && balance.paidTotalMinor === 0n}><span className="k"><i /></span><div>{balance.ledgerStatus === 'credited' ? <><b>Credited in full</b><div className="w">{balance.creditNotes.length} credit note{balance.creditNotes.length === 1 ? '' : 's'} · balance zero</div></> : balance.ledgerStatus === 'paid' ? <><b>Paid</b>{invoice.marks?.paidReference ? ` · ${invoice.marks.paidReference}` : ''}<div className="w">{longDate(balance.latestPaymentDate ?? invoice.marks?.paidAt ?? null)}{balance.legacyPaidMarkOnly ? <LinkBtn style={{ marginLeft: 8 }} disabled={disabled} onClick={() => setPaying(true)}>edit</LinkBtn> : null}</div>{invoice.marks?.paidNote ? <div className="w" style={{ whiteSpace: 'pre-wrap' }}>{invoice.marks.paidNote}</div> : null}</> : balance.ledgerStatus === 'partially_paid' ? <><b>Partially paid</b> · <Mono>{formatMoney(balance.paidTotal, c.currency)}</Mono><div className="w">{formatMoney(balance.balanceDue, c.currency)} remaining</div></> : <><Meta>Paid</Meta><div className="w">Record partial or full payments as funds arrive.</div></>}</div></TimelineItem>
            </Timeline>
          </Sec>

          <Sec id={`ledger-${invoice.id}`}>
            <SecHead>
              <h3>Payments &amp; Credit Notes</h3>
              <span className="sp" />
              {canRecordPayment ? <Btn $sm disabled={disabled} onClick={() => setPaying(true)}><Icon.plus />Payment</Btn> : null}
              {canIssueCreditNote ? <Btn $sm disabled={disabled} onClick={() => setCrediting(true)}><Icon.plus />Credit note</Btn> : null}
            </SecHead>

            {balance.payments.length === 0 && balance.creditNotes.length === 0 ? (
              <Hint>No payments or credit notes yet. The issued total never changes; each payment or credit is added here as its own entry.</Hint>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                {balance.payments.map(pmt => (
                  <Entry key={pmt.id}>
                    <Chip $tone="ok">{paymentMethodLabel(pmt.method)}</Chip>
                    <span className="what">{shortDate(pmt.date)}</span>
                    <Mono className="amt">−{formatMoney(pmt.amount, c.currency)}</Mono>
                    {pmt.reference || pmt.note ? (
                      <div className="more">
                        {pmt.reference ? <span>Ref. {pmt.reference}</span> : null}
                        {pmt.note ? <span style={{ whiteSpace: 'pre-wrap' }}>{pmt.note}</span> : null}
                      </div>
                    ) : null}
                  </Entry>
                ))}
                {balance.creditNotes.map(cn => (
                  <Entry key={cn.id}>
                    <Chip>{cn.numberText}</Chip>
                    <span className="what">{shortDate(cn.issueDate)}</span>
                    <Mono className="amt">−{formatMoney(cn.total, cn.currency)}</Mono>
                    {cn.reason ? <div className="more" style={{ color: 'var(--d-ink)', fontSize: 12 }}>{cn.reason}</div> : null}
                    <div className="acts">
                      <Hint>Fixed once issued · {cn.lineItems.length} line{cn.lineItems.length === 1 ? '' : 's'}</Hint>
                      <span className="sp" />
                      <Btn $quiet $sm onClick={() => openCreditNoteHtml(cn)}><Icon.file />View</Btn>
                    </div>
                  </Entry>
                ))}
              </div>
            )}
          </Sec>

          <Sec>
            <SecHead>
              <h3>SEPA QR &amp; Online Payment</h3>
              <span className="sp" />
              {sepaQr?.ok ? <Chip $tone="ok">EPC069-12</Chip> : null}
            </SecHead>

            {superseded ? (
              <Callout $tone="info" style={{ alignItems: 'center' }}>
                <Icon.info />
                <span>Live payment QR and links are shown only on the current version so earlier details are never paid by mistake.</span>
                <span className="sp" />
                <Btn $sm onClick={() => p.selectVersion(invoice.currentVersionId)}>View current version</Btn>
              </Callout>
            ) : balance.balanceDueMinor === 0n ? (
              <Hint>Nothing left to pay, so the payment QR and the online payment link are hidden.</Hint>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                {sepaQr?.ok ? (
                  <PayCard>
                    <QrFrame role="img" aria-label="SEPA credit transfer QR code" dangerouslySetInnerHTML={{ __html: sepaQr.svg }} />
                    <div className="body">
                      <Kicker>SEPA credit transfer</Kicker>
                      <div className="name">{sepaQr.beneficiary}</div>
                      <Mono className="iban" style={{ whiteSpace: 'normal' }}>{sepaQr.formattedIban}</Mono>
                      <div className="facts">
                        {sepaQr.bic ? <><span>BIC</span><Mono>{sepaQr.bic}</Mono></> : null}
                        <span>Amount</span><Mono style={{ fontWeight: 600 }}>{sepaQr.amountText}</Mono>
                      </div>
                      <div className="acts">
                        <Btn $quiet $sm onClick={() => copySepaPayload(sepaQr.payload)}>
                          {copiedPayload ? <><Icon.check />Copied EPC payload</> : 'Copy EPC payload'}
                        </Btn>
                      </div>
                    </div>
                  </PayCard>
                ) : sepaQr && sepaQr.applicable ? (
                  <Callout $tone="warn" style={{ alignItems: 'center' }}>
                    <Icon.warn />
                    <span><b>SEPA QR unavailable:</b> {sepaQr.error} {sepaQr.fixHint}</span>
                    {hasNavigateAction ? (
                      <>
                        <span className="sp" />
                        <Btn $sm onClick={() => void p.navigate('business')}>Fix in Business</Btn>
                      </>
                    ) : null}
                  </Callout>
                ) : (
                  <Hint>A SEPA QR appears on EUR invoices once a valid IBAN is set in Business → Payment details.</Hint>
                )}

                {payLink.validation.valid && payLink.validation.url && !balanceChanged ? (
                  <PayCard>
                    {payLink.svg ? <QrFrame role="img" aria-label={`${payLink.validation.label} QR code`} dangerouslySetInnerHTML={{ __html: payLink.svg }} /> : null}
                    <div className="body">
                      <Kicker>Online payment</Kicker>
                      <div className="name" style={{ fontWeight: 500, color: 'var(--d-muted)' }}>{payLink.validation.host}</div>
                      <div className="acts">
                        <Btn
                          as="a"
                          $acc
                          $sm
                          href={payLink.validation.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          style={{ textDecoration: 'none' }}
                        >
                          {payLink.validation.label}
                        </Btn>
                      </div>
                    </div>
                  </PayCard>
                ) : payLink.validation.valid && payLink.validation.url && balanceChanged ? (
                  <Callout $tone="info" style={{ alignItems: 'center' }}>
                    <Icon.info />
                    <span><b>Original payment link hidden:</b> the balance changed from <Mono>{formatMoney(balance.originalTotal, c.currency)}</Mono> to <Mono>{formatMoney(balance.balanceDue, c.currency)}</Mono>, so a fixed-amount link could overcharge. Use the updated SEPA QR or record a manual payment.</span>
                  </Callout>
                ) : hasInvalidPaymentLink ? (
                  <Callout $tone="bad" style={{ alignItems: 'center' }}>
                    <Icon.warn />
                    <span><b>Payment link blocked:</b> {payLink.validation.error} It is left off this invoice; a correction can carry a fixed link.</span>
                    {correction && hasOpenInvoiceAction ? (
                      <><span className="sp" /><Btn $sm disabled={disabled} onClick={() => p.openInvoice(correction.id)}>Continue correction</Btn></>
                    ) : !superseded && hasCorrectionAction ? (
                      <><span className="sp" /><Btn $sm disabled={disabled} onClick={p.startCorrection}>Fix with a correction</Btn></>
                    ) : null}
                  </Callout>
                ) : null}
              </div>
            )}
          </Sec>

          <Sec>
            <SecHead><h3>Notes</h3><span className="sp" /><Meta>never printed</Meta></SecHead>
            <NotesList notes={invoice.notes ?? []} disabled={disabled} onAdd={text => p.addNote(invoice.id, text)} onUpdate={(noteId, change) => p.updateNote(invoice.id, noteId, change)} />
          </Sec>
          {(() => {
            const under = Object.values(store.agreements ?? {}).filter(x => x.invoiceIds.includes(invoice.id) || x.milestones.some(m => m.invoiceId === invoice.id))
            return under.length ? <Sec>
              <SecHead><h3>Billed against</h3></SecHead>
              {under.map(x => <Btn key={x.id} {...agentRefs(x.title, agreementRefs(x.id))} $sm style={{ alignSelf: 'flex-start' }} onClick={() => p.openAgreement(x.id)}>{x.title}{x.numberText ? ` · ${x.numberText}` : ''}{(() => { const m = x.milestones.find(y => y.invoiceId === invoice.id); return m ? ` · ${m.label}` : '' })()}</Btn>)}
            </Sec> : null
          })()}
          <Sec>
            <SecHead><h3>Documents</h3><span className="sp" /><Meta>contracts, SOWs, POs</Meta></SecHead>
            <DocumentsList documents={invoiceDocuments(store, invoice)} disabled={disabled} empty="Nothing linked. Link the contract or SOW this invoice bills against; the client’s documents show here too."
              onLink={kind => p.linkDocument({ invoiceId: invoice.id }, kind)} onOpen={doc => p.openDocument(doc.path, doc.name)} onUnlink={doc => p.unlinkDocument({ invoiceId: invoice.id }, doc.id)} />
          </Sec>
          <Sec>
            <SecHead><h3>Versions</h3><span className="sp" /><Meta>{invoice.versions.length}</Meta></SecHead>
            {invoice.versions.map((candidate, i) => (
              <Card key={candidate.id} {...agentRefs(`${label} · version ${i + 1}`, versionRefs(candidate.id))} role="button" tabIndex={0} aria-current={candidate.id === version.id ? 'true' : undefined} style={{ padding: '9px 12px', display: 'flex', alignItems: 'center', gap: 10, cursor: 'pointer', ...(candidate.id === version.id ? { background: 'var(--p-chosen)', boxShadow: 'var(--p-chosen-edge)', borderColor: 'transparent', borderRadius: 0 } : {}) }} onClick={() => p.selectVersion(candidate.id)} onKeyDown={event => { if (event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); p.selectVersion(candidate.id) } }}>
                <Chip $tone={candidate.id === invoice.currentVersionId ? 'acc' : 'neutral'}>{candidate.id === invoice.currentVersionId ? 'Current' : 'Superseded'}</Chip>
                <div style={{ minWidth: 0, flex: 1 }}><div style={{ fontWeight: 600 }}>Version {i + 1}</div><Hint>{shortDate(candidate.issuedAt.slice(0, 10))} · {formatMoney(calculateInvoice(candidate.content).total, candidate.content.currency)}{candidate.changeNote ? ` · ${candidate.changeNote}` : ''}</Hint></div>
                <Btn $quiet $sm disabled={disabled} onClick={event => { event.stopPropagation(); void p.download({ kind: 'downloadVersion', versionId: candidate.id }) }}>PDF</Btn>
              </Card>
            ))}
            <Hint>A correction keeps this number and adds a version with a change note. Earlier versions stay downloadable, labelled superseded.</Hint>
          </Sec>
          <Sec>
            <SecHead><h3>Do next</h3></SecHead>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
              <Btn disabled={disabled} onClick={p.copyInvoice}>New invoice from this</Btn>
              {!superseded ? <Btn disabled={disabled} onClick={() => p.download({ kind: 'reissue' })} title="The same PDF again; records a reissue, claims no delivery">Reissue same PDF</Btn> : null}
              <Btn disabled={disabled} onClick={p.openAssistant} title="Ask the assistant to draft a reminder or a cover mail with this PDF">Ask the assistant</Btn>
              {invoice.historical ? <Btn disabled={disabled} onClick={p.importHistoricalPdf}>{invoice.historicalPdf ? 'Replace original PDF' : 'Attach original PDF'}</Btn> : null}
            </div>
            {invoice.historical ? (
              <Callout $tone="info"><Icon.info /><span><b>Historical record.</b> Entered by hand and not checked against an original.{invoice.historicalPdf ? <> Original attached as an unverified reference: {store.assets[invoice.historicalPdf.assetId]?.name}. <LinkBtn disabled={disabled} onClick={() => p.download({ kind: 'downloadHistoricalReference' })}>Download original</LinkBtn> · <LinkBtn disabled={disabled} onClick={p.removeHistoricalPdf}>Remove reference</LinkBtn></> : ' No original PDF attached.'}</span></Callout>
            ) : null}
          </Sec>
          <Sec style={{ flex: '1 1 auto' }}>
            <SecHead><h3>Details</h3></SecHead>
            <div style={{ display: 'grid', gridTemplateColumns: 'auto 1fr', gap: '6px 14px', fontSize: 12.5 }}>
              <Meta>Client</Meta><span>{c.recipient.name}{c.clientId && store.clients[c.clientId] ? <> · <LinkBtn $acc onClick={() => p.selectClient(c.clientId!)}>directory</LinkBtn></> : null}</span>
              {c.reference ? <><Meta>Reference</Meta><span>{c.reference}</span></> : null}
              <Meta>Dated</Meta><span>{longDate(c.invoiceDate)}</span>
              <Meta>Lines</Meta><span>{c.lineItems.length} · <Money amount={calculation.total} currency={c.currency} /></span>
              {source ? <><Meta>Source</Meta><span><LinkBtn $acc onClick={() => p.openInvoice(source.id, undefined, invoice.source?.versionId)}>Copied from {p.labelFor(source.id)}</LinkBtn></span></> : null}
              <Meta>History</Meta><span>{[...invoice.history].sort((a, b) => b.at.localeCompare(a.at)).slice(0, 8).map(entry => <div key={entry.id}><Hint>{shortDate(entry.at.slice(0, 10))}</Hint> {historyWords(entry.kind)}{entry.note ? <Hint> · {entry.note}</Hint> : null}</div>)}</span>
            </div>
          </Sec>
        </Panel>
      </Body>
    </>
  )
}

function historyWords(kind: string): string {
  return ({
    issued: 'Issued',
    corrected: 'Correction published',
    reissued: 'PDF reissued',
    historical: 'Registered as historical',
    referenceChanged: 'Original reference changed',
    sent: 'Marked sent',
    paid: 'Marked paid',
    unmarked: 'Mark cleared',
    partialPayment: 'Payment recorded',
    credited: 'Credit note issued',
  } as Record<string, string>)[kind] ?? kind
}
