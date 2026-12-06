import type { EntryRow, SignoffVerdict, TransportSourceView } from '@/data/types'
import { findMissionByNumber, isMissionWithdrawn, withdrawReason } from './mission'

export const MODULE = 'transport'
export const ENTITY = '转运'
export const NAME = '转运记录'
export const OPERATION_TERM = "转运确认"
export const FIELDS = ["转运编号", "任务来源编号", "伤员编号", "目的地院", "到达时间", "负责人", "附注"]
export const REQUIRED_FIELDS = ["转运编号", "伤员编号", "目的地院"]
// 已确认 是历史版本的终态（等同已签收），保留以兼容旧本机记录。
export const STATUS_ORDER = ["草稿", "待确认", "已受理", "在途", "已签收", "已确认", "待重核", "已撤回"]
export const SOURCE_FIELD = "任务来源编号"
export const ACCEPTED_STATUSES = ["已受理", "在途", "已签收"]
export const SIGNOFF_STATUSES = ["已签收", "已确认"]
export const ACTION_RULES: Record<string, string> = {
  "提交确认": "待确认",
  "转运受理": "已受理",
  "在途交接": "在途",
  "签收确认": "已签收",
  "撤回记录": "已撤回",
  "重新核验": "在途",
}

export function validate(values: Record<string, string>): string[] {
  return REQUIRED_FIELDS.filter((field) => !values[field]?.trim())
}

export function actionTarget(action: string): string | undefined {
  return ACTION_RULES[action]
}

/** 转运受理是否已返回（受理号已经显示）。 */
export function isAccepted(row: EntryRow): boolean {
  return ACCEPTED_STATUSES.includes(row.status)
}

/** 是否存在在途交接事实：交接一旦发生就持久保留，撤回也抹不掉这条事实。 */
export function hasHandoff(row: EntryRow): boolean {
  if (row.hasHandoff === true) return true
  return Array.isArray(row.history) && row.history.some((trace) => trace.action === '在途交接')
}

/** 是否办完签收；历史“已确认”老记录按已签收兼容。 */
export function isSignedOff(row: EntryRow): boolean {
  return SIGNOFF_STATUSES.includes(row.status)
}

/** 已签收的记录不允许撤回，签收事实必须保留可查。 */
export function canWithdraw(row: EntryRow): boolean {
  return !isSignedOff(row) && row.status !== '已撤回'
}

/** 各状态允许继续执行的动作，避免跳状态流转。 */
export function actionAllowed(action: string, row: EntryRow): boolean {
  switch (action) {
    case '提交确认':
      return row.status === '草稿'
    case '转运受理':
      return row.status === '待确认'
    case '在途交接':
      return row.status === '已受理'
    case '签收确认':
      // 只有在途（已完成交接）的单据才能签收；待重核需先重新核验回到在途。
      return row.status === '在途'
    case '撤回记录':
      return canWithdraw(row)
    case '重新核验':
      return row.status === '待重核'
    default:
      return false
  }
}

/** 组装转运来源条：没有任务来源字段的历史记录按“历史签收”兼容展示。 */
export function buildSourceView(row: EntryRow, missionRows: EntryRow[]): TransportSourceView {
  const sourceNumber = String(row[SOURCE_FIELD] ?? '').trim()
  const source = sourceNumber ? findMissionByNumber(missionRows, sourceNumber) : undefined
  const signedOff = isSignedOff(row)
  const handoff = hasHandoff(row)
  if (!sourceNumber) {
    return {
      transportId: Number(row.id),
      sourceField: SOURCE_FIELD,
      sourceNumber: '',
      sourceStatus: '',
      hasSource: false,
      sourceWithdrawn: false,
      signedOff,
      hasHandoff: handoff,
    }
  }
  return {
    transportId: Number(row.id),
    sourceField: SOURCE_FIELD,
    sourceNumber,
    sourceStatus: source?.status ?? '',
    hasSource: !!source,
    sourceWithdrawn: source ? isMissionWithdrawn(source) : false,
    signedOff,
    hasHandoff: handoff,
  }
}

/**
 * 签收前核对：
 * - 历史记录没有来源编号：兼容放行（老数据本来就没有任务来源字段）；
 * - 来源任务查不到或已撤回：不允许签收，转待重核，原办件保留；
 * - 没有在途交接：不产生有效交接，不能签收；
 * - 其余情况可以继续办完签收。
 */
export function evaluateSignoff(row: EntryRow, missionRows: EntryRow[]): SignoffVerdict {
  if (isSignedOff(row)) {
    return { canSignoff: true, reason: '签收已完成，事实保留可查' }
  }
  const sourceNumber = String(row[SOURCE_FIELD] ?? '').trim()
  if (!sourceNumber) {
    return hasHandoff(row)
      ? { canSignoff: true, reason: '历史单据无任务来源，按既有交接兼容签收' }
      : { canSignoff: false, reason: '历史单据缺少在途交接，转待重核' }
  }
  const source = findMissionByNumber(missionRows, sourceNumber)
  if (!source) {
    return { canSignoff: false, reason: `未找到来源任务 ${sourceNumber}，转待重核后人工核对` }
  }
  if (isMissionWithdrawn(source)) {
    const reason = withdrawReason(source)
    return {
      canSignoff: false,
      reason: `来源任务 ${sourceNumber} 已撤回${reason ? `（事由：${reason}）` : ''}，签收转待重核`,
    }
  }
  if (!hasHandoff(row)) {
    return { canSignoff: false, reason: '尚无有效在途交接，不能办理签收' }
  }
  return { canSignoff: true, reason: '来源任务有效且交接已完成，可继续签收' }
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
