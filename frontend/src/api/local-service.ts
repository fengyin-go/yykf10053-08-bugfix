import { MODULE_BY_KEY } from '@/data/modules'
import { allRows, listRows, nextEntryId, resetRows, saveRows } from '@/data/local-store'
import type {
  ActionResult,
  EntryHistory,
  EntryRow,
  ModuleMeta,
  OverviewResult,
  PageResult,
  QueuedFlushResult,
  SignoffVerdict,
  TransportSourceView,
} from '@/data/types'
import { domainFor } from '@/domain'
import * as transportDomain from '@/domain/transport'
import { cascadeMissionWithdraw } from '@/domain/cross-module'
import {
  enqueue as enqueueOp,
  flushQueue,
  getQueueSize,
  isOnline,
  queueKey,
  type QueuedOp,
} from '@/domain/offline-queue'

// 会写进数据的「往回走」动作：命中就把这条记录标成异常态，看板上能一眼看出来。
const NEGATIVE_ACTIONS = ['撤回', '撤销', '作废', '拒绝', '驳回', '停用', '忽略', '下线', '回滚']
// 终态：落到这些状态后不再是待办。
const TERMINAL_STATUSES = new Set(['已确认', '已签收', '已撤回'])

export function moduleMeta(key: string): ModuleMeta {
  const meta = MODULE_BY_KEY.get(key)
  if (!meta) {
    throw new Error(`没有登记名为 ${key} 的业务模块`)
  }
  return meta
}

export function filterRows(rows: EntryRow[], filters: Record<string, string>): EntryRow[] {
  const pairs = Object.entries(filters).filter(([, value]) => value.trim() !== '')
  if (pairs.length === 0) {
    return rows
  }
  return rows.filter((row) =>
    pairs.every(([field, value]) => String(row[field] ?? '').includes(value.trim())),
  )
}

export function listEntries(key: string, filters: Record<string, string> = {}): PageResult {
  // 每次都从持久层读最新文档：另一标签页/另一模块的写入立刻可见。
  const matched = filterRows(listRows(key), filters)
  return { items: matched, total: matched.length, page: 1, size: matched.length }
}

function nowText(): string {
  return new Date().toISOString()
}

function makeTrace(action: string, from: string, to: string, reason: string): EntryHistory {
  return { action, from, to, reason, time: nowText() }
}

/** 按目标状态生成新行，并追加动作留痕；撤回原因与签收事实都保存在 history 里。 */
function advanceRow(meta: ModuleMeta, row: EntryRow, action: string, target: string, reason = ''): EntryRow {
  const history = Array.isArray(row.history) ? [...row.history] : []
  history.push(makeTrace(action, row.status, target, reason))
  const patch: EntryRow = {
    ...row,
    status: target,
    pending: !TERMINAL_STATUSES.has(target),
    abnormal:
      NEGATIVE_ACTIONS.some((verb) => action.startsWith(verb)) || target === '待重核' || row.abnormal === true,
    history,
  }
  if (meta.key === 'transport' && action === '在途交接') {
    // 交接事实持久化：之后撤回/重核都不能抹掉“交接过”这一事实。
    patch.hasHandoff = true
  }
  return patch
}

export function createEntry(key: string, values: Record<string, string>): ActionResult {
  const meta = moduleMeta(key)
  const missing = domainFor(key).validate(values)
  if (missing.length) {
    return { ok: false, message: `缺少必填字段：${missing.join('、')}` }
  }
  const rows = listRows(key)

  // 幂等：同一业务单号重复提交只生效一次，重开重试也不会产生第二笔。
  const uniqueField = meta.uniqueField
  const businessNumber = uniqueField ? values[uniqueField]?.trim() ?? '' : ''
  if (uniqueField && businessNumber) {
    const duplicated = rows.find((row) => String(row[uniqueField] ?? '').trim() === businessNumber)
    if (duplicated) {
      return {
        ok: true,
        duplicate: true,
        message: `${meta.entity}单号 ${businessNumber} 已登记（记录编号 ${duplicated.id}），重复提交不重复登记`,
      }
    }
  }

  // 离线：先进入本机待发队列，恢复后由 flushOfflineQueue 重放，队列自身按幂等键去重。
  if (!isOnline()) {
    const identifier = uniqueField && businessNumber ? businessNumber : `local-${Date.now()}`
    const payload = Object.fromEntries(
      meta.fields.map((field) => [field, values[field]?.trim() ?? '']),
    )
    const added = enqueueOp({
      key: queueKey(meta.key, 'create', identifier),
      module: meta.key,
      action: 'create',
      payload,
    })
    return {
      ok: true,
      queued: true,
      duplicate: !added,
      message: added
        ? '当前离线，登记已进入本机待发队列，恢复后自动重试，重复提交只生效一次'
        : '该登记已在待发队列中，重复提交只生效一次',
    }
  }

  const id = nextEntryId(key)
  const status = meta.statuses[0]
  const entry: EntryRow = {
    id,
    ...Object.fromEntries(meta.fields.map((field) => [field, values[field]?.trim() ?? ''])),
    status,
    pending: true,
    abnormal: false,
    history: [makeTrace('登记', '', status, '')],
  }
  saveRows(key, [...rows, entry])
  return { ok: true, message: `${meta.entity}已登记` }
}

type ActionOptions = { reason?: string; fromQueue?: boolean }

export function runAction(key: string, id: number, action: string, options: ActionOptions = {}): ActionResult {
  const meta = moduleMeta(key)
  const target = domainFor(key).actionTarget(action)
  if (!target) {
    return { ok: false, message: `${meta.entity}没有登记「${action}」这个动作` }
  }
  const rows = listRows(key)
  const index = rows.findIndex((row) => Number(row.id) === id)
  if (index < 0) {
    return { ok: false, message: `没有找到编号为 ${id} 的${meta.entity}` }
  }
  const row = rows[index]
  const reason = options.reason ?? ''

  // 转运专属状态机：受理/交接/签收按顺序流转，撤回与重核各有约束。
  if (key === 'transport') {
    if (!transportDomain.actionAllowed(action, row)) {
      return {
        ok: false,
        message: `转运当前状态「${row.status}」不能执行「${action}」，重复操作只生效一次`,
      }
    }
    if (action === '签收确认') {
      const verdict = transportDomain.evaluateSignoff(row, listRows('mission'))
      if (!verdict.canSignoff) {
        // 来源任务撤回 / 无有效交接：原办件保留并转待重核，签收事实（若有）不动。
        const marked = advanceRow(meta, row, action, '待重核', verdict.reason)
        const next = [...rows]
        next[index] = marked
        saveRows(key, next)
        return { ok: false, handled: true, message: `${verdict.reason}，原办件已保留为待重核` }
      }
    }
  }

  // 通用幂等：记录已经是目标状态说明该动作生效过，不再重复流转、不重复留痕。
  if (row.status === target) {
    return { ok: true, duplicate: true, message: `${meta.entity}当前已是「${target}」，${action}只生效一次` }
  }

  // 元数据里配置的跨模块拦截规则（保留原有 hold 机制）。
  const hold = meta.hold
  if (hold && action === hold.action) {
    const link = row[hold.match_field]
    if (!link || listRows(hold.source).some((item) => item[hold.match_field] === link && item.status === hold.source_status)) {
      return { ok: false, message: hold.message }
    }
  }

  // 离线动作：按 模块+动作+记录 id 入队，重开重试不重复。
  if (!isOnline() && !options.fromQueue) {
    const added = enqueueOp({
      key: queueKey(meta.key, action, id),
      module: meta.key,
      action,
      payload: { id, reason },
    })
    return {
      ok: true,
      queued: true,
      duplicate: !added,
      message: added
        ? `当前离线，「${action}」已进入本机待发队列，恢复后自动重试`
        : '该操作已在待发队列中，重复提交只生效一次',
    }
  }

  // 任务撤回：本模块落盘后联动转运待办，迟到签收后续会在签收核对处转待重核。
  if (key === 'mission' && action === '撤回记录') {
    const withdrawn = advanceRow(meta, row, action, target, reason)
    const nextMission = [...rows]
    nextMission[index] = withdrawn
    saveRows('mission', nextMission)

    const missionNumber = String(row['任务编号'] ?? '').trim()
    const cascade = cascadeMissionWithdraw(listRows('transport'), missionNumber, reason)
    if (cascade.affectedIds.length) {
      saveRows('transport', cascade.rows)
    }
    const suffix = cascade.affectedIds.length
      ? `；关联转运 ${cascade.affectedIds.length} 笔已同步转待重核，已完成的签收保留不变`
      : ''
    return { ok: true, message: `任务已撤回${reason ? `（事由：${reason}）` : ''}${suffix}` }
  }

  const updated = advanceRow(meta, row, action, target, reason)
  const next = [...rows]
  next[index] = updated
  saveRows(key, next)
  return { ok: true, message: `${meta.entity}已${action}，当前状态「${target}」` }
}

/** 转运来源条：供页面展示来源任务、交接与签收事实，兼容没有来源字段的历史签收。 */
export function transportSourceView(id: number): TransportSourceView | { ok: false; message: string } {
  const row = listRows('transport').find((item) => Number(item.id) === id)
  if (!row) {
    return { ok: false, message: `没有找到编号为 ${id} 的转运` }
  }
  return transportDomain.buildSourceView(row, listRows('mission'))
}

/** 转运签收核对结论：明确原签收可继续，还是必须转待重核。 */
export function transportSignoffVerdict(id: number): SignoffVerdict | { ok: false; message: string } {
  const row = listRows('transport').find((item) => Number(item.id) === id)
  if (!row) {
    return { ok: false, message: `没有找到编号为 ${id} 的转运` }
  }
  return transportDomain.evaluateSignoff(row, listRows('mission'))
}

/** 重放本机离线队列：重复登记/重复动作只生效一次，失败的保留待再次重试。 */
export async function flushOfflineQueue(): Promise<QueuedFlushResult> {
  const outcome = await flushQueue(async (op: QueuedOp) => {
    if (!MODULE_BY_KEY.has(op.module)) {
      return { ok: false }
    }
    if (op.action === 'create') {
      const result = createEntry(op.module, op.payload as Record<string, string>)
      return { ok: result.ok, duplicate: result.duplicate }
    }
    const result = runAction(op.module, Number(op.payload.id), op.action, {
      reason: String(op.payload.reason ?? ''),
      fromQueue: true,
    })
    return { ok: result.ok || result.handled === true, duplicate: result.duplicate }
  })
  return {
    processed: outcome.processed,
    duplicate: outcome.duplicate,
    failed: outcome.failed,
    remaining: outcome.remaining,
  }
}

export function offlineQueueSize(): number {
  return getQueueSize()
}

export function resetModule(key: string): PageResult {
  resetRows(key)
  return listEntries(key)
}

function csvCell(value: unknown): string {
  let text = value === null || value === undefined ? '' : String(value)
  if (/^[=+@-]/.test(text)) text = `'${text}`
  return `"${text.replace(/"/g, '""')}"`
}

export function exportEntries(
  key: string,
  filters: Record<string, string> = {},
): { filename: string; content: string } {
  const meta = moduleMeta(key)
  const header = ['id', ...meta.fields, 'status']
  const lines = [header.map(csvCell).join(',')]
  for (const row of filterRows(listRows(key), filters)) {
    lines.push([row.id, ...meta.fields.map((field) => row[field] ?? ''), row.status].map(csvCell).join(','))
  }
  return { filename: `${meta.key}.csv`, content: `﻿${lines.join('\n')}` }
}

export function downloadEntries(key: string, filters: Record<string, string> = {}): void {
  const { filename, content } = exportEntries(key, filters)
  const blob = new Blob([content], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  document.body.appendChild(anchor)
  anchor.click()
  document.body.removeChild(anchor)
  URL.revokeObjectURL(url)
}

export function loadOverview(): OverviewResult {
  const rows = allRows()
  const modules = [...MODULE_BY_KEY.values()].map((meta) => {
    const entries = rows[meta.key] ?? []
    return {
      name: meta.name,
      created: entries.length,
      pending: entries.filter((row) => row.pending).length,
      abnormal: entries.filter((row) => row.abnormal).length,
    }
  })
  const cards = [
    { label: '业务模块', value: modules.length },
    { label: '登记总量', value: modules.reduce((sum, item) => sum + item.created, 0) },
    { label: '待处理', value: modules.reduce((sum, item) => sum + item.pending, 0) },
    { label: '异常量', value: modules.reduce((sum, item) => sum + item.abnormal, 0) },
  ]
  return { cards, modules }
}
