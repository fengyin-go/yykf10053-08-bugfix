/** 工作台的记录、分页结果与操作回执。 */

export type EntryRow = {
  id: number
  status: string
  pending: boolean
  abnormal: boolean
  /** 每次登记/动作都会追加一条留痕，撤回原因与签收事实都能追到原记录。 */
  history?: EntryHistory[]
  [field: string]: string | number | boolean | EntryHistory[] | undefined
}

/** 单条动作留痕：谁在什么时候把记录从哪个状态改成哪个状态。 */
export type EntryHistory = {
  action: string
  from: string
  to: string
  reason: string
  time: string
}

export type ModuleMeta = {
  key: string
  name: string
  entity: string
  desc: string
  fields: string[]
  statuses: string[]
  actions: string[]
  actionTargets: Record<string, string>
  hold?: { action: string; source: string; match_field: string; source_status: string; message: string } | null
  /** 业务单号字段：同模块重复提交同一单号只生效一次（幂等）。 */
  uniqueField?: string
  metrics: string[]
}

export type PageResult = {
  items: EntryRow[]
  total: number
  page: number
  size: number
}

export type ActionResult = {
  ok: boolean
  message: string
  /** 本次写入是否因离线进入本机待发队列；重开后可统一重试。 */
  queued?: boolean
  /** 重复提交被幂等拦下来时为 true，不会产生第二条记录。 */
  duplicate?: boolean
  /** ok=false 但数据已按规则落盘（如签收核对失败转待重核），调用方应刷新列表。 */
  handled?: boolean
}

/** 转运来源核对结果：兼容历史签收（没有任务来源字段的老记录）。 */
export type TransportSourceView = {
  transportId: number
  sourceField: string
  sourceNumber: string
  sourceStatus: string
  hasSource: boolean
  /** 来源任务是否已撤回；撤回后迟到的签收要转待重核。 */
  sourceWithdrawn: boolean
  /** 该转运是否已经办完签收（兼容历史“已确认”老状态）。 */
  signedOff: boolean
  /** 是否存在有效的在途交接（撤回后能否继续办完签收的判断依据）。 */
  hasHandoff: boolean
}

/** 签收前核对结论：可继续签收，或转待重核并给出原因。 */
export type SignoffVerdict = {
  canSignoff: boolean
  reason: string
}

export type QueuedFlushResult = {
  processed: number
  duplicate: number
  failed: number
  remaining: number
}

export type OverviewResult = {
  cards: { label: string; value: number }[]
  modules: { name: string; created: number; pending: number; abnormal: number }[]
}
