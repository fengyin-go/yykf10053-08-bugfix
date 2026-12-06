import type { EntryRow } from '@/data/types'

export interface CrossCheck{module:string;field:string;condition:(v:string,all:Record<string,unknown>[])=>{ok:boolean;message:string}}
export function runCrossChecks(checks:CrossCheck[],getAll:(m:string)=>Record<string,unknown>[]):{ok:boolean;errors:string[]}{const e:string[]=[];for(const c of checks){for(const r of getAll(c.module)){const v=r[c.field]as string;if(v){const x=c.condition(v,getAll(c.module));if(!x.ok)e.push(x.message)}}}return{ok:e.length===0,errors:e}}
export function checkCapacity(cur:number,max:number,entity:string):{ok:boolean;message:string}{return cur>=max?{ok:false,message:`${entity}已满(${max})`}:{ok:true,message:''}}

export const WITHDRAWN_STATUS = '已撤回'

export function isWithdrawn(row: EntryRow): boolean {
  return row.status === WITHDRAWN_STATUS
}

export function findByField(rows: EntryRow[], field: string, value: string): EntryRow | undefined {
  const wanted = value.trim()
  if (!wanted) return undefined
  return rows.find((row) => String(row[field] ?? '').trim() === wanted)
}

/** 找出挂在某张任务来源下的全部转运（撤回后要联动核对的对象）。 */
export function linkedTransports(transportRows: EntryRow[], missionNumber: string): EntryRow[] {
  const wanted = missionNumber.trim()
  if (!wanted) return []
  return transportRows.filter((row) => String(row['任务来源编号'] ?? '').trim() === wanted)
}

/**
 * 跨模块待办同步：任务撤回后，仍在受理/在途环节的关联转运一律转待重核；
 * 已经办完签收的保留签收事实，已撤回的不重复处理。
 * 返回被联动改动的转运 id，供调用方落盘与提示。
 */
export function cascadeMissionWithdraw(
  transportRows: EntryRow[],
  missionNumber: string,
  reason: string,
): { rows: EntryRow[]; affectedIds: number[] } {
  const affectedIds: number[] = []
  const openStatuses = new Set(['草稿', '待确认', '已受理', '在途'])
  const rows = transportRows.map((row) => {
    const linked = String(row['任务来源编号'] ?? '').trim() === missionNumber.trim()
    if (!linked || !openStatuses.has(row.status)) return row
    affectedIds.push(Number(row.id))
    const history = Array.isArray(row.history) ? [...row.history] : []
    history.push({
      action: '来源撤回联动',
      from: row.status,
      to: '待重核',
      reason: `来源任务 ${missionNumber} 已撤回${reason ? `，事由：${reason}` : ''}`,
      time: new Date().toISOString(),
    })
    return { ...row, status: '待重核', pending: true, abnormal: true, history }
  })
  return { rows, affectedIds }
}
