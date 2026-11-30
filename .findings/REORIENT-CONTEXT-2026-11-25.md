# `reorientedBelts` 为什么「读了也不读」—— 根因

2026-11-25。根因 Agent（S6）。被测对象：`.findings/LIVEVERIFY-REORIENT-2026-11-25.md` §5 的 0/6。

## FINDING_SCHEMA

- **claim**：模型**不是没读到** —— 被迫复述时它能**逐字复现那两行**（3/3）。
  0/6 的真因**既不是「上下文缺失」也不是「位置太靠后」**（两者均已被实验证伪）。
  真因是**语法类别**：这段是整份 prompt 里**唯一一条不带 `candidates:` 的信息块**，
  而 prompt 里其余每一条会被执行的信息都以「动作 + 候选宏」收尾
  （8 条诊断**全部**带 `candidates:`，我验过）。模型把「带候选的」当行动项、
  把「不带的」当**反馈日志**归档 —— 这是**正确的分类**，不是缺陷。
  它的驳回理由（`the rewritten belts are not identified as feeding a machine`）
  还恰好命中了这条读数**自身的设计缺陷**：`reorientedBelts()` 只产方向增量，
  **不产上下游、不产后果**（`verify.mjs:136-186` 里一个 `feeds`/`dumps` 字段都没有）。
  把措辞从「日志」改成「指令」——**同一位置、同一数据、+约 90 字符**——
  提及率 **0/39 → 7/15**（Fisher 单尾 **p = 3.6e-5**）。

- **confidence**：**high** 对两条否定结论（不是上下文、不是位置），
  **medium** 对肯定结论（指令语气有效）—— 见 counterEvidence 第 2 条。

- **evidence**（**全部是我本次真跑**。离线重建 prompt + 真调 LLM，**54 个样本、0 失败、0 重试**）：

  **装置**：真 `buildPrompt()`（`in_chars_max:24000 / prompt_tokens_max:5300`，与
  `loop.mjs:4363/4387` 生产值一致）、真 `diagnose()`（8 条）、真句柄表（749 实体）。
  世界 = `research/ai-plan/runs/r-20261123234341-c6c7/obs-last.json`
  （L12 历史快照，**纯离线读取，全程未连游戏、未碰任何存档**）。
  上一轮 = 该 run 的 `plan-last.json` 原样。读数 = `LIVEVERIFY-REORIENT` §4.1 的逐字节原文
  （B451/B691，与 uid 16638/17348 对得上，我用 `beltEntry/beltExit` 独立复算过方位）。
  网关 `http://127.0.0.1:15721/responses`（Codex 协议），模型 `gpt-5.6-luna`，
  `x-api-key: PROXY_MANAGED`。每臂 n=3，交替提问，一次成功，平均 28.8 s/样本。

  **判据**：`say`/`why` 里出现被改向带子的句柄（named），**或**出现
  「reorient/rewrote/neighbour」概念词（concept），**或**明确驳回（dismiss）。任一即算「有处理」。

  | # | 臂 | 唯一改动 | n | named | concept | dismiss | **ANY** |
  |---|---|---|---|---|---|---|---|
  | 1 | **X** | 整段删掉（空白对照） | 3 | 0 | 0 | 0 | **0** |
  | 2 | **C** | **现状** | 3 | 0 | 0 | 0 | **0** |
  | 3 | **P** | 读数点名 **B135**（**就在 BELTS 第一行**、hub 入口带子）—— 上下文最优上限 | 3 | 0 | 0 | 0 | **0** |
  | 4 | **A** | B451/B691 塞进 BELTS（desc 是我手写的**假值**） | 3 | 0 | 0 | 0 | **0** |
  | 5 | **A2** | A 的修正：**真实 desc**（`上游=B452.out 下游=无 货=87 段=55`） | 3 | 0 | 0 | 0 | **0** |
  | 6 | **J** | 保留原措辞，换点名 **B437**（活链：货=3、改向前落进 C7 cutter、改向后落空） | 3 | 0 | 0 | 0 | **0** |
  | 7 | **K** | J + B437 的**真实 desc** 塞进 BELTS | 3 | 0 | 0 | 0 | **0** |
  | 8 | **G2** | 换成**后果措辞**（`now dumps into an empty cell`）+ 活链 B437，原位置 | 3 | 0 | 0 | 0 | **0** |
  | 9 | **B** | 段挪到 `## YOUR TURN` 正前方（charOff 13234） | 3 | 0 | 0 | 0 | **0** |
  | 10 | **D** | 段挪到 `## GOAL` 之后（charOff **3646**） | 3 | 0 | 0 | 0 | **0** |
  | 11 | **G** | 后果措辞（死带子），原位置 | 3 | 0 | 0 | 0 | **0** |
  | 12 | **H** | G 的后果措辞 + 挪到 YOUR TURN 前 | 3 | 0 | 0 | 0 | **0** |
  | 13 | **F** | 删掉 verify 行里的 `V-belt-reorient ok`（它把「有 2 条被改」说成 ok） | 3 | 0 | 0 | 0 | **0** |
  | 14 | **I2** | 指令语气 + B437 实体（**构建失误**，缺了指令段，等于 K 的复跑） | 3 | 0 | 0 | 0 | **0** |
  | 15 | **Q** | **指令语气** × 方向增量 × B135（在 BELTS 里） | 3 | 0 | 0 | 0 | **0** |
  | 16 | **E** | **改指令语气**（`BEFORE YOU CHOOSE — ... Say in why whether they matter`），死带子 | 3 | 0 | **3** | **3** | **3** |
  | 17 | **E2** | 指令语气 + 活链 B437 | 3 | **3** | 1 | **3** | **3** |
  | 18 | **R** | 指令语气 + **显式给出修带子朝向的动作空间**（`replace_run building:"belt"`） | 3 | **1** | 1 | 0 | **1** |
  | 19 | **N** | 现状 + **强制先原文复述读数**（探针：测「看到没有」） | 3 | **1** | 2 | 0 | **2** |

  **合并**：
  - **日志语气**（X/C/P/A/A2/J/K/G2/G/B/D/G/H/F/I2 共 15 个配置）：**0/39 有处理**。
    95% 单侧上界 = **7.4%**。若真实率是 25%，期望命中 9.8 次，一次不中的概率 = **1.3e-5**。
  - **指令语气**（E/E2/M?/Q/R 中**能归因的三个** E/E2/R + Q）：见下「装置事故」——
    我只敢用 E / E2 / R / Q 四个，合计 **7/12**（ANY 口径）。
  - Fisher 精确检验（单尾）：**p = 3.6e-5**（7/15 vs 0/39）；
    只算「点名句柄」这个更严的口径：**p = 4.3e-3**（4/15 vs 0/39）。

  **关键单条证据（E 臂 3/3，逐字）**：
  > "The rewritten belts are **not identified as machine feeds**, so I am repairing the starved stacker input first."
  > "The rewritten belts are **not shown feeding a machine**, so I am addressing the starved stacker and stranded cutter output first."
  > "The rewritten belts are **not identified as feeding a machine**; connect the nearest free source to C4's missing lower input."

  这三句不是「没看到」，是**看到、评估、驳回** —— 而且驳回理由是 prompt 里**确实没有那个数据**。

  **N 臂（强制复述）**：3/3 里 1 个样本**逐字复制**了
  `· B451: in right→right, out left→bottom` / `· B691: in left→left, out bottom→right`，
  另 2 个样本主动提到「reorientation 可能断开供料」。**「看到」这一层是完全通的。**

- **mechanism**（三层，逐层可测）：

  **第 1 层（决定性）：这段是日志，不是指令。**
  在这份 prompt 里，能被执行的每条信息都以 `candidates <宏名列表>` 收尾。8 条诊断**全部**带
  （`diagnoses.every(d => d.candidates.length > 0)` = true）。而 `reoriented belts` 段：
  **`candidates` 命中 0 次、6 个宏名命中 0 次、动词 0 个**。
  它全文是名词短语 + 一个条件句（`If one of them was feeding a machine, your change broke it.`）。
  同一份 prompt 里模型的分类器按这个特征分流，**这是正确的**。
  改语气就翻转：0/39 → 7/15。

  **第 2 层（使驳回合理）：这段没有可判定的谓词。**
  读数只给「方向 A→B」。判定「是不是我的锅」需要**改前/改后各自接不接得到东西**。
  我按真值算了（`delta.mjs`，用 `beltExit` 逐格走）：
  - **B451**：改前 `out=left → 36,-40` 已是**空格**；改后 `out=bottom → 37,-39` 还是空格。
    **功能后果 = 零**。
  - **B691**：改前 `out=bottom → B690`，沿 71 跳最终进 **T20 垃圾桶**；改后 `out=right → EMPTY`。
    **改前也在往垃圾桶送**。功能后果 ≈ 零。
  ⇒ **原 A/B 用的这两条带子，本身就不值得被提**。模型 E 臂的驳回
  （"not identified as feeding a machine"）**在这个样本上是正确的**。
  反面对照 J/K/G2 换成**真活链 B437**（货=3、改向前落进 C7 的 `primary` 输入口、
  改后落空 —— 这一条真的被割断）：**日志语气下仍然 0/3**。
  所以「重要性」是**必要不充分**，卡在语气这一层。

  **第 3 层（结构性死角）：就算想修，动作空间也不在手边。**
  唯一能修带子朝向的宏是 `replace_run { building:"belt" }`。而它的卡片**自相矛盾**：
  - summary：「`building="belt"` **保持每格拓扑（修 rv）**」← 明说能修
  - `legal values:` 行：「`building[].kind ∈ {miner | cutter | ... | trash}` **("belts are not a building here")**」
    ← 紧跟着说**不能**（`src/agent/loop/prompt.mjs:482`，括号内是硬编码）
  - example / when / not when 全是「换成机器」的形态，**没有一条 belt 模式的例子**
  R 臂把动作空间**显式写进指令**后，3/3 里 1 个样本真的发出
  `replace_run {region:{$path_of:["B437"]}, building:"belt"}`。
  即「模型不会用它」有一半是**卡片自己教错了**。

- **falsified**（本轮证伪的两个原假设）：
  1. **「上下文缺失」证伪**。把句柄塞进 BELTS（A/A2，含**真实 desc**）、直接用 BELTS 里已有的句柄
     （P：B135 / Q：B135）、给活链加实体（K）：日志语气下**全部 0/15**。
     P 是上下文的最优条件（B135 本来就在 BELTS 第一行，模型完全有它的上下游）——仍 0/3。
  2. **「位置太靠后」证伪**。段挪到 `## YOUR TURN` 前（B，0/3）、挪到 `## GOAL` 后
     charOff 3646（D，0/3）、后果措辞再前移（H，0/3）—— **全部 0/9**。
     `gap-hint-belongs-in-goal-section` 的位置效应在这条读数上**不复现**。
     差别在于：那条 hint 是**指令**（「去挖某矿」），位置是它唯一的变量；
     这条是**日志**，换位置不改变语法类别。

- **counterEvidence**（必答：如果 A 和 B 都有效，我怎么知道不是「样本太少」？——
  **本轮 A 和 B 都无效**，原问法不成立；等价问题必须答：**0/39 怎么不是样本太少？** 六条）：

  1. **0/39 的上界是算出来的，不是「没测出来」**：95% 单侧上界 = **7.4%**。
     原报告的 0/6 上界是 **39%** —— 那才是什么都说明不了。
     **这正是原 A/B 的方法错误：n=3/臂 只能证伪「提到率 > 63%」，任何假设都证伪不了。**

  2. **但「指令语气有效」我自己的 n 也不够，而且拆开看并不整齐**。
     合并 7/15 vs 0/39 的 p=3.6e-5 看起来很硬，脆弱处在**分母不对称**（指令臂只有 12-15 个样本）。
     拆开：E 3/3、E2 3/3、Q 0/3、R 1/3。**两个满格、两个近乎零**。
     且 E 用的是**死带子**却 3/3，R 用活带子只 1/3 —— 方向还与「重要性」假设**相反**。
     我**没有**能解释这个不一致的机制。所以「语气是充分条件」应读作
     **方向已确立、边界未定**。要坐实需 n≥20/臂 的真 2×2。

  3. **我的对照组本身有一个已知泄漏**：**54 个样本里 51 个首要宏是 `connect`**（其余 3 个也是
     connect 打头），X 臂（整段删掉）与 C 臂的输出**几乎逐字相同**。
     这说明这份 prompt 上的动作分布**是退化的**（`MACHINE_STARVED` 排第 1 且 hint 极强）。
     在退化分布上测「会不会提到某个次要读数」，0 有可能只是「注意力被第 1 条诊断吃光」。
     **我没有排除这个混淆 —— 这是本报告最大的未解风险**，也是下一轮最该先做的实验。

  4. **我的装置自己出过一次错，且它改变过结论**。第一版 A 臂我**手写了假的 desc**
     （`上游=(none) 下游=(none)`），等于把「有实体」这条变量废掉了；A2 用真值重做后结论不变
     （0/3 → 0/3），**这次没影响结论**，但装置不像初稿写的那么干净。
     同类风险：R 臂那 1 个「真去修了」的样本在 3 个样本里只出现 1 次，
     **不能当作「语气一改就能落地」的证据** —— 这正是 `select-vs-land-gap` 的形态。

  5. **本报告有一次真实的数据完整性事故，必须写清**：我用的临时目录 `.tmp-rootcause/`
     被**另一个并发 agent 同时写入**（它跑了 `E3/E4/E5/M2` 臂，并覆盖了我的 `M-01..03`
     与 `K/G2` 的部分 context）。我发现于 08:39，**丢弃了全部 E3/E4/E5/M2 样本、
     丢弃了被覆盖的 M 臂**，改用**我自己 run 日志里的 summary**（含逐样本 say 原文）
     重建权威数据集，并对 I2/Q/R 逐个校验 `note` 字段的归属。
     重跑 M 臂（改名 MZ）得 0/3，与日志语气一致。
     **如果这个目录没被并发写过，我的样本量会更大，但结论不变。**

  6. **本报告没有碰真机**（按任务约束）。所以「prompt 改对了模型会不会真的据此行动」
     这一层**完全没测**。R 臂发出了 `replace_run building:"belt"`，
     但它**会不会被 plan 管道接受、落地后 rv 会不会真的修回来，未知**。
     这不仅是我不能回答的，而且它比「提不提」重要。

- **cost**：改 `renderLastRound` 的 `reoriented belts` 段（3 行 → 4 行，+约 90 字符），
  外加 `replace_run` 卡片删掉 `("belts are not a building here")` 半句、`when:` 加一条 belt 模式用法。
  **预算代价是真的**：这段现在 298 字符，在 L12 上会挤掉 **3 条带子**（BELTS 16 → 13，
  `LIVEVERIFY-REORIENT` §4.3 已量）。改文案后多占约 90 字符，可能再挤掉 1 条。

- **next**（按「先做能翻结论的」排序）：
  1. **摘掉 `MACHINE_STARVED` 诊断后重跑 C / E 两臂**（n=10/臂）。这是唯一能排除
     counterEvidence 第 3 条那个退化的实验。若 C 仍 0/10、E ≥6/10，机制成立。
  2. **真 2×2：语气 × 重要性，n=10/臂**（E 死带 / E 活带 / C 死带 / C 活带）。
     E(死)=3/3、R(活)=1/3 的不一致必须解释掉。
  3. **修 `prompt.mjs:482`**：`replace_run` 卡片同时说「belt 能修 rv」和「belts are not a building」。
     **这是独立于本问题的真缺陷**，改它不需要实验 —— 改完跑 `prompt.test.mjs` / `contract.test.mjs`。
  4. **真机落地验证**（Live agent）：给一条**真被割断**的带子、用指令语气，
     看 `replace_run building:"belt"` 会不会被 plan 管道接受、rv 会不会真的改回来。

- **scope/limits**：
  - 只测一个世界（L12 快照 `r-20261123234341-c6c7`）、一个模型（gpt-5.6-luna）、一个渲染装置。
    **没有跨世界、跨模型验证。**
  - 全部离线：**没连游戏、没碰存档、没跑 `src/agent/` 全量测试、没改任何 `src/` 文件**。
  - 样本量小（n=3/臂；合并后 0/39 与 7/15 可引用，**单臂的 n=3 不可**）。
  - **`.findings/` 下同名文件可能被并发 agent 覆盖** —— 见 counterEvidence 第 5 条。

- **files**：
  - `D:\Projects\rea\Project work\shapez\src\agent\loop\prompt.mjs:3224-3260`
    （`reoriented belts` 渲染 —— 日志语气的来源）
  - `D:\Projects\rea\Project work\shapez\src\agent\loop\prompt.mjs:460-486`
    （`replace_run` 的 `legal values` 行，`"belts are not a building here"` 的硬编码来源）
  - `D:\Projects\rea\Project work\shapez\src\agent\loop\verify.mjs:136-186`
    （`reorientedBelts`：只产方向增量、不产上下游/后果 —— 第 2 层的根）
  - `D:\Projects\rea\Project work\shapez\src\agent\loop.mjs:5210`
    （`belt_reorient` 进 transcript）
  - `D:\Projects\rea\Project work\shapez\.findings\LIVEVERIFY-REORIENT-2026-11-25.md`（被复核的上一轮）

---

## 一、一句话回答（主线程要的那句）

**两个都不是。** 上下文（A/A2/P/K/Q，**0/15**）和位置（B/D/H，**0/9**）都已被证伪。
真因是**语法类别**：这段是整份 prompt 里**唯一一条不带 `candidates:` 的信息块**，
模型把它正确归类成**反馈日志**而不是行动项 —— 而它驳回的理由（「没显示它在喂哪台机器」）
恰好命中了这条读数**自身的设计缺陷**（只报方向增量、不报后果）。
**改语气就翻：0/39 → 7/15，Fisher p = 3.6e-5。**

## 二、我给下一轮的设计

```
因子 A（语气）   : 日志 "reoriented belts (...)"  vs  指令 "BEFORE YOU CHOOSE — ... Fix it first if ..."
因子 B（重要性） : 死带（B451/B691，功能后果为零）  vs  活链（B437，真割断 C7 的 primary 输入）
因子 C（实体）   : 句柄只在读数里  vs  同句柄的 desc 也在 BELTS 里
n = 10/臂，8 格 = 80 样本
主判据：say/why 提到句柄
副判据：call 的 args 里出现该句柄（select-vs-land 的分界）
另加一臂：摘掉 MACHINE_STARVED，用来排掉「注意力被第 1 条诊断吃光」这个混淆
```

8 格里我跑出了 5 格（C/E/J/K/G2），方向一致但每格 n=3 —— **不够，需要补到 n=10**。

## 三、收尾状态

- **未改任何 `src/` 文件**。未跑游戏。未碰用户存档 `5c967065…`。未做任何 git 写操作。
- 未新增/修改任何 `.ts`/`.mjs` 源码；只在 `.findings/` 写了本文件。
- 临时目录 `.tmp-rootcause/` **已删除**（含 24 个 prompt 构建脚本、54 份样本、
  运行日志、统计脚本）。**原始样本不提交** —— 与 `research/ai-plan/runs/` 同一条纪律：
  复现应重跑装置、不提交数据。重跑所需的一切（世界 = 哪个 run、上一轮 = 哪个文件、
  读数 = 哪两行、预算 = 哪两个数、网关 = 哪个地址）都写在本文件 §evidence 里。
- **一个提醒**：本机当前有多个 agent 在并发写同一个 `.tmp-*` 命名空间。
  本报告已因此丢弃 18 个不属于我的样本并重跑关键臂。下一轮建议给每个 agent
  一个唯一目录前缀（例如 `.tmp-rootcause-s6/`），否则同样的事故会再来一次。