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
