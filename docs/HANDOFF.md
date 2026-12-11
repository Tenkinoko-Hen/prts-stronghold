# PRTS Stronghold 跨设备通用接续文档（HANDOFF）

本文件随 `origin/main` 自动同步，用于家里电脑 ↔ 常用电脑之间零摩擦接续开发。  
**换机开干**直接说 **「上班」**；**准备收工/换机**直接说 **「下班」**（详见 §3）。

---

## 1. 仓库与协作约定

- **远程仓库**：`https://github.com/Tenkinoko-Hen/prts-stronghold.git`（唯一开发主线 `main`，不建长期平行分支或子模块）
- **规则与技能单一真相源**：跨机通用铁律与 SOP 技能集中在 [AGENTS.md](../AGENTS.md) 与 `.agents/skills/`（`prts-kv-hotupdate`、`skland-import`、`self-retrospective`），随 `origin/main` 双机自动同步；本机全局 `GEMINI.md` 仅允许存放单机专属模型/算力调度覆盖规则（不入 Git，互不污染）。
- **严禁提交**：`dist/`、`dist-plaza/`、`work/`、`release/`、`.exe`、`.apk`、任何签名密钥（`.jks`/`.p12`/`.pfx`/`.clixml`）、真实对局战报 JSON、玩家名、原始抓包，以及本机临时未跟踪工具（如 `docs/Npcap残留清理修复.bat`）。
- **禁止未经授权执行**：`git tag`、GitHub Release、`git push --force`。

---

## 2. 当前架构基线（请勿回退）

1. **单主线三端产物**：
   - **完整版（`products/stronghold/`）**：`PRTS Stronghold`（`com.prts.stronghold` / `com.prts.stronghold.mobile`），PC 5 域桌面终端 + 悬浮窗 + MuMu 贴边抽屉 + 无线副屏；Android Full 随行版（免 Root，严格不含阵容工坊与趣味工具）。
   - **纯净版（`products/telemetry/`）**：`PRTS Stronghold Lite · 卫戍战报仪`（`com.stronghold.telemetry`），仅保留战报与实时态势，剥离攻略与桌面盟约 OCR。
   - **公网网页广场（`src/plaza/` → `dist-plaza/`）**：托管于 Cloudflare Workers Static Assets（`prts-stronghold-plaza` → `https://plaza.prts325.top`），含首页、阵容广场、在线配阵、免登录卫戍图鉴、`05 留言板`（`/board` 共创讨论/建议投票/Bug 看板/私密工单）与 `06 环境周报`（`/meta`）。
   - 共享源码统一经 `src/brand/productBrand.ts` 读取品牌，禁止硬编码单一产品名；全端软件与网页广场统一支持四套终端主题切换（「卫戍协议终端」「乌萨斯齐心团」「"全能的"可露希尔」「工业黑金」）。
2. **采集与原生底座**：
   - PC 端采用纯标准库 Python `PRTS-Worker`（`electron/prts_battle_core/*`）+ Windows 原生 OCR 禁选兜底 + 零注入算力采样 + Npcap 检测安装，默认管理员启动。
3. **云端线上架构（零扣费熔断已生效）**：
   - **API / 媒体 / 热更 Worker（`prts-stronghold-api`）**：主域 `https://api.prts325.top` & `https://cdn.prts325.top`（`.ggff.net` 仅作存量 `v3.0.0` 旧壳兼容回退）。
   - **D1 数据库（`prts-stronghold-db`）**：migrations `0001..0006`（`releases` / 账号 / 广场阵容 / 评论 / 短分享码 / 工单 / 共创留言板 / 环境周报去重与按日预聚合），支持 `SUPER_ADMIN_EMAILS=qingshihen@gmail.com` 超管权限。
   - **存储与发信**：KV `PATCHES` 私密托管热更包；R2 `prts-stronghold-media` 启用 `8.0 GB` / 月写 20 万 / 月读 150 万硬熔断 + D1 防穿透；阿里云华东 1 DirectMail `mail.prts325.top`（`noreply@mail.prts325.top`）启用日限 180 / 累计 1,900 硬熔断；安装包分流夸克网盘（`https://pan.quark.cn/s/ef6c74639c03`）。

---

## 3. 七线常驻分工与上下班换机手册

本仓库在 T3 Code 常驻置顶 **7 条独立专线**（本机线程映射保存在仓外忽略文件 `work/t3-threads.local.json`，双机状态通过本文件 §4 七线看板自动同步，任何专线严禁 `git add -A`）：
- **`01｜总控 & 四端客户端`**：Windows / Android × Full / Lite 四端开发、原生底壳打包与上下班全线总调度（独占 `electron/`、`android/`、`products/`、`scripts/`、`src/desktop|mobile|telemetry|shared|components/` 与 `dist/`；**功能测试入 `main` 后不直接推热更，统一向 `05` 投递待推单**）。
- **`02｜网页广场 & 云端服务`**：`plaza.prts325.top` 页面、留言板前端与 Cloudflare Worker / D1 接口维护（限定 `src/plaza/`、`vite.plaza.config.ts`、`cloudflare/` 与独立 `dist-plaza/`；**构建验证入 `main` 后不直接 `wrangler deploy`，统一向 `05` 投递待部署单**）。
- **`03｜阵容采编 & 图鉴运营`**：森空岛 / 贴吧 / NGA 三源新阵自动精筛、去重、15 回合三阶段优化补全与**本专线直推生产 D1 立即生效**（用户在 `01` 或 `03` 直接发 **「确定」** 即触发免挑拣全自动精筛入库并回写 `prts-bjs4` 结案防重；免进 `05` 排队，临时脚本与 SQL 走 `work/` 零源码污染，与代码线 100% 安全并发）。
- **`04｜用户工单 & 社区反馈`**：后台工单（`tickets`）与留言板（`board_posts`）巡检、断连分诊；**纯答疑/排障私密工单由本专线直推结单**，**依赖新版本上线的工单结单与全站更新公告统一挂入 `05` 随发版同步推**（只读源码，实锤代码 Bug 输出诊断单转交 `01`/`02`）。
- **`05｜发布总闸 & 集中推送`**：唯一对外发版审批台——接收 `01`/`02`/`04` 投递的待推项，汇总展示《📦 待集中推送看板》（区分 `[前端热更可发 3.0.1]` 与 `[涉原生底壳·仅 3.1.2 测试]` 并预拟合规 `notes`），**未获用户本人在 `05` 明确拍板严禁推送**；开推前必核 `git status` 干净门禁（主目录有他线未提交改动时走临时 `git worktree` 隔离构建），一站式合并执行双源热更（OSS + KV）、网页/Worker 部署与关联工单结单/公告。
- **`06｜需求预演 & 产品想法`**：独立脑暴与交互原型沙盒——只读主仓源码，在仓外 `scratch/` 输出浏览器可打开的 HTML 原型验证手感（零源码污染），阶段结论归档至 `docs/*_DESIGN.md` 随 Git 双机同步，定型后拆解规格单移交 `01`/`02` 实装。
- **`07｜宣发视频 & 物料制作`**：抖音（`9:16` 竖屏 / `3:4` 主页安全区 `y=232..1662`）与 B 站/小红书（`16:9` 横屏）`60fps` 推荐/实操教程视频、双端封面、SRT 字幕与三平台零外链通用简介/置顶评论制作（沿用 `60.000fps` 原生实录 + OpenCV `float32` 亚像素重采样 + C² 弹簧阻尼运镜 + 180° 快门动态模糊 + Fitts 弧线光标 + 《Ens Inexorabile》人声频段挖槽闪避 + `1.08x` Fish Audio 曼波配音标准；只读主仓源码，渲染脚本与成品仅写仓外 `D:\download\prts-v*-promo-*`、`work/promo-*` 或忽略目录 `release/`，严禁将音视频或临时脚本入 Git）。

### 3.1 快捷口令「上班」（在 `01｜总控` 触发）

1. **安全同步远端**：执行 `git fetch origin && git status --short`。若工作区干净，直接 `git pull --ff-only origin main`；若有未提交改动或并发施工先汇报现状不强覆盖。
2. **重读最新规则与七线自动建齐**：在 `git pull` 后**必须重读**最新 [AGENTS.md](../AGENTS.md)、`.agents/skills/`、下方 §4 快照与 `git log -n 10 --oneline`；核对本机 `work/t3-threads.local.json` 与 `t3_thread_list`——自动将本总控对话重命名置顶为 `01｜总控 & 四端客户端`，若换机后本机尚未建齐 `02~07` 专线则自动补建并全部置顶（注入最新基线、目录白名单、`05` 待推池、`06` 预演归档与 `07` 60fps 宣发视频标准），若已有专线但规则或跨线基线发生更新则经 `t3_thread_send(freshContext: true)` 刷新对应子专线记忆。
3. **本机条件核对**：若 `package-lock.json` 有变动先跑 `npm install`；按需核对本机全局 `GEMINI.md` 双模调度配置与仓外 `work/secrets/`（`hot-update-ed25519.pem`、`aliyun-oss.json`、`cloudflare-admin-token.txt` 等，不入 Git）。
4. **输出接续简报**：用 **≤ 5 行**汇报最新 commit、七线实时基线（含 `05` 待推池、`06` 预演进度与 `07` 宣发物料状态）与待办，等用户拍板派活。

### 3.2 三端验证与构建（改动源码后必跑）

```powershell
npm test
npm run build:telemetry
npm run build:plaza
npm run build
```

> 末尾必须保留 `npm run build`，确保 `dist/` 停留在默认产品 `stronghold`。

### 3.3 本地原生底壳与网页广场部署命令（按需执行，安装包产物在 `release/` 不入 Git）

- **重建 Python 战报 Worker**（改 `electron/prts_battle_core/*` 或首次换机出包时，需 64 位 Python 3.12+）：
  ```powershell
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/build-windows-worker.ps1 -Product stronghold
  ```
- **打包 Windows 便携 EXE**（仅改前端/Electron 且 `work/windows-worker/runtime/PRTS-Worker/PRTS-Worker.exe` 已存在可加 `-SkipWebBuild`）：
  ```powershell
  $env:PRTS_WINDOWS_OUTPUT = 'release'
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/build-windows.ps1 -Product stronghold -Version 3.0.1
  ```
- **打包 Android APK**（签名密钥放各机本地不入 Git）：
  ```powershell
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/build-android.ps1 -Product stronghold -Version 3.0.1 -VersionCode 301
  ```
- **部署网页广场**（先执行 `npm run build:plaza`）：
  ```powershell
  Set-Location cloudflare; npx wrangler deploy -c wrangler.plaza.toml
  ```

### 3.4 快捷口令「下班」（在 `01｜总控` 触发）

1. **全线巡检与防误提交**：调用 `t3_thread_list` + `t3_thread_read` 收拢 `02~07` 自上次上班以来的最新成果、待推队列、需求预演结论（未完预演沉淀至 `docs/*_DESIGN.md`）与宣发物料产出，确认无运行中的子代理/后台任务或专线；检查 `git status --short`，按白名单精准 `git add`（**严禁盲目 `git add -A`**）。
2. **三端验证与待推池核对**：有源码改动时统一跑完 `npm test` + 三端构建（`build:telemetry → build:plaza → build`，`dist/` 留 `stronghold`）；若用户未指示立即发版，将尚未推线上的提交完整保留在 §4 `⑤ 05｜发布总闸（待推批次池）` 供换机后一键续推。
3. **覆写精简 §4 七线快照（严格 ≤ 60 行）**：直接**覆写**下方 §4，按七条专线汇总最新实时态、待推批次池、需求预演进度、宣发物料状态、近两日核心改动与下一步，**禁止无限堆叠历史流水账**。
4. **提交推送与收工单**：提交推送至 `origin/main`（不打 tag、不发 Release），返回最新 commit hash、3 行交接摘要及 1 行轻提醒。

---

## 4. 当前状态快照（七线分区看板 · 滚动覆写）

- **最后更新**：2026-12-11 18:33（公司电脑收工下班，全线 `01~09` 均已完成无在途任务；工作区干净推送 `origin/main` 供家里电脑直接说「上班」无缝接续）
- **同步基线与验收**：`origin/main` 已含 `773f898`（旧战报生涯回补 + `aiTrace` 3 项前端修复）、`88ee73a`（安卓 8 项真机修复 + 全分辨率商店描框）、`f774479` / `f8b9c58` / `3373fd7` / `57f96ad`（Mirror酱 四端原生整包更新、广场四渠道等高下载卡、自动分发 workflow 与 README 引导）；五层 `npm test` 全绿；`dist/` 停留 `stronghold`，`dist-plaza/` 已同步构建。
- **全线实时态（01~09）**：
  - **① `01｜总控 & 四端客户端`**：本机 [release/v3.2.5/](../release/v3.2.5/) 已基于 `3373fd7` 全新封装并验签含 **Mirror酱 + 安卓 8 项修复与商店描框 + M0.5 脱敏轨迹** 的四端终包（旧包已清理，测试线 `release/test-3.1.2/` 原样保留）：
    - `PRTS卫戍终端-v3.2.5-Win64.exe`：`143,813,186 B` · SHA-256 `8d1ad519...`
    - `PRTS卫戍终端[Lite]-v3.2.5-Win64.exe`：`126,222,854 B` · SHA-256 `8e44145a...`
    - `PRTS卫戍终端-v3.2.5-Android.apk`：`48,210,205 B` · SHA-256 `81a830e7...`（证书 `d891d4a7...`）
    - `PRTS卫戍终端[Lite]-v3.2.5-Android.apk`：`31,204,537 B` · SHA-256 `e7437478...`（证书 `f91a34e9...`）
    - **现网热更基线**：`3.0.1` 末版锁止（Full `3.0.1-p8` / Lite `3.0.1-p7`）；`3.1.2` 测试通道（Full `3.1.2-p39` / Lite `3.1.2-p37`）；**GitHub Releases** 已清理 `v3.0.0` ～ `v1.4.9` 共 10 个旧 Release（保留 Git Tag），现网仅留 `v3.0.1`（`Latest` + Mirror酱当前四槽位均已精准匹配 `v3.0.1`）。
  - **② `02｜网页广场 & 云端服务`**：`prts-stronghold-api` 已部署 `1fced3e`（`aiTrace` 独立 R2 桶 `prts-ai-traces` 30 天过期 + 盟约层数上限放宽至 `9999` + 熔断）；`plaza.prts325.top` 主干已含 `f8b9c58` 四渠道等高下载卡，待 `05` 拍板执行 `wrangler deploy -c wrangler.plaza.toml`。
  - **③ `03｜阵容采编 & 图鉴运营`（直推豁免）**：生产 D1「序列 I」`95` 套（含 88 套逐回合消歧精修）+「序列 0」`40` 套；三源候选池 `pending_count=0`，空闲待命。
  - **④ `04｜用户工单 & 社区反馈`**：未结工单 `0` 条、待审留言 `0` 条，空闲待命。
  - **⑤ `05｜发布总闸 & 集中推送`（待推批次池保留供回家拍板）**：
    - **`[待部署]`**：`plaza.prts325.top` 网页广场（含四渠道等高下载卡 + Mirror酱 推荐位 + 9 位赞助鸣谢展示）；
    - **`[待发版 · v3.2.5 四端终包]`**：正式发 `v3.2.5` GitHub Release + 上传夸克网盘 + 同步 `manifest.json` 顶层 `native` 与全站公告（**必检**：发布 `v3.2.5` Release 前先对齐 `.github/workflows/mirrorchyan_release.yml` 4 条匹配规则与中文/英文附件名，且先建 Draft 传齐 4 包再 Publish，让 Mirror酱 自动拉取 `v3.2.5` 一次到位；`v3.2.5` 正式上线后再撤下 `v3.0.1` Release）。
  - **⑥ `06｜需求预演 & 产品想法`**：已将 `AutoTavern` 论文与代码精髓全文融合重构为 **PRTS-Pilot v5 终版方案**，归档至 Obsidian 知识库 `开发笔记/PRTS-Pilot 自训练 AI 决策与本地托管总方案（v5）.md`（含 `Encoder Parity Gate`、三档模型阶梯、六道防坍塌防线与家里 `i9-13900` 定时增量拉取 R2 脚本设计）；M0.5 端到端数据采集已全部封进 `v3.2.5`，随时可在家里从 M0/M1 启动。
  - **⑦ `07｜宣发视频 & 物料制作`**：`v3.2.5` 宣发物料与「突破 325 人 × 抢先内测」559 字群公告均已落盘至公司本机 `release/v3.2.5-promo/`，零源码改动，空闲待命。
  - **⑧ `08｜赞助鸣谢直推` & ⑨ `09｜接入 Mirror酱`**：D1 赞助鸣谢表已上线并可见 **9 位**赞助者（含最新 `白鹭 ¥8.88`）；Mirror酱 四端原生更新引擎、8 组真实 CDK + 50 MB 实下验收、PR #1 合并（`3373fd7`）、四槽位修正与 README/v3.0.1 引导均已完结收官。
- **家里电脑接续待办**：
  1. **换机说「上班」**：拉取最新 `origin/main` 与本快照；注意最新 `v3.2.5` 四端安装包目前位于公司电脑 `release/v3.2.5/`，若要在家里发版，可在家里按 §3.3 命令从最新 `HEAD`（含 `57f96ad` 的 `projectUrl`）重打一轮（或用手机实测安卓 8 项修复与商店描框后再统一发版）。
  2. **对齐 Mirror酱 Release 文件名并择机在 `05` 发版**：先决定 `.github/workflows/mirrorchyan_release.yml` 改中文匹配还是 Release 传英文名，再于 `05` 一站式上线 `plaza.prts325.top` 与 `v3.2.5` 四端正式版。
  3. **家里 `i9-13900` 推进 PRTS-Pilot**：按 Obsidian `PRTS-Pilot v5` 方案 §7，在 `v3.2.5` 放量收数后配置 R2 `prts-ai-traces` 定时增量拉取脚本并推进 M0/M1。
  4. **周期运维提醒**：EdgeOne **`2027-01-03`** 前续费；**`2027-01-30`** 域名转回国内办 ICP 备案；`self-retrospective` `iteration_count = 7`（下次瘦身 `12`）。
