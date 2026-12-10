# 规范库首轮落地：shapez 整改记录

2026-12-10。主线程执行。依据：`D:\Projects\docs\`（2026-12-05 ~ 12-10 新增 §十四~§十八 + 两个检查器）。

## 背景与扫描数字

| 检查 | 命令 | 结果 |
|---|---|---|
| 全仓扫描 | `node tools/check-repo.mjs --scan-all /d/Projects` | **16 仓 16 个有违规**（2026-11-29 时 15 仓全违规，本次实际扫到 17 个表头含 worktree 去重后 16） |
| 风格底座 | `node tools/check-style.mjs --scan-all /d/Projects` | 9 个仓缺格式化配置，4 个仓完全无 CI |
| 机器体检 | `node tools/check-process.mjs` | **D 盘只剩 12-13G（2.5%）**，无进程泄漏 |

## shapez 整改（本轮已完成，提交 f6cc651）

| 项 | 依据 | 处置 |
|---|---|---|
| [7] 本机绝对路径 | §2.1.1 | **27 个文件 126 行**清洗：`.findings/` 11 个 55 行、`docs/gui/VERIFICATION.md` 47 行、coldstart mock ×5、live/results、CHANGELOG、gui mock/i18n、research 文档。Steam 路径→`<游戏安装目录>`；`C:\Users\Administrator`→`<本机用户目录>`；本仓绝对路径→相对。剩余 5 处报点逐项核实为良性（Program Files 白名单 / mock 假想路径 / selftest 攻击串） |
| [1] 缺 .gitattributes | §3.4.1 A 级 | 新增（`* text=auto`；.sh LF / .ps1 CRLF；二进制清单）。仓库实测 273 个 .mjs 全 w/lf，零 renormalize 需要 |
| 缺 .editorconfig | §A | 模板复制 + **一处按仓库事实改写**：JS 族 2→4 空格（`awk` 实测 src/ 4 空格，模板默认 2） |
| [9] 缺声明块 | §9.2.2 | README/README-EN 补「高一牲 vibe coding」块（产品类型=游戏桥接工具库） |
| [5] 缺 CODE_OF_CONDUCT | §9.3.1 | 新增 Contributor Covenant 2.1 |
| [3] commit type ×3 | §3.2 | 历史不 rebase（`提示词-修复仓库缺口` 明文），今后遵守 |

**验证**：check-repo [1][5][9] 全消；全量测试 863/831/28/4 失败身份与基线逐字节一致（23 既有 + 5 条 T5 故意红）；bridge selftest 1/1。

## 其它仓库处置

| 仓库 | 发现 | 处置 |
|---|---|---|
| Overwatch | 分支领先 origin 19 提交（实际 5 未推 + upstream 未设）| 已推 `feat/evidence-gate-and-failure-paths`（6 提交，含滞留的 .editorconfig），upstream 已设。残留 [7] 绝对路径全是泛化示例（`D:\foo`、`<...>`），经 PUBLISH-TRIAGE 判定属 PUBLIC/SANITIZE 已脱敏档，不动 |
| skinsprite | 6 提交未推 | 已推 main |
| thunderbackup | 3 提交未推，**push 被 GitHub 邮箱隐私拒** | 已诊断，待用户：`sqkl520soap@gmail.com` 是 primary 且 visibility=private，GitHub 的「Block command line pushes」拒绝暴露它。两条路：①设置页关掉该开关；②`git filter-branch`/`filter-repo` 把 3 条待推提交的 author/committer email 换成 `201424841+sqkl520@users.noreply.github.com`。远端已有 3 条同邮箱提交（先于开关生效），所以改邮箱只处理未推的 3 条即可，无需全量重写 |

## 与规范的差异点（如实记录）

1. **§18 任务清单**：本轮清单已立并逐格推进。
2. **§14 多 Agent 分工**：路径清洗是「逐行可验证的机械替换」但涉及 27 个文件——按 14.5 第 2 问（多 agent 会不会碰同一文件）判**主线程自己做**；需要调查判断的三项（D 盘盘点、ledger 修复、CI 评估）派 workflow。
3. **检查器已知误报**：check-repo 对 `D: 表格列`、`E: 正则`、`C:1/12` 这类模式有误报（§9.3.1 已声明「待人工判定」），本轮所有 [7] 报点都逐行打开核实后才动手，没有盲替。

## Workflow 三项结论（2026-12-11，6 agent 全部完成、验证通过）

### delivery-ledger 修复（已提交 2997b30）

根因：`buildLedger` 声明 3 个形参，但 2b 项的 `extra()` 闭包引用了第四个变量
`builtDiagnoses`（只存在于 `rebuildPrompt` 返回的 `meta.diagnoses`）。extra 懒执行，
所以 rebuildPrompt 正常打印、buildLedger 第一轮建表才炸。最小修复 2 处，
真实快照三轮账本表全部产出。验证 agent 另发现一个**既有**外观 bug（--sections
第二段起 size 列 NaN，HEAD 同样有），未修，记录在此。

### CI 门禁评估（只评估，未实施）

结论：**不建议上 eslint/biome**。145 个 src .mjs 实测无分号 100%、4 空格 146/147、
0 CRLF、0 尾随空白——代码比格式化器输出还整齐，装 linter 是用 241 条存量违规换
近零收益，正好踩中《代码风格规范》§四「不允许上有存量违规的全量门禁」。
真实风险是「新红灯混进已知 28 条失败里没人发现」。建议（未实施，待用户拍板）：
最小 CI workflow = selftest:bridge(19) + selftest:mcp(97)（今天就是绿的）+
「node --test 失败集合必须恰好等于审计过的 28 条名单，多一条少一条都红」的基线闸；
等 T5 落地、基线清零后删名单转全绿门禁。评估中顺带发现两个真问题：
`loop.mjs:966` 重复的 `report:` 键（同值无害但真）、`loop.mjs:822` `GOAL_TARGET`
死常量（grep 全仓 0 引用）——均未修。

### D 盘空间盘点（只报不删，验证 agent 抽查后修正了两处数字）

- 基线：477G 总量，已用 466G，可用 12G。
- **① 档（不问就能清，约 14.7GB）**：new-api gobuild 3.86G + web/node_modules 1.32G +
  gogorm 测试 exe 0.34G；rea/rea680 node_modules 0.96G；sessionvault node_modules 1.07G
  （其 win-unpacked 386M 被验证 agent 从 YES 降为 ASK——含 exe 和自动更新清单）；
  dsh-fcl FCL/build 1.25G；hyperframes 0.40G；Tulpa .venv 0.28G；BlackBoxPro loom-cache
  ~0.36G；Java/gradle 重复 zip 0.39G；**CloudMusic Cache 4.35G**。
- **② 档（已证实字节级重复，保一份省 5.4GB）**：SAKURA zip 双份 2.24G、world.zip 1.37G、
  047-Blender zip 0.67G、图片.zip 0.47G、QQ 录屏 0.40G、FeverGames 三版本 ~1.1G。
  （只对了字节数和 mtime，未跑哈希。）
- **③ 档（ASK，落地可回收 60GB 级）**：dsh-fcl output **50 个** APK 7.85G（报告原写
  104 个是含非 APK 文件的目录条目数，验证 agent 修正）+ 隔离区 1.9G；Thunder 测试沙盒
  4.7G；opencode/chatgpt-desktop 证据 JSON 3.0G；HarnessResearch 第三方克隆 4.1G
  （25 个条目）；_ai-workspace _memtest 2.8G（10 个 MC 服务器测试副本）；QQ 媒体
  （Thumb 10.1G + Emoji 7.0G）；.minecraft versions 14.7G；yinghha 逆向区 6.8G。
- **NO（不动）**：Steam 88G / NTE 92G / Adobe / IDE——用户主动装的内容。
- 未验证部分：QQ 分项 du 三次超时只有总量；重复对未跑哈希；VSS 卷影占用读不到；
  D:/Server 只测到部分；C 盘未盘。
