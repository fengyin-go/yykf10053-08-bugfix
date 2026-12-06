// 本机离线待发队列：离线期间的登记/动作先入队，恢复后统一重试。
// 同一张单据的同一操作有固定去重键，重复提交或多次重试只生效一次。

export interface QueuedOp {
  id: number
  /** 幂等键：模块 + 动作 + 单据标识，相同键的重复入队会被丢弃。 */
  key: string
  module: string
  /** create 表示登记新记录，其余为状态动作名（如 签收确认）。 */
  action: string
  payload: Record<string, unknown>
  timestamp: number
  retryCount: number
}

export type FlushOutcome = { ok: boolean; duplicate?: boolean }

const SK = 'offline_queue'

function storage(): Storage | null {
  return typeof window !== 'undefined' && window.localStorage ? window.localStorage : null
}

export function getQueue(): QueuedOp[] {
  const ls = storage()
  if (!ls) return []
  const raw = ls.getItem(SK)
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw) as QueuedOp[]
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

function writeQueue(queue: QueuedOp[]): void {
  const ls = storage()
  if (ls) ls.setItem(SK, JSON.stringify(queue))
}

/** 构造幂等键：登记按业务单号去重，动作按记录 id 去重。 */
export function queueKey(module: string, action: string, identifier: string | number): string {
  return `${module}:${action}:${identifier}`
}

/**
 * 入队。相同幂等键已存在时直接跳过：
 * 重复点提交、离线重试、两个页面各点一次都不会产生第二笔。
 * 返回 true 表示新入队，false 表示命中去重。
 */
export function enqueue(op: Omit<QueuedOp, 'id' | 'timestamp' | 'retryCount'>): boolean {
  const queue = getQueue()
  if (queue.some((item) => item.key === op.key)) {
    return false
  }
  const now = Date.now()
  queue.push({ ...op, id: now, timestamp: now, retryCount: 0 })
  writeQueue(queue)
  return true
}

export function dequeue(id: number): void {
  writeQueue(getQueue().filter((op) => op.id !== id))
}

/** 按幂等键移除（登记已落盘或动作已生效时调用）。 */
export function dequeueByKey(key: string): void {
  writeQueue(getQueue().filter((op) => op.key !== key))
}

export function clearQueue(): void {
  const ls = storage()
  if (ls) ls.removeItem(SK)
}

export function getQueueSize(): number {
  return getQueue().length
}

export function isOnline(): boolean {
  return typeof navigator === 'undefined' ? true : navigator.onLine
}

const MAX_RETRY = 3

/**
 * 恢复在线后逐条重放：
 * - apply 返回 ok（含 duplicate）即出队，duplicate 单独计数；
 * - apply 返回失败则累加重试次数，超过 3 次的死信丢弃，其余保留待下次重试。
 */
export async function flushQueue(
  apply: (op: QueuedOp) => Promise<FlushOutcome>,
): Promise<{ processed: number; duplicate: number; failed: number; remaining: number }> {
  const queue = getQueue()
  let processed = 0
  let duplicate = 0
  let failed = 0
  const survivors: QueuedOp[] = []

  for (const op of queue) {
    try {
      const outcome = await apply(op)
      if (outcome.ok) {
        if (outcome.duplicate) duplicate += 1
        else processed += 1
        continue
      }
    } catch {
      // 落到失败分支
    }
    failed += 1
    op.retryCount += 1
    if (op.retryCount < MAX_RETRY) {
      survivors.push(op)
    }
  }

  if (survivors.length === 0) {
    clearQueue()
  } else {
    writeQueue(survivors)
  }
  return { processed, duplicate, failed, remaining: survivors.length }
}
