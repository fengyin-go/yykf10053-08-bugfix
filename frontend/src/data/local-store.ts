import { SEED_ROWS } from './seed'
import type { EntryRow } from './types'

// 本地持久化：所有模块共用同一份 localStorage 文档，刷新、关掉再打开都还在。
const STORAGE_KEY = 'rescue-logger:entries'
// 跨标签页自增主键的游标：保证两个标签页同时登记也不会撞 id。
const SEQ_KEY = 'rescue-logger:entry-seq'

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

function hasStorage(): boolean {
  return typeof window !== 'undefined' && !!window.localStorage
}

/** 直接从持久层读取最新整份文档；读不到时用示例数据播种。 */
function readStorage(): Record<string, EntryRow[]> {
  const fallback = clone(SEED_ROWS)
  if (!hasStorage()) {
    return fallback
  }
  const raw = window.localStorage.getItem(STORAGE_KEY)
  if (!raw) {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(fallback))
    return fallback
  }
  try {
    const parsed = JSON.parse(raw) as Record<string, EntryRow[]>
    // 示例数据补底，老版本浏览器里缺模块时也不会读到 undefined。
    return { ...fallback, ...parsed }
  } catch {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(fallback))
    return fallback
  }
}

// 双页覆盖问题的关键：不再长期缓存整份文档。
// 每次读取都回到 localStorage 拿最新值，保证任务页落 R51 后，转运页写 T51
// 时拿到的是包含 R51 的新文档，合并写回不会把 R51 冲掉。
export function allRows(): Record<string, EntryRow[]> {
  return readStorage()
}

export function listRows(key: string): EntryRow[] {
  return allRows()[key] ?? []
}

/** 以持久层最新文档为底，只覆盖被改的那一个模块（读-改-写，不做整页快照覆盖）。 */
export function saveRows(key: string, rows: EntryRow[]): void {
  const next = { ...readStorage(), [key]: rows }
  if (hasStorage()) {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
    emitStoreChange()
  }
}

export function resetRows(key: string): EntryRow[] {
  const rows = clone(SEED_ROWS[key] ?? [])
  saveRows(key, rows)
  return rows
}

/** 跨标签页安全的自增 id：在当前模块最大 id 与全局游标里取更大值再加一。 */
export function nextEntryId(key: string): number {
  const maxInModule = listRows(key).reduce((max, row) => Math.max(max, Number(row.id) || 0), 0)
  let seq = maxInModule
  if (hasStorage()) {
    const stored = Number(window.localStorage.getItem(SEQ_KEY) || 0)
    seq = Math.max(stored, maxInModule) + 1
    window.localStorage.setItem(SEQ_KEY, String(seq))
  } else {
    seq = maxInModule + 1
  }
  return seq
}

export function storageKey(): string {
  return STORAGE_KEY
}

// ---------- 跨标签页 / 跨模块变更订阅 ----------

type StoreListener = () => void
const listeners = new Set<StoreListener>()

/** 订阅本机记录变更（含其它标签页的写入），返回取消订阅函数。 */
export function subscribeStore(listener: StoreListener): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function emitStoreChange(): void {
  for (const listener of listeners) {
    try {
      listener()
    } catch {
      // 单个页面回调异常不影响其它页面刷新
    }
  }
}

if (hasStorage()) {
  // 另一个标签页写入 localStorage 时，本标签页同步刷新列表。
  window.addEventListener('storage', (event: StorageEvent) => {
    if (event.key === STORAGE_KEY) {
      emitStoreChange()
    }
  })
}
