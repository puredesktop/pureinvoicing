import { validDate } from './calculations'
import { localToday, newId, supportedCurrencies } from './defaults'
import { termsDueDate } from './lifecycle'
import { validatePaymentLinkUrl } from './paymentLinks'
import type {
  Draft,
  InvoiceContent,
  InvoiceStore,
  LineItem,
  Party,
  RecurringCadence,
  RecurringSchedule,
  RecurringScheduleStatus,
} from './types'

export const RECURRING_CADENCES: ReadonlyArray<{ id: RecurringCadence; label: string; months: number }> = [
  { id: 'monthly', label: 'Monthly', months: 1 },
  { id: 'quarterly', label: 'Quarterly', months: 3 },
  { id: 'annual', label: 'Annual', months: 12 },
]

export function cadenceLabel(cadence: RecurringCadence): string {
  return RECURRING_CADENCES.find(c => c.id === cadence)?.label ?? cadence
}

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate()
}

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

function parseIsoDay(iso: string): [number, number, number] {
  const [y, m, d] = iso.split('-').map(Number)
  return [y, m, d]
}

function daysBetween(from: string, to: string): number {
  const [fy, fm, fd] = parseIsoDay(from)
  const [ty, tm, td] = parseIsoDay(to)
  return Math.round((Date.UTC(ty, tm - 1, td) - Date.UTC(fy, fm - 1, fd)) / 86_400_000)
}

/**
 * Deterministic calendar advancement for monthly, quarterly, and annual cadences.
 * Preserves the schedule's anchor day across shorter months (e.g. Jan 31 → Feb 28/29 → Mar 31 → Apr 30 → May 31,
 * and leap day Feb 29 → Feb 28 → Feb 29).
 */
export function advanceScheduleDate(currentDate: string, cadence: RecurringCadence, anchorDay?: number): string {
  if (!validDate(currentDate)) throw new Error(`Invalid schedule date "${currentDate}".`)
  const step = RECURRING_CADENCES.find(c => c.id === cadence)?.months
  if (!step) throw new Error(`Unsupported cadence "${cadence}".`)
  const [year, month, day] = parseIsoDay(currentDate)
  const targetDay = anchorDay ?? day
  const totalMonths = year * 12 + (month - 1) + step
  const nextYear = Math.floor(totalMonths / 12)
  const nextMonth = (totalMonths % 12) + 1
  const clampedDay = Math.min(targetDay, daysInMonth(nextYear, nextMonth))
  return `${String(nextYear).padStart(4, '0')}-${pad2(nextMonth)}-${pad2(clampedDay)}`
}

/** Preview the next N upcoming scheduled run dates (deterministic, starting at nextRunDate). */
export function previewUpcomingDates(
  schedule: Pick<RecurringSchedule, 'startDate' | 'nextRunDate' | 'cadence'>,
  count = 4,
): string[] {
  if (!validDate(schedule.nextRunDate) || count < 1) return []
  const anchorDay = validDate(schedule.startDate) ? parseIsoDay(schedule.startDate)[2] : parseIsoDay(schedule.nextRunDate)[2]
  const out: string[] = [schedule.nextRunDate]
  let cursor = schedule.nextRunDate
  for (let i = 1; i < count; i++) {
    cursor = advanceScheduleDate(cursor, schedule.cadence, anchorDay)
    out.push(cursor)
  }
  return out
}

export interface ScheduleDueState {
  due: boolean
  overdueDays: number
  dueToday: boolean
  daysUntilNext: number
  label: string
}

export function scheduleDueState(schedule: RecurringSchedule, today: string = localToday()): ScheduleDueState {
  if (schedule.status !== 'active') {
    return { due: false, overdueDays: 0, dueToday: false, daysUntilNext: daysBetween(today, schedule.nextRunDate), label: 'Paused' }
  }
  const diff = daysBetween(today, schedule.nextRunDate)
  if (diff < 0) {
    const overdueDays = -diff
    return {
      due: true,
      overdueDays,
      dueToday: false,
      daysUntilNext: diff,
      label: `Overdue ${overdueDays} day${overdueDays === 1 ? '' : 's'}`,
    }
  }
  if (diff === 0) {
    return { due: true, overdueDays: 0, dueToday: true, daysUntilNext: 0, label: 'Due today' }
  }
  return {
    due: false,
    overdueDays: 0,
    dueToday: false,
    daysUntilNext: diff,
    label: `In ${diff} day${diff === 1 ? '' : 's'}`,
  }
}

export function dueSchedules(store: InvoiceStore, today: string = localToday()): RecurringSchedule[] {
  return Object.values(store.recurringSchedules ?? {})
    .filter(s => s.status === 'active' && s.nextRunDate <= today)
    .sort((a, b) => a.nextRunDate.localeCompare(b.nextRunDate) || a.title.localeCompare(b.title))
}

export interface SaveRecurringScheduleInput {
  id?: string
  /** When 'update', refuses to recreate a schedule that was deleted in another copy. */
  mode?: 'create' | 'update'
  title: string
  clientId?: string
  recipient: Party
  currency: string
  lineItems: LineItem[]
  cadence: RecurringCadence
  startDate: string
  nextRunDate?: string
  termsDays: number | null
  notes?: string
  paymentInstructions?: string
  paymentLinkUrl?: string
  status?: RecurringScheduleStatus
}

export type RecurringSchedulePatch = Partial<Omit<SaveRecurringScheduleInput, 'id' | 'mode' | 'clientId' | 'paymentLinkUrl'>> & {
  /** Pass null to explicitly clear clientId; omit/undefined to preserve existing. */
  clientId?: string | null
  /** Pass null to explicitly clear paymentLinkUrl; omit/undefined to preserve existing. */
  paymentLinkUrl?: string | null
}

export function saveRecurringSchedule(
  store: InvoiceStore,
  input: SaveRecurringScheduleInput,
  now: string = new Date().toISOString(),
): { store: InvoiceStore; schedule: RecurringSchedule } {
  const title = input.title.trim()
  if (!title) throw new Error('Enter a name for the recurring schedule.')
  if (!input.recipient.name.trim()) throw new Error('Enter a client name for the recurring schedule.')
  if (!RECURRING_CADENCES.some(c => c.id === input.cadence)) throw new Error('Choose monthly, quarterly, or annual cadence.')
  if (!validDate(input.startDate)) throw new Error('Enter a valid start date (YYYY-MM-DD).')
  const nextRunDate = input.nextRunDate ?? input.startDate
  if (!validDate(nextRunDate)) throw new Error('Enter a valid next run date (YYYY-MM-DD).')
  if (!supportedCurrencies.includes(input.currency)) throw new Error('Choose a supported currency.')
  if (!input.lineItems.length) throw new Error('Add at least one line item to the recurring schedule.')
  for (const line of input.lineItems) {
    if (!line.description.trim()) throw new Error('Every recurring line item needs a description.')
    if (line.quantity === null || !Number.isFinite(line.quantity) || line.quantity <= 0) throw new Error('Line quantity must be greater than zero.')
    if (line.unitPrice === null || !Number.isFinite(line.unitPrice) || line.unitPrice < 0) throw new Error('Line unit price cannot be negative.')
  }
  if (input.termsDays !== null && (!Number.isInteger(input.termsDays) || input.termsDays < 0)) {
    throw new Error('Payment terms must be a non-negative whole number of days.')
  }
  const linkCheck = validatePaymentLinkUrl(input.paymentLinkUrl)
  if (!linkCheck.valid) throw new Error(linkCheck.error!)

  const id = input.id ?? newId()
  const existing = store.recurringSchedules?.[id]
  if (input.mode === 'update' && !existing) {
    throw new Error('Recurring schedule was deleted in another window and cannot be updated.')
  }
  const schedule: RecurringSchedule = {
    id,
    title,
    ...(input.clientId ? { clientId: input.clientId } : {}),
    recipient: structuredClone(input.recipient),
    currency: input.currency,
    lineItems: structuredClone(input.lineItems),
    cadence: input.cadence,
    startDate: input.startDate,
    nextRunDate,
    termsDays: input.termsDays,
    notes: input.notes ?? '',
    ...(input.paymentInstructions !== undefined ? { paymentInstructions: input.paymentInstructions } : {}),
    ...(linkCheck.url ? { paymentLinkUrl: linkCheck.url } : {}),
    status: input.status ?? existing?.status ?? 'active',
    stagedDraftIds: existing?.stagedDraftIds ?? [],
    ...(existing?.stagedRunDates ? { stagedRunDates: existing.stagedRunDates } : {}),
    ...(existing?.lastStagedAt ? { lastStagedAt: existing.lastStagedAt } : {}),
    ...(existing?.lastRunDate ? { lastRunDate: existing.lastRunDate } : {}),
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  }
  return {
    store: {
      ...store,
      recurringSchedules: { ...store.recurringSchedules, [id]: schedule },
    },
    schedule,
  }
}

/**
 * Patch only changed fields onto the latest persisted recurring schedule.
 * Preserves concurrent updates (e.g. `nextRunDate` advanced by another copy) and refuses to recreate deleted schedules.
 */
export function updateRecurringSchedule(
  store: InvoiceStore,
  scheduleId: string,
  patch: RecurringSchedulePatch,
  now: string = new Date().toISOString(),
): { store: InvoiceStore; schedule: RecurringSchedule } {
  const existing = store.recurringSchedules?.[scheduleId]
  if (!existing) throw new Error('Recurring schedule was deleted in another window and cannot be updated.')
  return saveRecurringSchedule(
    store,
    {
      id: existing.id,
      mode: 'update',
      title: patch.title !== undefined ? patch.title : existing.title,
      clientId: patch.clientId === null ? undefined : patch.clientId !== undefined ? patch.clientId : existing.clientId,
      recipient: patch.recipient !== undefined ? patch.recipient : existing.recipient,
      currency: patch.currency !== undefined ? patch.currency : existing.currency,
      lineItems: patch.lineItems !== undefined ? patch.lineItems : existing.lineItems,
      cadence: patch.cadence !== undefined ? patch.cadence : existing.cadence,
      startDate: patch.startDate !== undefined ? patch.startDate : existing.startDate,
      nextRunDate: patch.nextRunDate !== undefined ? patch.nextRunDate : existing.nextRunDate,
      termsDays: patch.termsDays !== undefined ? patch.termsDays : existing.termsDays,
      notes: patch.notes !== undefined ? patch.notes : existing.notes,
      paymentInstructions: patch.paymentInstructions !== undefined ? patch.paymentInstructions : existing.paymentInstructions,
      paymentLinkUrl: patch.paymentLinkUrl === null ? undefined : patch.paymentLinkUrl !== undefined ? patch.paymentLinkUrl : existing.paymentLinkUrl,
      status: patch.status !== undefined ? patch.status : existing.status,
    },
    now,
  )
}

export function toggleRecurringSchedule(
  store: InvoiceStore,
  scheduleId: string,
  status?: RecurringScheduleStatus,
  now: string = new Date().toISOString(),
): { store: InvoiceStore; schedule: RecurringSchedule } {
  const existing = store.recurringSchedules?.[scheduleId]
  if (!existing) throw new Error('Recurring schedule not found.')
  const nextStatus: RecurringScheduleStatus = status ?? (existing.status === 'active' ? 'paused' : 'active')
  const updated: RecurringSchedule = { ...existing, status: nextStatus, updatedAt: now }
  return {
    store: {
      ...store,
      recurringSchedules: { ...store.recurringSchedules, [scheduleId]: updated },
    },
    schedule: updated,
  }
}

export function deleteRecurringSchedule(store: InvoiceStore, scheduleId: string): InvoiceStore {
  if (!store.recurringSchedules?.[scheduleId]) throw new Error('Recurring schedule not found.')
  const recurringSchedules = { ...store.recurringSchedules }
  delete recurringSchedules[scheduleId]
  return { ...store, recurringSchedules }
}

export interface StageDueDraftsOptions {
  /** Optional single schedule ID to stage; when omitted, stages all active due schedules. */
  scheduleId?: string
  today?: string
  now?: string
  /** If true, catch up all missed periods <= today (capped at maxPerSchedule). Default false stages one run per due schedule. */
  catchUp?: boolean
  /** Explicitly allow restaging a previously processed billing date (replacement draft). */
  allowRestage?: boolean
  /** Snapshot of intended (scheduleId, runDate) pairs captured before a transaction so concurrent replays never stage a later period. */
  expectedRuns?: ReadonlyArray<{ scheduleId: string; runDate: string }>
  maxPerSchedule?: number
  idFactory?: () => string
}

/**
 * Deterministic due-schedule generator: stages HUMAN-REVIEWED DRAFT INVOICES ONLY.
 * HARD INVARIANT: Never finalizes, never assigns an invoice number, never touches `store.invoices` or `store.sequence`,
 * and never auto-sends.
 */
export function stageDueDrafts(
  store: InvoiceStore,
  options: StageDueDraftsOptions = {},
): { store: InvoiceStore; stagedDrafts: Draft[]; updatedSchedules: RecurringSchedule[] } {
  const today = options.today ?? localToday()
  const now = options.now ?? new Date().toISOString()
  const maxPerSchedule = options.catchUp ? Math.max(1, Math.min(options.maxPerSchedule ?? 12, 24)) : 1
  const makeId = options.idFactory ?? newId

  const candidates = options.scheduleId
    ? (store.recurringSchedules?.[options.scheduleId] ? [store.recurringSchedules[options.scheduleId]] : [])
    : Object.values(store.recurringSchedules ?? {}).sort((a, b) => a.nextRunDate.localeCompare(b.nextRunDate) || a.id.localeCompare(b.id))

  if (options.scheduleId && !candidates.length) throw new Error('Recurring schedule not found.')

  const drafts = { ...store.drafts }
  const recurringSchedules = { ...store.recurringSchedules }
  const stagedDrafts: Draft[] = []
  const updatedSchedules: RecurringSchedule[] = []

  const {
    defaultPaymentInstructions,
    defaultTermsDays: _defaultTermsDays,
    sepaIban,
    sepaBic,
    sepaBeneficiary,
    defaultPaymentLinkUrl,
    ...sender
  } = store.business

  const expectedMap = options.expectedRuns
    ? new Map(options.expectedRuns.map(run => [run.scheduleId, run.runDate]))
    : null

  for (const schedule of candidates) {
    if (schedule.status !== 'active' || schedule.nextRunDate > today) continue
    if (expectedMap) {
      const expectedDate = expectedMap.get(schedule.id)
      // Another copy already advanced or processed this schedule's approved run date — skip instead of staging the next period.
      if (!expectedDate || schedule.nextRunDate !== expectedDate) continue
    }

    const anchorDay = parseIsoDay(schedule.startDate)[2]
    let cursor = schedule.nextRunDate
    const addedIds: string[] = []
    const seenDates = new Set<string>(schedule.stagedRunDates ?? [])
    let lastRunDate = schedule.lastRunDate

    for (let runs = 0; runs < maxPerSchedule && cursor <= today; runs++) {
      // Idempotency guard: do not duplicate if a draft already exists OR this billing date was previously staged (even after issue).
      const duplicateDraft = Object.values(drafts).find(d => d.sourceScheduleId === schedule.id && d.scheduledForDate === cursor)
      const previouslyStaged = !options.allowRestage && seenDates.has(cursor)
      if (!duplicateDraft && !previouslyStaged) {
        const draftId = makeId()
        const paymentLinkUrl = schedule.paymentLinkUrl ?? defaultPaymentLinkUrl
        const content: InvoiceContent = {
          sender: structuredClone(sender),
          recipient: structuredClone(schedule.recipient),
          ...(schedule.clientId ? { clientId: schedule.clientId } : {}),
          invoiceDate: cursor,
          dueDate: termsDueDate(cursor, schedule.termsDays),
          termsDays: schedule.termsDays,
          reference: `${schedule.title} (${cursor})`,
          currency: schedule.currency,
          lineItems: structuredClone(schedule.lineItems),
          notes: schedule.notes,
          paymentInstructions: schedule.paymentInstructions ?? defaultPaymentInstructions,
          ...(sepaIban ? { sepaIban } : {}),
          ...(sepaBic ? { sepaBic } : {}),
          ...(sepaBeneficiary ? { sepaBeneficiary } : {}),
          ...(paymentLinkUrl ? { paymentLinkUrl } : {}),
          presentation: structuredClone(store.template),
        }
        const draft: Draft = {
          id: draftId,
          revision: 1,
          createdAt: now,
          updatedAt: now,
          content,
          currencyReviewRequired: false,
          sourceScheduleId: schedule.id,
          scheduledForDate: cursor,
        }
        drafts[draftId] = draft
        stagedDrafts.push(draft)
        addedIds.push(draftId)
        seenDates.add(cursor)
      }
      lastRunDate = cursor
      cursor = advanceScheduleDate(cursor, schedule.cadence, anchorDay)
    }

    const updated: RecurringSchedule = {
      ...schedule,
      nextRunDate: cursor,
      stagedDraftIds: [...schedule.stagedDraftIds, ...addedIds],
      stagedRunDates: [...seenDates].sort(),
      lastStagedAt: addedIds.length > 0 ? now : schedule.lastStagedAt,
      lastRunDate,
      updatedAt: now,
    }
    recurringSchedules[schedule.id] = updated
    updatedSchedules.push(updated)
  }

  return {
    store: { ...store, drafts, recurringSchedules },
    stagedDrafts,
    updatedSchedules,
  }
}
