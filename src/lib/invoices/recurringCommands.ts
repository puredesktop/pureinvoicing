import type { InvoiceRepository } from './repository'
import {
  deleteRecurringSchedule,
  saveRecurringSchedule,
  stageDueDrafts,
  toggleRecurringSchedule,
  updateRecurringSchedule,
  type RecurringSchedulePatch,
  type SaveRecurringScheduleInput,
  type StageDueDraftsOptions,
} from './recurring'
import type { RecurringScheduleStatus } from './types'

export function createRecurringCommands(repository: InvoiceRepository) {
  return {
    async saveRecurringSchedule(input: SaveRecurringScheduleInput) {
      let saved: ReturnType<typeof saveRecurringSchedule> | undefined
      await repository.transact(store => {
        saved = saveRecurringSchedule(store, input)
        return saved.store
      })
      return { schedule: saved!.schedule, saveStatus: 'saved' as const }
    },
    async updateRecurringSchedule(args: { scheduleId: string; patch: RecurringSchedulePatch }) {
      let updated: ReturnType<typeof updateRecurringSchedule> | undefined
      await repository.transact(store => {
        updated = updateRecurringSchedule(store, args.scheduleId, args.patch)
        return updated.store
      })
      return { schedule: updated!.schedule, saveStatus: 'saved' as const }
    },
    async toggleRecurringSchedule(args: { scheduleId: string; status?: RecurringScheduleStatus }) {
      let toggled: ReturnType<typeof toggleRecurringSchedule> | undefined
      await repository.transact(store => {
        toggled = toggleRecurringSchedule(store, args.scheduleId, args.status)
        return toggled.store
      })
      return { schedule: toggled!.schedule, saveStatus: 'saved' as const }
    },
    async deleteRecurringSchedule(args: { scheduleId: string }) {
      await repository.transact(store => deleteRecurringSchedule(store, args.scheduleId))
      return { removedScheduleId: args.scheduleId, saveStatus: 'saved' as const }
    },
    async stageDueRecurringDrafts(options: Omit<StageDueDraftsOptions, 'idFactory'> = {}) {
      let expectedRuns = options.expectedRuns
      if (!expectedRuns && !options.catchUp) {
        const snapshot = await repository.current()
        const today = options.today ?? new Date().toISOString().slice(0, 10)
        const targets = options.scheduleId
          ? (snapshot.recurringSchedules?.[options.scheduleId] ? [snapshot.recurringSchedules[options.scheduleId]] : [])
          : Object.values(snapshot.recurringSchedules ?? {})
        expectedRuns = targets
          .filter(s => s.status === 'active' && s.nextRunDate <= today)
          .map(s => ({ scheduleId: s.id, runDate: s.nextRunDate }))
      }
      let result: ReturnType<typeof stageDueDrafts> | undefined
      await repository.transact(store => {
        result = stageDueDrafts(store, { ...options, ...(expectedRuns ? { expectedRuns } : {}) })
        return result.store
      })
      return {
        stagedDrafts: result!.stagedDrafts,
        stagedCount: result!.stagedDrafts.length,
        updatedSchedules: result!.updatedSchedules,
        saveStatus: 'saved' as const,
      }
    },
  }
}
