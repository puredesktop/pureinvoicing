import { useEffect, useRef, useState } from 'react'
import type { InvoiceProduct } from '../../hooks/useInvoiceProduct'
import { calculateInvoice } from '../../lib/invoices/calculations'
import { COMMON_CURRENCIES, localToday } from '../../lib/invoices/defaults'
import { TERMS_PRESETS, termsLabel } from '../../lib/invoices/lifecycle'
import { formatMoney } from '../../lib/invoices/money'
import { validatePaymentLinkUrl } from '../../lib/invoices/paymentLinks'
import {
  cadenceLabel,
  dueSchedules,
  previewUpcomingDates,
  RECURRING_CADENCES,
  scheduleDueState,
} from '../../lib/invoices/recurring'
import type { InvoiceStore, LineItem, RecurringCadence, RecurringSchedule } from '../../lib/invoices/types'
import { Icon, longDate, shortDate } from './bits'
import {
  Area,
  Body,
  Btn,
  Callout,
  Card,
  Chip,
  Dot,
  Field,
  Grid,
  Hint,
  IconBtn,
  Input,
  Kicker,
  LineGrid,
  Main,
  Meta,
  Mono,
  Panel,
  Rail,
  RailRow,
  Sec,
  SecHead,
  Select,
  TopBar,
} from './deskStyles'
import { PaymentLinkFix } from './PaymentLinkFix'

const PER_RUN: Partial<Record<RecurringCadence, string>> = { monthly: 'per month', quarterly: 'per quarter', annual: 'per year' }

interface ScheduleFormState {
  id?: string
  title: string
  clientId: string
  recipientName: string
  recipientAddress: string
  recipientEmail: string
  currency: string
  cadence: RecurringCadence
  startDate: string
  nextRunDate: string
  termsDays: string
  notes: string
  paymentLinkUrl: string
  lineItems: { description: string; quantity: string; unitPrice: string; taxPercent: string }[]
}

function emptyForm(store: InvoiceStore): ScheduleFormState {
  const today = localToday()
  return {
    title: '',
    clientId: '',
    recipientName: '',
    recipientAddress: '',
    recipientEmail: '',
    currency: 'EUR',
    cadence: 'monthly',
    startDate: today,
    nextRunDate: today,
    termsDays: String(store.business.defaultTermsDays ?? 14),
    notes: '',
    paymentLinkUrl: store.business.defaultPaymentLinkUrl ?? '',
    lineItems: [{ description: 'Monthly retainer', quantity: '1', unitPrice: '1500', taxPercent: '0' }],
  }
}

function formFromSchedule(schedule: RecurringSchedule): ScheduleFormState {
  return {
    id: schedule.id,
    title: schedule.title,
    clientId: schedule.clientId ?? '',
    recipientName: schedule.recipient.name,
    recipientAddress: schedule.recipient.address,
    recipientEmail: schedule.recipient.email ?? '',
    currency: schedule.currency,
    cadence: schedule.cadence,
    startDate: schedule.startDate,
    nextRunDate: schedule.nextRunDate,
    termsDays: schedule.termsDays === null ? 'custom' : String(schedule.termsDays),
    notes: schedule.notes,
    paymentLinkUrl: schedule.paymentLinkUrl ?? '',
    lineItems: schedule.lineItems.map(line => ({
      description: line.description,
      quantity: String(line.quantity ?? 1),
      unitPrice: String(line.unitPrice ?? 0),
      taxPercent: String(line.taxPercent ?? 0),
    })),
  }
}

/**
 * Recurring Draft Schedules: define monthly, quarterly, or annual schedules and stage
 * human-reviewed Draft Invoices on due dates. Drafts are NEVER auto-finalized or auto-sent.
 */
export function RecurringView({
  product: p,
  store,
  disabled,
}: {
  product: InvoiceProduct
  store: InvoiceStore
  disabled: boolean
}): React.ReactElement {
  const schedules = Object.values(store.recurringSchedules ?? {}).sort(
    (a, b) => (a.status === b.status ? a.nextRunDate.localeCompare(b.nextRunDate) : a.status === 'active' ? -1 : 1),
  )
  const due = dueSchedules(store)
  const selected = p.selectedScheduleId ? store.recurringSchedules?.[p.selectedScheduleId] : undefined
  const [creating, setCreating] = useState(false)
  const [form, setForm] = useState<ScheduleFormState>(() => (selected ? formFromSchedule(selected) : emptyForm(store)))
  const baselineRef = useRef<ScheduleFormState | null>(selected ? formFromSchedule(selected) : null)

  useEffect(() => {
    if (creating) {
      baselineRef.current = null
      return
    }
    if (!selected) {
      baselineRef.current = null
      setForm(emptyForm(store))
      return
    }
    const incoming = formFromSchedule(selected)
    const prevBase = baselineRef.current
    if (!prevBase || prevBase.id !== incoming.id) {
      baselineRef.current = incoming
      setForm(incoming)
      return
    }
    // Merge concurrent remote updates only into untouched fields so unsaved local edits survive background syncs.
    setForm(current => ({
      ...current,
      id: incoming.id,
      title: current.title === prevBase.title ? incoming.title : current.title,
      clientId: current.clientId === prevBase.clientId ? incoming.clientId : current.clientId,
      recipientName: current.recipientName === prevBase.recipientName ? incoming.recipientName : current.recipientName,
      recipientAddress: current.recipientAddress === prevBase.recipientAddress ? incoming.recipientAddress : current.recipientAddress,
      recipientEmail: current.recipientEmail === prevBase.recipientEmail ? incoming.recipientEmail : current.recipientEmail,
      currency: current.currency === prevBase.currency ? incoming.currency : current.currency,
      cadence: current.cadence === prevBase.cadence ? incoming.cadence : current.cadence,
      startDate: current.startDate === prevBase.startDate ? incoming.startDate : current.startDate,
      nextRunDate: current.nextRunDate === prevBase.nextRunDate ? incoming.nextRunDate : current.nextRunDate,
      termsDays: current.termsDays === prevBase.termsDays ? incoming.termsDays : current.termsDays,
      notes: current.notes === prevBase.notes ? incoming.notes : current.notes,
      paymentLinkUrl: current.paymentLinkUrl === prevBase.paymentLinkUrl ? incoming.paymentLinkUrl : current.paymentLinkUrl,
      lineItems: JSON.stringify(current.lineItems) === JSON.stringify(prevBase.lineItems) ? incoming.lineItems : current.lineItems,
    }))
    baselineRef.current = incoming
  }, [selected?.id, selected?.updatedAt, creating])

  const clients = Object.values(store.clients).sort((a, b) => a.name.localeCompare(b.name))
  const linkValidation = validatePaymentLinkUrl(form.paymentLinkUrl)

  const parsedLines: LineItem[] = form.lineItems.map(l => ({
    description: l.description,
    quantity: l.quantity.trim() === '' ? null : Number(l.quantity),
    unitPrice: l.unitPrice.trim() === '' ? null : Number(l.unitPrice),
    taxPercent: l.taxPercent.trim() === '' ? 0 : Number(l.taxPercent),
  }))

  const draftPreviewCalc = calculateInvoice({
    sender: store.business,
    recipient: { name: form.recipientName || 'Client', address: form.recipientAddress || 'Address' },
    invoiceDate: form.nextRunDate || localToday(),
    dueDate: form.nextRunDate || localToday(),
    reference: form.title,
    currency: form.currency,
    lineItems: parsedLines,
    notes: form.notes,
    paymentInstructions: store.business.defaultPaymentInstructions,
    presentation: store.template,
  })

  const upcomingDates = previewUpcomingDates(
    { startDate: form.startDate, nextRunDate: form.nextRunDate, cadence: form.cadence },
    4,
  )

  const formValid =
    !!form.title.trim() &&
    !!form.recipientName.trim() &&
    !!form.startDate &&
    !!form.nextRunDate &&
    linkValidation.valid &&
    parsedLines.length > 0 &&
    parsedLines.every(l => l.description.trim() && l.quantity !== null && l.quantity > 0 && l.unitPrice !== null && l.unitPrice >= 0)

  const pickClient = (clientId: string) => {
    const client = store.clients[clientId]
    if (!client) {
      setForm(prev => ({ ...prev, clientId: '' }))
      return
    }
    setForm(prev => ({
      ...prev,
      clientId: client.id,
      recipientName: client.name,
      recipientAddress: client.billingAddress,
      recipientEmail: client.email ?? '',
      currency: client.currency ?? prev.currency,
      termsDays: client.termsDays !== undefined ? String(client.termsDays) : prev.termsDays,
    }))
  }

  const saveForm = () => {
    if (!formValid) return
    const nextRecipient = {
      name: form.recipientName.trim(),
      address: form.recipientAddress.trim(),
      ...(form.recipientEmail.trim() ? { email: form.recipientEmail.trim() } : {}),
    }
    const nextTermsDays = form.termsDays === 'custom' ? null : Number(form.termsDays)
    const nextLink = form.paymentLinkUrl.trim() || undefined

    if (!creating && selected) {
      // Send only fields that changed so concurrent updates (e.g. nextRunDate advanced by another copy) are preserved,
      // using explicit null when clearing optional clientId or paymentLinkUrl.
      const patch: import('../../lib/invoices/recurring').RecurringSchedulePatch = {}
      if (form.title.trim() !== selected.title) patch.title = form.title
      if ((form.clientId || undefined) !== selected.clientId) patch.clientId = form.clientId ? form.clientId : null
      if (JSON.stringify(nextRecipient) !== JSON.stringify(selected.recipient)) patch.recipient = nextRecipient
      if (form.currency !== selected.currency) patch.currency = form.currency
      if (JSON.stringify(parsedLines) !== JSON.stringify(selected.lineItems)) patch.lineItems = parsedLines
      if (form.cadence !== selected.cadence) patch.cadence = form.cadence
      if (form.startDate !== selected.startDate) patch.startDate = form.startDate
      if (form.nextRunDate !== selected.nextRunDate) patch.nextRunDate = form.nextRunDate
      if (nextTermsDays !== selected.termsDays) patch.termsDays = nextTermsDays
      if (form.notes !== selected.notes) patch.notes = form.notes
      if (nextLink !== selected.paymentLinkUrl) patch.paymentLinkUrl = nextLink ?? null
      void p.updateRecurringSchedule(selected.id, patch)
      return
    }

    setCreating(false)
    void p.saveRecurringSchedule({
      mode: 'create',
      title: form.title,
      clientId: form.clientId || undefined,
      recipient: nextRecipient,
      currency: form.currency,
      lineItems: parsedLines,
      cadence: form.cadence,
      startDate: form.startDate,
      nextRunDate: form.nextRunDate,
      termsDays: nextTermsDays,
      notes: form.notes,
      paymentLinkUrl: nextLink,
    })
  }

  const startNew = () => {
    setCreating(true)
    setForm(emptyForm(store))
    void p.openSchedule(null)
  }

  const scheduleTotal = (schedule: RecurringSchedule) => {
    const calc = calculateInvoice({
      sender: store.business,
      recipient: schedule.recipient,
      invoiceDate: schedule.nextRunDate,
      dueDate: schedule.nextRunDate,
      reference: schedule.title,
      currency: schedule.currency,
      lineItems: schedule.lineItems,
      notes: schedule.notes,
      paymentInstructions: schedule.paymentInstructions ?? store.business.defaultPaymentInstructions,
      presentation: store.template,
    })
    return formatMoney(calc.total, schedule.currency)
  }

  const linkedDrafts = selected
    ? Object.values(store.drafts)
        .filter(d => d.sourceScheduleId === selected.id)
        .sort((a, b) => (b.scheduledForDate ?? b.createdAt).localeCompare(a.scheduledForDate ?? a.createdAt))
    : []

  return (
    <>
      <TopBar as="div" style={{ height: 44, background: 'transparent' }}>
        <Kicker>Recurring draft schedules</Kicker>
        <Chip $tone={due.length > 0 ? 'warn' : 'ok'}>
          {due.length > 0 ? `${due.length} due now` : 'All caught up'}
        </Chip>
        <Meta style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>Drafts for your review — never issued or sent on their own</Meta>
        <span style={{ flex: 1 }} />
        <Btn disabled={disabled} onClick={startNew}><Icon.plus />New schedule</Btn>
        <Btn
          $acc
          disabled={disabled || due.length === 0}
          onClick={() => void p.stageDueRecurringDrafts()}
        >
          <Icon.check />Stage due drafts{due.length > 0 ? ` (${due.length})` : ''}
        </Btn>
      </TopBar>

      <Body>
        <Rail aria-label="Recurring schedules" data-list="" style={{ width: 300, flex: '0 0 300px' }}>
          <Kicker style={{ padding: '4px 10px 6px' }}>Schedules · {schedules.length}</Kicker>
          {schedules.length === 0 ? (
            <Card style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 6 }}>
              <strong>No recurring schedules yet</strong>
              <Hint>Create a monthly, quarterly, or annual retainer schedule. Due runs stage reviewable draft invoices instead of auto-sending.</Hint>
            </Card>
          ) : (
            schedules.map(schedule => {
              const dueInfo = scheduleDueState(schedule)
              const active = !creating && selected?.id === schedule.id
              return (
                <RailRow
                  key={schedule.id}
                  $on={active}
                  style={{ height: 'auto', padding: '9px 10px', alignItems: 'flex-start' }}
                  onClick={() => { setCreating(false); void p.openSchedule(schedule.id) }}
                >
                  <Dot
                    style={{ marginTop: 5 }}
                    $color={
                      schedule.status === 'paused'
                        ? 'var(--d-faint)'
                        : dueInfo.overdueDays > 0
                          ? 'var(--d-bad-ink)'
                          : dueInfo.dueToday
                            ? 'var(--d-warn-ink)'
                            : 'var(--d-ok-ink)'
                    }
                  />
                  <div style={{ minWidth: 0, flex: 1, display: 'flex', flexDirection: 'column', gap: 2 }}>
                    <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
                      <span className="name" style={{ fontWeight: 600 }}>{schedule.title}</span>
                      <Mono style={{ flex: '0 0 auto', marginLeft: 'auto', fontSize: 12, fontWeight: 500 }}>{scheduleTotal(schedule)}</Mono>
                    </div>
                    <Hint style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {schedule.recipient.name} · {cadenceLabel(schedule.cadence)}
                    </Hint>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 2, flexWrap: 'wrap' }}>
                      {schedule.status === 'paused' ? (
                        <Chip>Paused</Chip>
                      ) : dueInfo.overdueDays > 0 ? (
                        <Chip $tone="bad">{dueInfo.label}</Chip>
                      ) : dueInfo.dueToday ? (
                        <Chip $tone="warn">Due today</Chip>
                      ) : (
                        <Chip $tone="ok">Next {shortDate(schedule.nextRunDate)}</Chip>
                      )}
                    </div>
                  </div>
                </RailRow>
              )
            })
          )}
        </Rail>

        <Main style={{ overflow: 'auto' }}>
          {due.length > 0 ? (
            <Callout $tone="warn" style={{ alignItems: 'center' }}>
              <Icon.clock />
              <span>
                <b>{due.length} schedule{due.length === 1 ? ' is' : 's are'} due.</b> Staging adds {due.length === 1 ? 'a draft' : 'drafts'} to your invoices for review and moves each next run date on. Nothing is issued or emailed.
              </span>
              <span className="sp" />
              <Btn $acc $sm disabled={disabled} onClick={() => void p.stageDueRecurringDrafts()}>Stage {due.length} draft{due.length === 1 ? '' : 's'}</Btn>
            </Callout>
          ) : null}

          <Panel $strong style={{ flex: '0 0 auto' }}>
            <Sec>
              <SecHead>
                <h3>{creating || !selected ? 'Create recurring draft schedule' : selected.title}</h3>
                {!creating && selected ? (
                  <Chip $tone={selected.status === 'active' ? (scheduleDueState(selected).due ? 'warn' : 'ok') : 'neutral'}>
                    {selected.status === 'paused' ? 'Paused' : scheduleDueState(selected).label}
                  </Chip>
                ) : null}
                <span className="sp" />
                {!creating && selected ? (
                  <>
                    {selected.status === 'active' && scheduleDueState(selected).due ? (
                      <Btn $acc $sm disabled={disabled} onClick={() => void p.stageDueRecurringDrafts({ scheduleId: selected.id })}>Stage due draft</Btn>
                    ) : null}
                    <Btn $sm disabled={disabled} onClick={() => void p.toggleRecurringSchedule(selected.id)}>
                      {selected.status === 'active' ? 'Pause' : 'Resume'}
                    </Btn>
                    <Btn $quiet $sm $danger disabled={disabled} onClick={() => void p.deleteRecurringSchedule(selected.id)}>Delete</Btn>
                  </>
                ) : null}
              </SecHead>

              <Grid $cols="1.4fr 1fr 1fr">
                <Field>
                  <span>Schedule name</span>
                  <Input value={form.title} placeholder="e.g. Monthly Advisory Retainer" onChange={e => setForm(prev => ({ ...prev, title: e.target.value }))} />
                </Field>
                <Field>
                  <span>Cadence</span>
                  <Select value={form.cadence} onChange={e => setForm(prev => ({ ...prev, cadence: e.target.value as RecurringCadence }))}>
                    {RECURRING_CADENCES.map(c => <option key={c.id} value={c.id}>{c.label}</option>)}
                  </Select>
                </Field>
                <Field>
                  <span>Directory client (optional)</span>
                  <Select value={form.clientId} onChange={e => pickClient(e.target.value)}>
                    <option value="">Custom client details</option>
                    {clients.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                  </Select>
                </Field>
              </Grid>

              <Grid $cols="1fr 1fr 1fr">
                <Field>
                  <span>Client name</span>
                  <Input value={form.recipientName} placeholder="Client organisation" onChange={e => setForm(prev => ({ ...prev, recipientName: e.target.value }))} />
                </Field>
                <Field>
                  <span>Client email</span>
                  <Input type="email" value={form.recipientEmail} placeholder="accounts@client.com" onChange={e => setForm(prev => ({ ...prev, recipientEmail: e.target.value }))} />
                </Field>
                <Field>
                  <span>Currency</span>
                  <Select value={form.currency} onChange={e => setForm(prev => ({ ...prev, currency: e.target.value }))}>
                    {COMMON_CURRENCIES.map(code => <option key={code} value={code}>{code}</option>)}
                  </Select>
                </Field>
              </Grid>

              <Field>
                <span>Client billing address</span>
                <Area style={{ minHeight: 52 }} value={form.recipientAddress} placeholder={'Street\nCity, postcode'} onChange={e => setForm(prev => ({ ...prev, recipientAddress: e.target.value }))} />
              </Field>

              <Grid $cols="1fr 1fr 1fr">
                <Field>
                  <span>Start date (anchor day)</span>
                  <Input
                    type="date"
                    value={form.startDate}
                    onChange={e => {
                      const val = e.target.value
                      setForm(prev => ({ ...prev, startDate: val, nextRunDate: creating || !selected ? val : prev.nextRunDate }))
                    }}
                  />
                </Field>
                <Field>
                  <span>Next run date</span>
                  <Input type="date" value={form.nextRunDate} onChange={e => setForm(prev => ({ ...prev, nextRunDate: e.target.value }))} />
                </Field>
                <Field>
                  <span>Payment terms</span>
                  <Select value={form.termsDays} onChange={e => setForm(prev => ({ ...prev, termsDays: e.target.value }))}>
                    {TERMS_PRESETS.map(preset => <option key={preset.days} value={preset.days}>{preset.label}</option>)}
                    <option value="custom">Custom (no auto due date)</option>
                  </Select>
                </Field>
              </Grid>

              {upcomingDates.length > 0 ? (
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', padding: '8px 10px', border: '1px solid var(--d-line)', background: 'var(--n-sheet)', borderRadius: 3 }}>
                  <Kicker style={{ marginRight: 2 }}>Next runs</Kicker>
                  {upcomingDates.map((d, idx) => (
                    <Chip key={`${d}-${idx}`} $tone={idx === 0 && d <= localToday() ? 'warn' : 'neutral'}>
                      {longDate(d)}
                    </Chip>
                  ))}
                  <span style={{ flex: 1 }} />
                  <Meta>{form.termsDays === 'custom' ? 'Custom due date' : termsLabel(Number(form.termsDays))}</Meta>
                </div>
              ) : null}
            </Sec>

            <Sec>
              <SecHead>
                <h3>Line items</h3>
                <span className="sp" />
                <span style={{ display: 'inline-flex', alignItems: 'baseline', gap: 6, whiteSpace: 'nowrap' }}>
                  <Mono style={{ fontWeight: 600 }}>{formatMoney(draftPreviewCalc.total, form.currency)}</Mono>
                  <Meta>{PER_RUN[form.cadence] ?? `/ ${cadenceLabel(form.cadence).toLowerCase()}`}</Meta>
                </span>
                <Btn type="button" $sm onClick={() => setForm(prev => ({ ...prev, lineItems: [...prev.lineItems, { description: '', quantity: '1', unitPrice: '0', taxPercent: '0' }] }))}><Icon.plus />Add line</Btn>
              </SecHead>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {form.lineItems.map((line, i) => (
                  <LineGrid key={i} $first={i === 0}>
                    <Field><span>Description</span><Input value={line.description} placeholder="Retainer or recurring service" onChange={e => setForm(prev => ({ ...prev, lineItems: prev.lineItems.map((r, idx) => idx === i ? { ...r, description: e.target.value } : r) }))} /></Field>
                    <Field><span>Qty</span><Input inputMode="decimal" style={{ textAlign: 'right' }} value={line.quantity} onChange={e => setForm(prev => ({ ...prev, lineItems: prev.lineItems.map((r, idx) => idx === i ? { ...r, quantity: e.target.value } : r) }))} /></Field>
                    <Field><span>Rate ({form.currency})</span><Input inputMode="decimal" style={{ textAlign: 'right' }} value={line.unitPrice} onChange={e => setForm(prev => ({ ...prev, lineItems: prev.lineItems.map((r, idx) => idx === i ? { ...r, unitPrice: e.target.value } : r) }))} /></Field>
                    <Field><span>Tax %</span><Input inputMode="decimal" style={{ textAlign: 'right' }} value={line.taxPercent} onChange={e => setForm(prev => ({ ...prev, lineItems: prev.lineItems.map((r, idx) => idx === i ? { ...r, taxPercent: e.target.value } : r) }))} /></Field>
                    <IconBtn type="button" disabled={form.lineItems.length <= 1} aria-label={`Remove line ${i + 1}`} title="Remove line" onClick={() => setForm(prev => ({ ...prev, lineItems: prev.lineItems.filter((_, idx) => idx !== i) }))}><Icon.trash /></IconBtn>
                  </LineGrid>
                ))}
              </div>
              <Grid $cols="1fr 1fr">
                <Field>
                  <span>Note to client</span>
                  <Input value={form.notes} placeholder="Printed under totals on staged drafts" onChange={e => setForm(prev => ({ ...prev, notes: e.target.value }))} />
                </Field>
                <Field>
                  <span>Online payment link (optional https://)</span>
                  <Input
                    value={form.paymentLinkUrl}
                    aria-invalid={!linkValidation.valid}
                    placeholder="https://buy.stripe.com/..."
                    onChange={e => setForm(prev => ({ ...prev, paymentLinkUrl: e.target.value }))}
                  />
                  <PaymentLinkFix
                    value={form.paymentLinkUrl}
                    check={linkValidation}
                    fallback={store.business.defaultPaymentLinkUrl}
                    onChange={next => setForm(prev => ({ ...prev, paymentLinkUrl: next }))}
                  />
                </Field>
              </Grid>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                <Hint style={{ flex: '1 1 240px', minWidth: 0 }}>{formValid ? 'Saving never issues an invoice. When a run is due, Stage due drafts adds a draft for your review.' : !form.title.trim() ? 'Name the schedule to save it.' : !form.recipientName.trim() ? 'Add the client name to save it.' : !linkValidation.valid ? 'Fix or clear the payment link to save it.' : 'Every line needs a description, a quantity above zero and a rate.'}</Hint>
                <Btn $acc disabled={disabled || !formValid} onClick={saveForm} style={{ marginLeft: 'auto' }}>
                  <Icon.check />{creating || !selected ? 'Create schedule' : 'Save changes'}
                </Btn>
              </div>
            </Sec>

            {!creating && selected ? (
              <Sec>
                <SecHead>
                  <h3>Staged drafts awaiting human review</h3>
                  <span className="sp" />
                  <Meta>{linkedDrafts.length} open draft{linkedDrafts.length === 1 ? '' : 's'}</Meta>
                </SecHead>
                {linkedDrafts.length === 0 ? (
                  <Hint>No unissued drafts from this schedule right now.{selected.lastRunDate ? ` Last staged for ${longDate(selected.lastRunDate)}.` : ''}</Hint>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    {linkedDrafts.map(draft => (
                      <Card key={draft.id} style={{ padding: '9px 12px', display: 'flex', alignItems: 'center', gap: '6px 10px', flexWrap: 'wrap' }}>
                        <Chip $tone="warn">Needs review</Chip>
                        <div style={{ minWidth: 0, flex: '1 1 180px' }}>
                          <div style={{ fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{draft.content.reference || selected.title}</div>
                          <Hint>For {longDate(draft.scheduledForDate ?? draft.content.invoiceDate)} · <Mono>{formatMoney(calculateInvoice(draft.content).total, draft.content.currency)}</Mono></Hint>
                        </div>
                        <Btn $sm onClick={() => void p.openDraft(draft.id)}>Review draft</Btn>
                      </Card>
                    ))}
                  </div>
                )}
              </Sec>
            ) : null}
          </Panel>
        </Main>
      </Body>
    </>
  )
}
