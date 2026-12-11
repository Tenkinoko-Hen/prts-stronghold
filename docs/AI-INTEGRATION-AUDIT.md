# PRTS Stronghold · M0 剩余协议审计与 M1 特征真源 / Parity Gate 工程规格（`AI-INTEGRATION-AUDIT`）

> 本文档由 `06｜需求预演 & 产品想法` 基于 `origin/main`（`fd080ed`）源码全量只读审计产出，衔接 [AI_TRACE_TELEMETRY_DESIGN.md](AI_TRACE_TELEMETRY_DESIGN.md)（M0.5 脱敏轨迹底座），作为 **M0 协议补齐、M1 唯一特征真源 `featurizer.ts`、`Encoder Parity Gate (< 1e-6)` 与 `StrongholdBench` 回归考题库** 的跨线接口契约。
>
> **合规范围声明**：本文档仅面向公开只读态势分析、脱敏轨迹建模与前端单步只读引导研发，不涉及任何游戏自动化输入或修改客户端行为。

---

## 1. M0 剩余协议只读审计（Python vs Android）

### 1.1 传输层与帧头对齐差异

| 维度 | Python（`electron/prts_battle_core/`） | Android（`android/.../mobile/`） | 影响与处理建议 |
| :--- | :--- | :--- | :--- |
| 帧头与上限 | `!II`（`body_len`, `msg_id`），`_MAX_BODY = 131072`（`wire.py:6-7,81`） | 相同 `!II`，`MAX_BODY = 262144`（`StrongholdWireDecoder.java:25-27`） | 后续大包场景建议 Python 同步放宽至 `262144`。 |
| 捕获白名单 | `windows_capture.py:25,310-321`：`8443` 与 `6000..6999` 放行；非常规端口首帧须在 `_STRONGHOLD_DEFER_IDS` 中（**缺 `315, 317, 323, 376, 810`**） | `StrongholdVpnService.java:594`：监听全部 `dstPort != 80 && dstPort != 443` TCP 流，无首包 opcode 预筛 | **M0 必改**：若捕获大厅策略轮选（`down 810`）须同步将其加入 `_STRONGHOLD_DEFER_IDS` 与 `_DOWN_MIN_BODY` / `DOWN_MIN`。 |

### 1.2 全量已解码协议矩阵与双端分歧

| 方向 | Opcode | Python `wire.py` | Android `StrongholdWireDecoder.java` | 已核实分歧 / 缺口 |
| :--- | :--- | :--- | :--- | :--- |
| `down` | **`300`** | `phase`（`_full_state`，`wire.py:411-488`） | `phase`（`parseFullState`，`StrongholdWireDecoder.java:658-760`） | Android 跳过 `enemy_types`/`spawn_groups`/`boss_spawns`/`global_effects`/`last_hp_cost` 与 `state` 整数；**双端均跳过 `_SP_PREPARATION` 及 `_PREPARATION_BEFORE_ENEMIES[-2:]`**。 |
| `down` | **`302`** | `phase`（`_scene`，`wire.py:329-408`） | `phase`（`parseScene`，`StrongholdWireDecoder.java:772-857`） | 同 `300` 跳过区域；Android 将 `boss_records` 硬映射至 `14/15`（未适配 9 回合 `mode_single_funny`）。 |
| `down` | **`306`** | `preparation`（`wire.py:240-301`） | `preparation`（`StrongholdWireDecoder.java:902-1065`） | Python 输出 `goods_type`/`special_refresh`/`refresh_seq`/`shop_goods` 至 `lineups`；**Android 仅写入 `prep_trace`，未输出到实时 `lineups` JSON**。 |
| `down` | **`354`** | `shop_purchase_result`（`body[4:7]==\x00\x00\x01`，`wire.py:569-574`） | 归并入 `preparation`（`StrongholdWireDecoder.java:455-459`） | **语义分歧**：Python `analyzer.py:582-598` 处理 `shop_purchase_result` 时跳过 `set_prep_extras` 与 `set_player_status`；Android 一并更新。 |
| `down` | **`310/328/344/348/366/802`** | 全解码 | 全解码（`310` 略连胜连败 2B、`344/348` 略 `duration`） | 核心棋盘 `328`、广播 `366`、备战禁选 `802` 双端对齐。 |
| `down` | **`810`** | **未实现**（落入 `unknown`） | **未实现** | 策略轮选（Strategist Draft）完全未解码；须抓包确认字段结构并补入白名单。 |
| `up` | **`303/311/313/335/337/339/341/367/369/371`** | 全解码 | 全解码（`311` 仅留逃逸数） | 战斗事件双端对齐。 |
| `up` | **`315/317/323/376`** | 仅识别事件名，**丢弃请求体**（`wire.py:609-613`），且 `analyzer.py` 未消费 | **未解码** | 刷店(`315`)/购买(`317`)/穿装(`323`)/主动技(`376`)；M1 离线动作标签优先从 `306/354/328` 状态差分反推，不强依赖上行体。 |

### 1.3 `special_prep`（机变选卡）与未解析备战期字节定位

> **关键发现**：`special_prep`（三选一 / 六选一机变选卡）的候选列表**已存在于当前捕获的 `down 300/302/306/354` 封包体内**，仅因既有解析器用 `_skip` 跳过而未落盘：

1. **候选位置 ① · 场景级 `sp_preparations`（`down 300 / 302`）**：
   - `wire.py:181,186,333` 与 `StrongholdWireDecoder.java:791-793,1067-1080` 当前跳过：
     ```text
     _SP_PREPARE_SLOT = (str, 2B)
     _SP_PREPARATION  = (list<_SP_PREPARE_SLOT>, list<2B>, str, 10B)
     ```
   - 位于 `spawn_preview` 之后、`preparations` 之前；每项含候选条目字符串列表 + 2B 元数据 + 事件/池 ID。
2. **候选位置 ② · 个人级备战选择槽（`down 300 / 302 / 306 / 354`）**：
   - `wire.py:184,268` 与 `StrongholdWireDecoder.java:1035-1041` 在 `bonds` 之后、`enemies` 之前跳过：
     ```text
     list<(list<(str, 2B)>, str)> + 1B
     ```
   - 承载本机当前待选的三选一 / 六选一 / 机变 / 三连发现候选组，是未来补齐机变选卡观察的首要落点。
3. **高价值未命名头字节（需 M0 实局抓包验证）**：
   - `wire.py:242` / `StrongholdWireDecoder.java:929-931`：`level, coin, _, _, goods_type, free_refresh_cnt, special = reader.read('7B')`——其中 `offset +2, +3` 两个未命名 `u8` 极可能承载**当回合动态升本费 / 付费刷店费 / 部署上限**，应在 M0 用 1 局完整 Npcap 抓包核实语义。
   - `wire.py:252`：`_CHAR_CHESS` 在 `chess_ident(u16)` 后丢弃 `3B`（疑似星级/临时标记/购入回合）。
   - `wire.py:185,275`：`_PREPARATION_AFTER_ENEMIES` 尾部的 `list<(5B, str, list<i32>)>` 为 `effectStatus.progressStatuses`（见 [R0_REMINDER_STACKS_DESIGN.md](R0_REMINDER_STACKS_DESIGN.md)）。
4. **`skill_status` 7 字段 vs 5 元组裁剪**：
   - 协议层（`wire.py:277-278`）已解出 7 字段 `(is_active, cost, used_count, limited_count, available_round, unlock_cur, unlock_tar)`，但 `PrepTraceFrame.sk` 仅存前 5 项，丢弃了 `unlock_cur / unlock_tar`。

### 1.4 零破坏增量 Schema 扩展建议（供后续底壳升级窗口）

> **云端强门禁提醒**：`cloudflare/src/aiTraceRoutes.mjs:27-51,161-166` 实施**严格闭集键白名单**（`TOP_KEYS / FRAME_KEYS / ROUND_KEYS`）。未来启用任何下述可选字段时，**必须先由 `02` 扩充云端白名单并上线，再由 `01` 客户端上报**，否则整批触发 `400 invalid_schema`。

- `PrepTraceFrame` 可选扩展键：
  - `sp?: Array<[string, Array<[string, number, number]>]>`：非空时记录个人级机变/发现候选组；
  - `hp?: number`：本机实时血量（来自 `_preparation` 头部，消除仅终局记录 `hp` 的缺口）；
  - `u?: [number, number]`：策略技解锁进度 `[unlock_cur, unlock_tar]`（当 `unlock_tar > 0` 时写入）；
  - `uc?: number`：动态升本价（待核实 `wire.py:242` 匿名字节后启用）。
- `TraceRecordV1` 顶层可选扩展键：
  - `bannedUnits?: number[]`：来自 `down 802 / 300` 的去重禁选干员 `chess_ident` 列表；
  - `draft?: { options: string[]; picked?: string; teammatePicks?: Record<string, string> }`：来自 `down 810` 的策略轮选记录。

---

## 2. Live 总线 vs 离线 `TraceRecordV1` 逐字段对齐矩阵（`Encoder Parity Gate < 1e-6`）

> `live.py:179-180,202` 与 `BattleCaptureState.java:2740` 在局内实时轮询时**刻意省略 `prep_trace`**（仅终局附带），因此运行态与离线训练的数据入口天然分叉：
> - **实盘 Live 入口**：`BattleReport`（由 `readBattleReport(feed.report)` 构造）；
> - **离线 Trace 入口**：R2 归档的 `TraceRecordV1` + `prepTrace[k]`。
>
> 为杜绝特征编码漂移，M1 必须落地**唯一 TypeScript 特征真源 `featurizer.ts`**，且由两个极薄纯函数适配器 `fromLiveBattleReport(report)` 与 `fromOfflineTraceFrame(record, frameIdx)` 产出完全同构的 `CanonicalPrepInput` 后，再进入唯一张量编码内核。

### 2.1 逐字段对齐矩阵与 8 项致命漂移陷阱

| 字段域 | 实盘 Live（`BattleReport`） | 离线 `TraceRecordV1` / `PrepTraceFrame` | 漂移风险等级 | M1 强制归一化规则（保 `< 1e-6`） |
| :--- | :--- | :--- | :--- | :--- |
| **回合 `r`** | `lineups[self].round ?? report.current` | `frame.r`（`1..15`） | 低 | 统一取 `int(1..15)`。 |
| **阶段 `phase` & 相对时间 `t`** | 有 `livePhase / liveState`，**无 `t`** | 有 `frame.t`，**无 `phase`** | **高** | **双端一律不把 `t` 与 `livePhase` 喂入 Parity 特征内核**（或固定置 `0`）。 |
| **商店等级 `lv`** | `lineups[self].shopLevel`（可能 `null`） | `frame.lv`（`0..6`，未知为 `0`） | 低 | Live 侧 `null -> 0`。 |
| **金币 `c`** | `prepReminders?.coin`（`battleReportData.ts:484` 缺失时被强转为 **`0`**！） | `frame.c`（未知哨兵 **`-1`**） | **高（陷阱 #1）** | Live 适配器必须判 `report.prepReminders == null ? -1 : coin`，杜绝缺失态 `0` vs `-1` 漂移。 |
| **免费刷 `fr` / 刷序 `rq` / `gt` / `sr`** | 桌面全有；**安卓实时 `lineups` 缺 `rq/gt/sr/shopGoods`** | `frame.fr / rq / gt / sr` 完整 | 中 | 桌面端 100% 对齐；若安卓端启用推理，需先补齐 `BattleCaptureState.java:2641-2654` 输出。 |
| **策略技 `sk`** | `prepReminders.skillStatus`（**7 字段**，含 `unlockCur / unlockTar`） | `frame.sk`（**5 元组**，不含解锁进度） | **高（陷阱 #2）** | Parity 内核**仅消费前 5 维** `[isActive, cost, usedCount, limitedCount, availableRound]`，无 `sk` 统一置 `[0, 0, 0, 0, 0]`。 |
| **商店货架 `sh`** | `lineups[self].shopGoods`（未排序，丢弃未收录项，`identifier` 可选） | `frame.sh`（按 `[slot, price, ident, frozen]` 升序） | **高（陷阱 #3）** | Live 侧按 `chessId` 回补数值 `ident (0..427)`，固定按 `slot` 升序排列；未知 `ident` 统一映射 `UNK`。 |
| **本机单位 `p`** | 拆分为 `deployed[]` + `bench[]`；缺失坐标为 `null`；Live 会经 `squad` 将 DIY `288..311` 还原为 `charId` | 合并为 `frame.p`；无坐标 `-1`；无 `posMeta` `(0,0)`；**无 `squad`，DIY 保持 `288..311`** | **极高（陷阱 #4/#5）** | ① **禁 `pos == 0` 误判**：先算 `hasPacked = any(pos >= 65536)`，凡 `pos < 0 \|\| (hasPacked && pos === 0)` 一律归备战席 `(-1, -1)`；② **DIY 同源**：Parity 内核**严禁经 `squad` 展开 `288..311`**，双端统一按规范 `chess_ident (0..311)` 编码；③ `inst_id` 仅用于关联装备，**绝不作为数值特征**；④ 棋子按 `(isDeployed desc, y, x, chessIdent, sortedEquipIdents)` 确定性排序。 |
| **装备/装置 `eq`** | `lineups[self].equips`（含全量已穿+未穿，带 `position`） | `frame.eq`（**全量**已穿+未穿 `[inst_id, trap_ident]`，**无 `position`**） | **高（陷阱 #6）** | `eq` 并非“仅未穿戴”！双端统一用 `p[i][5]` 的 `inst_id` 反查 `eq` 得到宿主装备 `trap_ident[]`，未穿戴库存为 `eq \ union(p[*][5])`；Parity 内核忽略 `EquipUnit.position`。 |
| **本机盟约 `bd`** | `activeBonds`：钳制在 **`999`**（`stats.py:178-180`、`combatTelemetry.ts:421`），含 `opCount / active` | `frame.bd`：钳制在 **`9999`**（`stats.py:595`、`aiTraceRoutes.mjs:267`），**丢弃 `opCount / active`** | **极高（陷阱 #7）** | 双端编码前**统一钳制口径 `min(999, stacks)`**（待 `01` 将 Live 上限升至 `9999` 后可同步切为 `9999`）；仅消费 26 盟约固定槽位 `(baseStacks, tempStacks)`，不依赖 `bd` 的 `opCount / active`（`opCount` 可由本机 `p` + `eq` 确定性重算）。 |
| **公共牌池 `deckPool`** | `report.deckPool`（精确扣减 4 席 `squads` / `bench` / 金卡权重） | **离线 `TraceRecordV1` 完全不含 `deckPool / squads / 队友 bench / 队友 isGolden`** | **极高（陷阱 #8）** | 双端必须调用**同一套 `estimateParitySafePool(catalog, bannedBonds, selfP, prevRoundTeammateBoards)`**，仅基于本机 `p`（精确 `upgrade_num`）与 `rounds[r-1].boards`（队友可见单位按 1 张下界扣减）估算余量；绝不在 Parity 主干中直接读取 Live 独占 `report.deckPool`。 |
| **队友上回合战况 `rounds[r-1]`** | 实盘读 `report.roundLineups[r-1]` + `report.rounds[r-1]`（**严禁读实时变动的 `lineups[teammate]`**） | 读 `record.rounds.find(x => x.r === r - 1)` | **极高（防泄漏红线）** | ① **严禁读取 `rounds[maxRound].hp`** 用于 `r < maxRound`（该字段在 `aiTraceReporter.ts:361-366` 仅写终局血量，读取即严重未来标签泄漏！）；② 因 Android 回退路径 `boards[*][4]` 含临时 `inst_id`（`aiTraceReporter.ts:417-423`），队友棋盘特征仅消费单位 ID + 位置，不消费装备列表，直至 `01` 统一为 `trap_ident`。 |
| **局静态元数据** | `V3_1_1`、`aceffect_band_*`、未排序 `bannedBonds`、含 `bannedOperators` | `seq1`、排序去重 `bannedBonds`、无 `bannedOperators` | 中 | 统一归约 `catalogVersion -> seq1/seq0`、统一别名（`aegirShip->egirShip`, `leithanienShip->lethaniaShip`）、`aceffect_band_*` 与 `band_*` 映射至同一 `strategistIdx`，忽略离线缺失的 `bannedOperators`。 |

### 2.2 `Encoder Parity Gate` 自动化门禁验收标准（M1 必过）

1. **取样**：截取至少 `3` 场真实 Npcap 完整对局（须覆盖：**高叠层 `>999` 局**、**含 DIY 干员 `288..311` 局**、**带召唤师 `posMeta[1]===3` 与穿装局**）。
2. **双路径并行编码**：
   - 路径 A：在每个备战状态变更点截取桌面 Live `BattleReport` → `fromLiveBattleReport()` → `featurizer.encode()`；
   - 路径 B：对局结算经 `aiTraceReporter.ts` 构造并过 `aiTraceRoutes.mjs` 同款归一化生成 `TraceRecordV1` → `fromOfflineTraceFrame()` → `featurizer.encode()`。
3. **硬断言**：
   - 所有逐帧张量（`globalVec`、`tokenFeats`、`tokenMask`、`actionMask`）逐元素最大绝对误差 **`max(|A - B|) < 1e-6`**；
   - `rule_hash` 与 `feature_schema_hash` 字符串 100% 相等；任何不一致直接阻断训练导出与模型加载。

---

## 3. 解包表真值、坐标系规范与确定性 `rule_hash`

### 3.1 `seq1`（`V3_1_1`）核心词表真值（已核实零缺口）

| 资产 | 来源文件 | 精确规模 | 关键建模边界 |
| :--- | :--- | :--- | :--- |
| 干员棋子 `chess_by_id` | `electron/prts_battle_core/stronghold_catalog.json` | **`312`**（`0..311` 连续）：`156` 普通 + `156` 精锐 | 含 `144` 固定干员 + `12` DIY 槽（`288..299` 普通，`300..311` 金卡）。**特例**：`155` 张普通棋子 `upgrade_num=3`，**仅 `230`（`char_274_astesi` 星极，2 阶）`upgrade_num=2`**！ |
| 装备/装置 `trap_by_id` | 同上 | **`116`**（`312..427` 连续）：`65` 普通 + `51` 精锐 | `shop_equips` 与 65 件普通装备 1:1；另有 5 件 6 阶合成专属装备（`trap_1145/1148/1151/1154/1156`）仅在 `pactEncyclopediaData.json` `weapons[70]` 中出现。 |
| 公共牌库份数 | `pool_copies_by_tier` | `T1:12, T2:14, T3:18, T4:16, T5:8, T6:5` | **无按本概率表**：商店在 `1..shopLevel` 全部解锁阶数剩余总份数中无放回均匀抽样（`deckPoolMath.ts:89-164`）。 |
| 序列 ID 漂移隔离 | `src/data/strongholdChessCatalog.json` | `seq0 (V3_1)` vs `seq1 (V3_1_1)` | `seq1` 新增 2 名干员导致 **`ident >= 206` 整体 `+2` 偏移**（`chess 0..309 -> 0..311`，`traps 310..425 -> 312..427`）；**严禁跨序列混用整数 ID**。 |
| 盟约 / 策略家 / 首领 / 战场 | `pactEncyclopediaData.json`、`enemy_power.json`、`officialBattlefields.json` | 盟约 **`26`**（10 核心 + 16 附属）、策略家 **`61`**（wire `aceffect_band_*` 73 项）、首领 **`17`**（10 常规 + 7 隐藏）、战场 **`10`**（`bf-01..06, bf-09..12`） | `suntShip`（绝技）无专属干员；10 张战场全部含 `tiles`（Boss）与 `midTiles`（常规）双层差异（`hasMidDiff=true`）。 |

### 3.2 棋盘坐标与朝向真值（`battleReportData.ts:168-197`）

- 有效网格：`4 行 (y ∈ 0..3) × 10 列 (x ∈ 0..9)`，其中 **`x = 9` 恒为不可部署过渡列**，合法部署格严格落在 `x ∈ 0..8, y ∈ 0..3` 且 `tile ∈ {'ground', 'high', 'special'}`。
- 解码规则：
  - `hasPackedBoard = any(pos >= 65536)`；
  - 备战席：`pos < 0 || (hasPackedBoard && pos === 0)` → `(x=-1, y=-1)`；
  - 打包坐标（`pos >= 65536`）：`x = (pos & 0xffff) - 2`，`y = 5 - (pos >>> 16)`；
  - 旧式平铺（`!hasPackedBoard && pos >= 0`）：`x = pos % 10`，`y = Math.floor(pos / 10)`。
- `posMeta = [b0, b1]`：`b0` 为朝向（`0=上, 1=右, 2=下, 3=左`）；`b1 === 3` 仅在非真实干员（`ident >= 312` 或非 `char_` 前缀）时表示装置，**必须豁免召唤师/战术家本体（如 `char_427_vigil`、`char_4179_monstr`）**。

### 3.3 紧凑 Token 布局（`N ≤ 64`）与 `rule_hash` 锁

- **固定槽位预算（总计 `N = 64` Token，确保 4C8T 低配 CPU 单步 `< 35ms`）**：
  - `1` 个 **Global Token**：模式/难度/回合/商店等级/金币/免费刷/刷序/策略家/主动技状态/本机 26 盟约 `(base, temp)` 向量/禁选盟约 multi-hot/目标体系条件槽（`targetArchetype`，未选攻略置零）/上回合队友汇总压力（漏怪、Boss 伤）；
  - `6` 个 **Shop Slot Token**（`slot 0..5`）：货架棋子/装备三合一表示 + 价格 + 锁定标志 + Parity-Safe 牌池余量估算 + 距追金还差几张；
  - `24` 个 **Self Piece Token**（场上优先 + 备战席，装备向量直接池化融合进宿主干员 Token）：三合一实体表示 + 坐标 `(x, y, dir)` + 精锐标记 + 已穿装备融合特征；
  - `16` 个 **Unequipped Item Token**：未穿戴装备/装置池（`eq \ union(p[*][5])`）；
  - `17` 个 **Teammate & Context Summary Token**（按需补齐 3 队友核心盟约/上回合主力骨架摘要与空位 padding mask）。
- **数值压缩**：全部连续标量（金币、刷序、盟约层数、Boss 伤、面板数值等）统一经 **`symlog(x) = sign(x) * log1p(|x|)`** 压缩。
- **确定性 `rule_hash` 计算**：
  ```text
  rule_hash = sha256(canonicalJson({
    featureSchemaVersion: "prts-featurizer-v1",
    catalogVersion,                  // "seq1"
    strongholdCatalog: { version, chess_by_id, trap_by_id, shop_equips, modes, pool_copies_by_tier },
    covenants: pact.covenants.map(c => [c.id, c.type, c.activeCount]),
    strategies: pact.strategies.map(s => [s.id, s.bandType, s.hp, s.relateBonds]),
    battlefields: officialBattlefields.map(b => [b.id, b.tiles, b.midTiles]),
    bosses: enemyPower.bosses,
    activitySha256: enemyPower.activity_sha256
  }))
  ```
  `rule_hash` 强制写入训练数据清单、模型权重 `manifest.json` 与前端 WASM 加载器；**任一端不匹配直接拒绝加载或续训**。

---

## 4. 动作空间、合法动作掩码真值与 M0 待补常量表

### 4.1 已有真值规则

| 动作原语 | 掩码规则（基于现有代码真值） |
| :--- | :--- |
| **买格 `BUY(k)`** (`k ∈ 0..5`) | 槽位 `k` 存在 ∧ (`c < 0` 或 `c >= price`) ∧（备战席未满 ∨ 购入触发精锐自动合成，注意 `ident=230` 星极 2 合 1，其余 3 合 1） |
| **锁/解锁 `TOGGLE_FREEZE(k)`** | 槽位 `k` 存在于 `sh`（按位翻转 `sh[k][3]`） |
| **刷新 `REFRESH`** | `fr > 0`（免费刷）∨ `c >= refresh_cost`（付费刷） |
| **升本 `UPGRADE_SHOP`** | `1 <= lv < 6` ∧ `c >= dynamic_upgrade_cost`（`stronghold_catalog.json` 仅存初始升级价 `5/8/11/12/13` 或 `mode_single_funny` `1/1/5/8/10/11`） |
| **策略主动技 `CAST_SKILL`** | `sk != null && sk[0] === 1 && sk[3] > 0 && sk[2] < sk[3] && c >= sk[1] && r >= sk[4]` |
| **穿戴装备 `EQUIP(eq_idx, piece_idx)`** | 存在未穿戴装备 ∧ 目标单位存在 ∧ `attached.length < max_equip_slots` |
| **出售 `SELL_PIECE / SELL_EQUIP`** | 目标单位或未穿戴装备存在 |
| **结束备战 `END_PREP`** | 始终合法 |
| **盟约重算硬规则** | 备战席仅激活 `远见 / 奇迹 / 投资人`（`visiShip / miraShip / investShip`）；`调和`（`maniShip >= 1`）给全部场上已出现核心盟约 `+1`；`独行`（`soloShip`）仅人数 `=== 1` 时生效（`covenantBonds.ts:67,328-372`）。 |

### 4.2 剩余待从解包表 / 实局抓包补齐的 6 项精确常量（M0 收尾清单）

1. **每回合递减后的动态升本价**（核实 `wire.py:242` 两个未命名字节之一是否直接下发）；
2. **付费刷新价与策略/效果折扣规则**（默认 `2` 金币，核实 `activity_table.json` 与 `wire.py:242` 另一字节）；
3. **随回合/模式/策略家变化的场上部署上限 `deploy_cap` 与备战席上限 `bench_cap`**；
4. **单干员最大装备槽位数与完整装备合成配方表**（除已收录的 `TRANSFER_ITEM_RECIPES` 外）；
5. **`special_prep` 候选解析实现**（解码 `wire.py:268,333` 已跳过区域）与 **`down 810` 策略轮选协议实测结构**；
6. **干员（普卡/精锐）与装备出售退币公式**。

---

## 5. `StrongholdBench`（固定场景考题库）与防泄漏存储契约

### 5.1 本地训练机数据存储分层与治理规范（已在训练机落地）

- **不可变冷源归档**：从 R2 `prts-ai-traces` 增量拉取的 `.ndjson.gz` 按 `raw_traces/v1/<catalog>/<YYYY-MM-DD>/<filename>.ndjson.gz` 原样不可变落盘（应对 R2 30 天过期），严禁原地篡改。
- **原子落盘与二次零 PII 复检**：先写 `.part` → 校验压缩/解压大小上限与 gzip 完整性 → 本地二次递归扫 PII 黑名单键（命中移入 `quarantine/` 绝不入库）→ 原子替换并提交 SQLite WAL 事务索引。
- **磁盘水位熔断**：独立配置配额红线（单盘剩余 `< 30 GB` / 根目录 `>= 120 GB` / `raw_traces >= 40 GB` 自动熔断暂停同步；日志 `30 天`、日报 `180 天` 自动滚动清理）。
- **防泄漏永久锁桶（Split Locking）**：入库瞬间按 `SHA-256("prts-pilot-split-v1:" + traceId) % 1000` 固化分桶并写入 SQLite 索引，**永不跨桶移动**：
  - `train`：**90%**（`0..899`）
  - `dev_eval`：**5%**（`900..949`，仅用于 Checkpoint 选型）
  - `blind_gate_eval`：**5%**（`950..999`，永久封存，严禁用于调参或挑 Checkpoint，仅作最终发布四门控终审）

### 5.2 `StrongholdBench` 考题 Schema（M1 首批构建 200–300 题）

每道考题为一条独立 JSONL 记录（源自高分段留出局人工/规则双审核脱敏切片），支持 `10s` 内离线全量回归：

```json
{
  "caseId": "sb-seq1-pool-001",
  "catalogVersion": "seq1",
  "category": "pool_empty_stop_roll",
  "canonicalInput": { "...": "CanonicalPrepInput (过 Encoder Parity Gate)" },
  "expectedGoodActions": ["UPGRADE_SHOP", "END_PREP"],
  "forbiddenBlunderActions": ["REFRESH"],
  "minWinProbRange": [0.45, 0.85],
  "rationale": "6阶核心余量0/5，继续付费D牌为负期望，应转升本或留钱"
}
```

首批覆盖 **6 大核心决策考区**（每区 35–50 题）：
1. `pool_empty_stop_roll`（公共牌池库空/告急停 D）；
2. `level_vs_roll_timing`（关键回合升本 vs 搜牌保血权衡）；
3. `triple_merge_and_econ`（追金合成、星极 2 合 1 特例与锁格跨回合留牌）；
4. `equip_allocation_and_fusion`（核心主 C 穿装、转职装备与 6 阶合成归属）；
5. `boss_positioning_and_facing`（R14/R15 首领站位、朝向与高台/地面合规）；
6. `coop_defense_and_skill`（同盟高压漏怪兜底与策略主动技释放时机）。

---

## 6. 给 `01` / `02` 的后续协作接口摘要（待用户拍板启动各阶段）

1. **`01｜总控 & 四端客户端`（M0/M1 契约建议，当前不改业务源码）**：
   - 修复已发现的 3 处低成本对齐点：① Live `decode_raw_bonds` / `combatTelemetry.ts` 盟约层数上限统一从 `999` 放宽至 `9999`（与 `aiTraceRoutes.mjs` 对齐）；② Android `BattleCaptureState.java` 的 `lineups` 补齐 `refresh_seq/goods_type/special_refresh/shop_goods`，`rounds.boards` 装备栏统一输出 `trap_ident` 而非临时 `inst_id`；③ 抓 1 局真实 Npcap 核实 `wire.py:242` 匿名 2B、`special_prep` 跳过区与 `down 810` 结构。
2. **`02｜网页广场 & 云端服务`（若启用 §1.4 增量字段）**：
   - 仅当客户端准备上报 `sp / hp / u / uc / bannedUnits / draft` 时，先同步更新 `cloudflare/src/aiTraceRoutes.mjs` 白名单与单测并经 `05` 部署。
3. **`06｜需求预演 & 产品想法`（本专线后续）**：
   - 随时可进入 **M1 规格定稿与原型校验**：输出 `featurizer.ts` TypeScript 接口原型、`CanonicalPrepInput` 单测样例及首批 `StrongholdBench` 考题构建脚本（纯离线沙盒，零污染主仓业务代码）。
