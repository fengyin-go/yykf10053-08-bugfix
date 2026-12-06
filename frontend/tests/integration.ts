/* 双标签页持久化与跨模块流转集成测试（node 环境，内存 localStorage 模拟两个手机标签页）。 */
export {}

type Listener = (event: { key: string | null; newValue: string | null }) => void

// 两个标签页共用的底层存储（模拟同一浏览器同源 localStorage）。
const shared = new Map<string, string>()
const sharedListeners: Listener[] = []

class MemoryStorage {
  get length(): number {
    return shared.size
  }
  getItem(key: string): string | null {
    return shared.has(key) ? shared.get(key)! : null
  }
  setItem(key: string, value: string): void {
    shared.set(key, value)
  }
  removeItem(key: string): void {
    shared.delete(key)
  }
  clear(): void {
    shared.clear()
  }
  key(index: number): string | null {
    return [...shared.keys()][index] ?? null
  }
  /** 模拟另一个标签页写入：同步到底层并向本页派发 storage 事件。 */
  externalSet(key: string, value: string): void {
    shared.set(key, value)
    for (const listener of sharedListeners) listener({ key, newValue: value })
  }
}

const storage = new MemoryStorage()

function installWindow(): void {
  const win = {
    localStorage: storage,
    addEventListener: (_type: string, fn: EventListener) => sharedListeners.push(fn as unknown as Listener),
    removeEventListener: () => undefined,
    prompt: () => '测试撤回原因',
  }
  ;(globalThis as Record<string, unknown>).window = win
  ;(globalThis as Record<string, unknown>).localStorage = storage
}
function setOnline(onLine: boolean): void {
  Object.defineProperty(globalThis, 'navigator', { value: { onLine }, configurable: true, writable: true })
}

// 必须先装 window 再导入业务模块：local-store 在模块加载时注册 storage 监听。
installWindow()
setOnline(true)
const [{ createEntry, runAction, listEntries, transportSourceView, flushOfflineQueue }, store, queueMod] =
  await Promise.all([
    import('@/api/local-service'),
    import('@/data/local-store'),
    import('@/domain/offline-queue'),
  ])
const { allRows, saveRows, subscribeStore } = store
const { getQueue, clearQueue } = queueMod

let pass = 0
let fail = 0
function check(label: string, cond: boolean, detail = ''): void {
  if (cond) {
    pass += 1
    console.log(`  ✓ ${label}`)
  } else {
    fail += 1
    console.error(`  ✗ ${label} ${detail}`)
  }
}
function findRow(module: string, numberField: string, number: string) {
  return listEntries(module).items.find((r) => String(r[numberField]) === number)
}

async function main() {
  // ---------- 场景 1：两页都加载后分别建 R51、T51，互不覆盖 ----------
  console.log('场景1 双页相继落地不覆盖')
  // A、B 两个标签页各自首次读入本机记录
  listEntries('mission')
  listEntries('transport')
  createEntry('mission', { 任务编号: 'R51', 报警时间: '2026-12-06 09:00', 事故类型: '火灾' })
  // 模拟转运页在任务页写入后再写：底层读取必须看到 R51（旧实现这里会拿陈旧快照覆盖）
  const r51VisibleInB = listEntries('mission').items.some((r) => r['任务编号'] === 'R51')
  check('转运页写 T51 前能读到任务页刚落的 R51', r51VisibleInB)
  createEntry('transport', { 转运编号: 'T51', 任务来源编号: 'R51', 伤员编号: 'C51', 目的地院: '一院' })
  const all = allRows()
  check('R51 未被 T51 写入覆盖', all.mission.some((r) => r['任务编号'] === 'R51'))
  check('T51 已落盘', all.transport.some((r) => r['转运编号'] === 'T51'))

  // ---------- 场景 2：关页重开（只靠 localStorage）各只有一笔 ----------
  console.log('场景2 关页重开持久化与幂等')
  const persisted = JSON.parse(shared.get('rescue-logger:entries')!) as Record<
    string,
    Record<string, string>[]
  >
  check('持久化文档里 R51 只有一笔', persisted.mission.filter((r) => r['任务编号'] === 'R51').length === 1)
  check('持久化文档里 T51 只有一笔', persisted.transport.filter((r) => r['转运编号'] === 'T51').length === 1)
  const dup = createEntry('transport', { 转运编号: 'T51', 任务来源编号: 'R51', 伤员编号: 'C51', 目的地院: '一院' })
  check('重复提交 T51 被幂等拦截', dup.duplicate === true && dup.ok === true)
  check('拦截后 T51 仍只有一笔', listEntries('transport').items.filter((r) => r['转运编号'] === 'T51').length === 1)

  // ---------- 场景 3：R52 受理→在途，任务撤回与迟到的签收同时到达 ----------
  console.log('场景3 R52 在途交接后任务撤回，迟到签收转待重核')
  createEntry('mission', { 任务编号: 'R52', 报警时间: '2026-12-06 10:00', 事故类型: '塌方' })
  createEntry('transport', { 转运编号: 'T52', 任务来源编号: 'R52', 伤员编号: 'C52', 目的地院: '二院' })
  const t52 = findRow('transport', '转运编号', 'T52')!
  runAction('transport', Number(t52.id), '提交确认')
  runAction('transport', Number(t52.id), '转运受理')
  runAction('transport', Number(t52.id), '在途交接')
  const t52Handoff = findRow('transport', '转运编号', 'T52')!
  check('T52 已在途且交接事实保留', t52Handoff.status === '在途' && t52Handoff.hasHandoff === true)

  const r52 = findRow('mission', '任务编号', 'R52')!
  const withdraw = runAction('mission', Number(r52.id), '撤回记录', { reason: '报警误报' })
  check('R52 撤回成功', withdraw.ok)
  const r52After = findRow('mission', '任务编号', 'R52')!
  check('R52 状态为已撤回并保留原受理号', r52After.status === '已撤回' && r52After['任务编号'] === 'R52')
  const t52Cascade = findRow('transport', '转运编号', 'T52')!
  check('撤回联动：在途的 T52 自动转待重核', t52Cascade.status === '待重核')
  check('联动后交接事实仍在', t52Cascade.hasHandoff === true)

  // 手机切回来实际补办：此时已是待重核，签收被状态机拦下，原办件保留待重核
  const lateSign = runAction('transport', Number(t52.id), '签收确认')
  check('待重核状态下签收不直接生效', lateSign.ok === false && lateSign.handled !== true)
  check('迟到签收后仍为待重核，原办件保留', findRow('transport', '转运编号', 'T52')!.status === '待重核')
  const view52 = transportSourceView(Number(t52.id))
  check('来源条能辨认 R52 已撤回且交接仍在', 'transportId' in view52 && view52.sourceWithdrawn === true && view52.hasHandoff === true)

  // 重新核验回到在途后，来源仍撤回 -> 再签收走核对逻辑，转待重核并留痕（handled 路径）
  const recheck = runAction('transport', Number(t52.id), '重新核验')
  check('重新核验回到在途', recheck.ok && findRow('transport', '转运编号', 'T52')!.status === '在途')
  const signAgain = runAction('transport', Number(t52.id), '签收确认')
  check('在途状态补办签收核对失败并转待重核', signAgain.ok === false && signAgain.handled === true)
  check('核对失败后仍为待重核', findRow('transport', '转运编号', 'T52')!.status === '待重核')
  // 改挂到有效任务 R51，再核验、签收可办完
  const rows52 = listEntries('transport').items
  const target52 = rows52.find((r) => r['转运编号'] === 'T52')!
  saveRows(
    'transport',
    rows52.map((r) => (r.id === target52.id ? { ...r, 任务来源编号: 'R51' } : r)),
  )
  runAction('transport', Number(t52.id), '重新核验')
  const signOk = runAction('transport', Number(t52.id), '签收确认')
  check('改挂有效来源并重新核验后签收成功', signOk.ok && findRow('transport', '转运编号', 'T52')!.status === '已签收')

  // ---------- 场景 4：跨模块待办同步与留痕追溯 ----------
  console.log('场景4 待办同步与留痕追溯')
  const t52Final = findRow('transport', '转运编号', 'T52')!
  check(
    'T52 留痕包含在途交接、来源撤回联动、签收确认',
    (t52Final.history ?? []).some((h) => h.action === '在途交接')
      && (t52Final.history ?? []).some((h) => h.action === '来源撤回联动')
      && (t52Final.history ?? []).some((h) => h.action === '签收确认'),
  )
  const r52Trace = (r52After.history ?? []).find((h) => h.action === '撤回记录')
  check('撤回事由留痕可追且原状态可查', r52Trace?.reason === '报警误报' && r52Trace.from === '草稿')

  // ---------- 场景 5：历史签收兼容（无任务来源字段的老记录） ----------
  console.log('场景5 历史签收兼容')
  const legacy = listEntries('transport').items.find((r) => r['转运编号'] === 'TRAN-0003')! // seed 里已是“已确认”
  const legacyView = transportSourceView(Number(legacy.id))
  check('历史记录按已签收兼容', 'transportId' in legacyView && legacyView.signedOff === true && legacyView.hasSource === false)
  check('已签收的历史记录不允许撤回，签收事实保留', runAction('transport', Number(legacy.id), '撤回记录').ok === false)

  // ---------- 场景 6：R53 先撤回，再去办未受理的签收，拿不到有效交接 ----------
  console.log('场景6 R53 撤回后未受理单据无有效交接')
  createEntry('mission', { 任务编号: 'R53', 报警时间: '2026-12-06 11:00', 事故类型: '溺水' })
  createEntry('transport', { 转运编号: 'T53', 任务来源编号: 'R53', 伤员编号: 'C53', 目的地院: '三院' })
  const r53 = findRow('mission', '任务编号', 'R53')!
  runAction('mission', Number(r53.id), '撤回记录', { reason: '重复警情' })
  const t53 = findRow('transport', '转运编号', 'T53')!
  check('T53 草稿态被联动转待重核', t53.status === '待重核')
  const sign53 = runAction('transport', Number(t53.id), '签收确认')
  check('未受理单据签收被拒（无有效交接）', sign53.ok === false && sign53.handled !== true)
  check('T53 仍保留为待重核原办件', findRow('transport', '转运编号', 'T53')!.status === '待重核')
  check('此前已完成的 T52 签收仍可查', findRow('transport', '转运编号', 'T52')!.status === '已签收')

  // ---------- 场景 7：另一标签页写入触发本页 storage 订阅刷新 ----------
  console.log('场景7 跨标签页 storage 事件刷新')
  let notified = 0
  const unsub = subscribeStore(() => {
    notified += 1
  })
  storage.externalSet('rescue-logger:entries', JSON.stringify(allRows()))
  check('storage 事件触发本页刷新回调', notified >= 1)
  unsub()

  // ---------- 场景 8：离线提交与重开重试不重复 ----------
  console.log('场景8 离线队列幂等与重放')
  setOnline(false)
  clearQueue()
  const off1 = createEntry('transport', { 转运编号: 'T54', 任务来源编号: 'R51', 伤员编号: 'C54', 目的地院: '四院' })
  const off2 = createEntry('transport', { 转运编号: 'T54', 任务来源编号: 'R51', 伤员编号: 'C54', 目的地院: '四院' })
  check('离线登记进入队列', off1.queued === true)
  check('离线重复提交不重复入队', off2.queued === true && off2.duplicate === true && getQueue().length === 1)
  // 模拟重开：队列仍在 localStorage，恢复在线后 flush
  setOnline(true)
  const flush1 = await flushOfflineQueue()
  check('离线重放登记一笔', flush1.processed === 1)
  check('重放后 T54 只有一笔', listEntries('transport').items.filter((r) => r['转运编号'] === 'T54').length === 1)
  const flush2 = await flushOfflineQueue()
  check('队列清空后再次重试无副作用', flush2.processed === 0 && flush2.remaining === 0)

  // 离线动作入队与重放幂等
  setOnline(false)
  const t54 = findRow('transport', '转运编号', 'T54')!
  runAction('transport', Number(t54.id), '提交确认')
  runAction('transport', Number(t54.id), '提交确认')
  check('离线动作重复入队被去重', getQueue().length === 1)
  setOnline(true)
  const flushAction = await flushOfflineQueue()
  check('离线动作重放一次生效', flushAction.processed === 1 && findRow('transport', '转运编号', 'T54')!.status === '待确认')

  // 通用模块（任务）动作幂等：同一动作重复提交不产生第二次流转/留痕
  createEntry('mission', { 任务编号: 'R55', 报警时间: '2026-12-06 12:00', 事故类型: '演练' })
  const r55 = findRow('mission', '任务编号', 'R55')!
  const first = runAction('mission', Number(r55.id), '提交确认')
  const second = runAction('mission', Number(r55.id), '提交确认')
  check('任务动作首次生效、重复提交幂等拦截', first.ok === true && second.duplicate === true)
  const r55Rows = findRow('mission', '任务编号', 'R55')!
  check('幂等拦截不追加重复留痕', (r55Rows.history ?? []).filter((h) => h.action === '提交确认').length === 1)

  // ---------- 场景 9：不同单据持久化都生效 ----------
  console.log('场景9 多单据各有一笔')
  const finalAll = allRows()
  check('mission 含 R51/R52/R53/R55', ['R51', 'R52', 'R53', 'R55'].every((n) => finalAll.mission.some((r) => r['任务编号'] === n)))
  check('transport 含 T51/T52/T53/T54', ['T51', 'T52', 'T53', 'T54'].every((n) => finalAll.transport.some((r) => r['转运编号'] === n)))

  // ---------- 场景 10：模块内主键唯一（业务 id 按模块分配，跨标签页登记不撞车） ----------
  console.log('场景10 模块内主键唯一')
  const missionIds = finalAll.mission.map((r) => r.id)
  const transportIds = finalAll.transport.map((r) => r.id)
  check('mission 主键无重复', new Set(missionIds).size === missionIds.length)
  check('transport 主键无重复', new Set(transportIds).size === transportIds.length)

  console.log(`\n结果：${pass} 通过，${fail} 失败`)
  if (fail > 0) process.exitCode = 1
}

main().catch((err) => {
  console.error(err)
  process.exitCode = 1
})
