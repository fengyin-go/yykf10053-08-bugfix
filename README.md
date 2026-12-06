# 应急救援记录仪

救援队员离线记录出警任务、人员状态和装备消耗，回站后核对本机留存日志并上传指挥中心。

界面使用 Vue 3 + Vite + TypeScript。业务数据由
`frontend/src/data/` 下的本地数据层提供：首次打开用示例数据播种，之后的登记、筛选与状态流转
结果都持久化在浏览器 `localStorage` 里，刷新或重开浏览器都还在。dev server 已关掉自动打开页面，
启动后按终端打印的地址手工打开。

## 目录结构

```text
.
├── frontend/                 Vue 3 + Vite + TypeScript 前端（唯一运行单元）
│   ├── src/views/WorkbenchView.vue|tsx  全部模块共享工作台
│   ├── src/domain/           每个模块独立数据计算与状态逻辑
│   ├── src/api/local-service.ts   本地数据服务：列表、筛选、动作流转、导出
│   ├── src/data/             模块元数据 / 示例数据 / localStorage 持久化
│   └── vite.config.ts        dev server 配置（open: false，无 /api 代理）
├── .gitignore
└── docker-compose.yml
```

## 启动

```bash
cd frontend
npm ci
npm run dev
```

前端默认监听 `http://127.0.0.1:5173/`，dev server 不会自动打开浏览器，需要自己访问。

生产构建：

```bash
cd frontend
npm run build
```

## 业务模块

| 模块 | 目录 | 业务对象 | 主要字段 |
| --- | --- | --- | --- |
| 任务登记 | `mission` | 任务 | 任务编号、报警时间、事故类型 |
| 出动班组 | `team` | 班组 | 班组编号、值班日期、出勤人员 |
| 伤员登记 | `casualty` | 伤员 | 伤员编号、伤情等级、初步处置 |
| 装备消耗 | `supply` | 装备消耗 | 消耗编号、装备名称、消耗数量 |
| 检伤分类 | `triage` | 检伤 | 检伤编号、分类颜色、处置优先 |
| 区域管控 | `area` | 区域 | 区域编号、管控级别、警戒范围 |
| 生命体征 | `vital` | 体征 | 体征编号、心率读数、血氧浓度 |
| 转运记录 | `transport` | 转运 | 转运编号、伤员编号、目的地院 |
| 危险辨识 | `hazard` | 危险 | 危险编号、危险类型、危险等级 |
| 收队总结 | `debrief` | 总结 | 总结编号、任务编号、经验记录 |
| 通讯记录 | `comm` | 通讯 | 通讯编号、通讯时间、通话对象 |
| 现场气象 | `weather` | 气象 | 记录时间、风向角度、风速读数 |
| 演练记录 | `drill` | 演练 | 演练编号、演练主题、演练日期 |
| 车辆检查 | `gear` | 车辆 | 车辆编号、检查日期、燃油余量 |
| 急救包清单 | `medkit` | 急救包 | 包体编号、物品名称、现有数量 |
| 氧气余量 | `oxygen` | 氧气 | 瓶体编号、当前压力、预估时长 |
| 队员定位 | `position` | 定位 | 定位编号、队员编号、经度坐标 |
| 水源定位 | `hydrant` | 水源 | 水源编号、水源类型、水源压力 |
| 障碍物标记 | `barrier` | 障碍 | 障碍编号、障碍类型、障碍位置 |
| 出警简报 | `report` | 简报 | 简报编号、任务摘要、处置时长 |

## 约定

- 所有模块共享 `frontend/src/views/WorkbenchView.vue|tsx`，读写统一走
  `frontend/src/api/local-service.ts`。
- 字段、状态、动作与流转目标集中在 `frontend/src/data/modules.ts`；示例数据在
  `frontend/src/data/seed.ts`。
- 状态流转由 `local-service.ts` 统一落盘，模块级字段校验和动作规则在
  `frontend/src/domain/<模块>.ts`，共享页面不写业务判断。
- 想回到初始数据：清掉浏览器里 `rescue-logger:entries` 这一项，或调用 `resetModule(模块)`。

## 双标签页与离线一致性

- 所有模块共用同一份 `localStorage` 文档（`rescue-logger:entries`）。数据层不再缓存整页快照：
  每次写入都先读取持久层最新文档，只覆盖被改模块的读-改-写合并，因此任务登记页与转运记录页
  同时打开、相继落地时不会互相覆盖（R51 不会被后写的 T51 冲掉）。
- 主键由全局游标 `rescue-logger:entry-seq` 分配，两个标签页同时登记也不撞 id；页面通过
  `storage` 事件 + `subscribeStore` 订阅外部写入，列表刷新、关页重进、从另一页返回时数据一致。
- 登记按业务单号幂等（`uniqueField`，如转运编号、任务编号）：重复提交、离线重开重试只生效一次。
- 离线时登记与动作进入本机待发队列（`offline_queue`，见 `domain/offline-queue.ts`），按
  「模块+动作+单据」幂等键去重；恢复在线或重开页面后 `flushOfflineQueue()` 统一重放，
  失败的保留待重试，成功的出队，重复的只计数不重复落盘。
- 每次登记与动作都追加 `history` 留痕（动作、前后状态、事由、时间），撤回原因和签收事实
  始终能追到各自原记录。

## 转运记录的任务来源与签收规则

- 转运单含「任务来源编号」，状态机为：草稿 → 待确认 → 已受理 → 在途 → 已签收；
  另有 待重核、已撤回。历史老记录没有来源字段时按“历史签收”兼容（原「已确认」视同已签收）。
- 「在途交接」会持久化交接事实，撤回/重核都抹不掉；「签收确认」前由
  `domain/transport.ts` 的 `evaluateSignoff` 核对来源：
  - 来源任务已撤回或查不到、或没有有效交接：签收不生效，原办件保留并转 **待重核**，
    双方页面都能查到原受理号、交接与签收事实；
  - 待重核经「重新核验」回到在途后可再次核对，改挂有效来源后可办完签收；
  - 已签收的记录不允许撤回，签收事实永久保留。
- 任务执行「撤回记录」时（事由可填并留痕），`domain/cross-module.ts` 的
  `cascadeMissionWithdraw` 会把仍在受理/在途环节的关联转运同步转待重核，任务待办与
  转运待办同时反映原始动作；已签收的转运不受影响。

## 测试

```bash
cd frontend
npm run test:integration
```

测试用内存 `localStorage` 模拟两个手机标签页，覆盖双页相继落地不覆盖、关页重开各一笔、
重复提交幂等、R52 撤回与迟到签收、历史签收兼容、R53 无有效交接、离线队列重放等场景。
