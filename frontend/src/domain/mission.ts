import type { EntryRow } from '@/data/types'

export const MODULE = 'mission'
export const ENTITY = '任务'
export const NAME = '任务登记'
export const OPERATION_TERM = "任务确认"
export const FIELDS = ["任务编号", "报警时间", "事故类型", "事发地点", "负责人", "附注"]
export const REQUIRED_FIELDS = ["任务编号", "报警时间", "事故类型"]
export const STATUS_ORDER = ["草稿", "待确认", "已确认", "已撤回"]
export const WITHDRAWN_STATUS = "已撤回"
export const ACTION_RULES: Record<string, string> = {"任务确认": "已确认", "提交确认": "待确认", "撤回记录": "已撤回"}

export function validate(values: Record<string, string>): string[] {
  return REQUIRED_FIELDS.filter((field) => !values[field]?.trim())
}

export function actionTarget(action: string): string | undefined {
  return ACTION_RULES[action]
}

/** 该任务是否已被撤回；撤回原因保存在 history 最后一条“撤回记录”留痕里。 */
export function isMissionWithdrawn(row: EntryRow): boolean {
  return row.status === WITHDRAWN_STATUS
}

/** 撤回原因：取留痕里最后一次撤回动作的事由，撤过多次也能追到当次原因。 */
export function withdrawReason(row: EntryRow): string {
  const traces = Array.isArray(row.history) ? row.history : []
  const last = [...traces].reverse().find((trace) => trace.action === '撤回记录')
  return last?.reason ?? ''
}

/** 按任务编号找任务；同一编号永远只对应一笔，便于转运回溯来源。 */
export function findMissionByNumber(rows: EntryRow[], missionNumber: string): EntryRow | undefined {
  const number = missionNumber.trim()
  if (!number) return undefined
  return rows.find((row) => String(row['任务编号'] ?? '').trim() === number)
}

export function domainSnapshot(rows: EntryRow[]) {
  return {
    module: MODULE,
    entity: ENTITY,
    artifact: `${ENTITY}状态记录`,
    count: rows.length,
    abnormal: rows.filter((row) => row.abnormal).length,
    byStatus: Object.fromEntries(
      STATUS_ORDER.map((status) => [status, rows.filter((row) => row.status === status).length]),
    ),
  }
}
