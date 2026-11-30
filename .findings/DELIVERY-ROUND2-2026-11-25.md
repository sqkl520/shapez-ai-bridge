# 送达审计（第二轮）—— 上一轮之后的 3 个提交，真的送到模型眼前了吗

2026-11-25。投递审计 Agent（第二轮）。**全程离线**：没碰游戏、没连 bridge、没发 tx/act/step，
没改 `src/`，没 `git stash/commit/push/checkout/reset`，没读 `ANTHROPIC_BASE_URL`。
临时目录 `.tmp-audit-r2/`（**收工前已 rm -rf**）。用的是仓库现成的 `tools/delivery-ledger.mjs`
（未修改，它没有 bug —— 对齐度实测 0.01%~1.24%）。

---

```yaml
# FINDING_SCHEMA
id: DELIVERY-ROUND2-2026-11-25
role: 投递审计 Agent（第二轮）
question: >
  上一轮之后新落地的 3 个提交（dca5ae0 / 3bfe6b4 / 7978c23），真的送到模型眼前了吗？
  上一轮说「没送达」的那几项（reorientedBelts / net_effect / chain_belt_uids / tickSincePrev），
  现在还是没送达吗？
answer_one_line: >
  3 个提交里 **1 个真的送到了（dca5ae0）**，1 个送达但只覆盖到一半的快照（3bfe6b4，101/380 新增，
  48/380 仍然整段缺失），1 个（7978c23）**它声称的第二处代码修复根本不在 HEAD 里** ——
  注释写着「门槛从 120 降到 100」，代码仍是 `if (room >= 120)`，一字未改。
verdict: >
  dca5ae0 = 送达（证据：真实快照上重建 prompt，`@lower` 在 user 偏移 11252，`缺 lower槽` 在 11354）；
  3bfe6b4 = 送达但半覆盖（380 零产出快照：旧 336 full/0 short → 新 169 full/167 short/44 none）；
  7978c23 = 文档部分可信，代码部分是**假修复**（注释与代码相反）。
  reorientedBelts / chain_belt_uids / tickSincePrev 仍是死字段，一项没变。
confidence: high
```

---

## 0. 一句话结论

**「现在有 1 个修复真的到了模型眼前，第 2 个到了一半，第 3 个不存在。」**

- **dca5ae0（MACHINE_STARVED 补 slot.role）—— 真送达。** 这是三个提交里唯一一个完整闭环：
  数据算出来了 → 进了 diagnose 输出 → 进了渲染后的 prompt，而且落在**标题行**这个最显眼的位置。
- **3bfe6b4（CAPACITY 零产出按 room 降级）—— 真送达，但只覆盖一半。**
  死代码确实修活了：380 个零产出快照上短版从 **0 → 167**。但仍有 **44 个快照整段缺失**（room 中位数 22、
  最大 65，远低于任何可用门槛），而且 167 条短版里有 67 条是被**预算溢出**触发的、不是被「零产出」触发的。
- **7978c23（文档纠错）—— 文档部分对，代码部分错。** 它说「门槛从 120 降到 100」并写了 10 行注释，
  但 `prompt.mjs:4320` 至今是 `if (room >= 120)`。这不是「只做了一半」，这是**注释改了、代码没改**。
  按项目自己的话，这是本仓库第二高频的缺陷形态：**注释即文档，文档骗人**。

---

## 1. 汇总表（任务书要的四行）

| 字段 | in_diag | in_prompt | offset | 判定 |
|---|---|---|---|---|
| **dca5ae0** `slot.role` → `@${d.slot.role}` 标题行 | ✓ `slot:{"role":"lower"}`（真实快照现算，`diagnose()` 输出第 1 条） | ✓ | **user 偏移 11252**（`@lower`），11354（`缺 lower槽`）；整行 437 字符 | **送达**。渲染成 `MACHINE_STARVED [L4/blocker]: C4 (stacker) @lower; …; hint: … 缺的是 \`lower\` 槽（不是别的槽）…`。三处都活着：标题行 `@lower`、observed `缺 lower槽`、hint 里的 `` `lower` ``（140 字符 < 180，不被截断）。**历史 24395 条诊断里 `.slot` 出现 0 次 —— 这是第一次真的渲染。** |
| **3bfe6b4** CAPACITY 零产出按 room 降级 | ✓ `NO_PRODUCTION` 在 diag 里 | ✓ / ✗ | room≥200 时 `## CAPACITY` @13266（短版 115 字符）；room<100 时**整段不存在** | **送达，但半覆盖**。380 零产出快照：旧树 336 full / 0 short / 44 none → HEAD 169 full / **167 short** / 44 none。**167 条短版是新增的**（`full->short` 逐 run 对比，167/380）。44 条仍在 `dropped-for-budget`（room 2~65）。**并且 `capacity_downgraded` 恒 false**（短版是从零产出分支 `return` 出去的，没经过外层的 `form==="short"` 赋值点），工具会把它显示成 "full"。 |
| **reorientedBelts**（上一轮说 count>0 但模型 0/6 提到） | ✗（verify 有 `belt_reorient` 字段，但 55/2130 条里 **count>0 仍是 0**） | ✗ | — | **仍死。** 全仓 2130 条 verify 记录（含 `.tmp-redteam/` 18 个新 run），`belt_reorient` 字段出现 55 次，`count>0` **0 次**。渲染逻辑没问题（上一轮已用合成数据验过），**数据源从来没产出过非零值**。 |
| **chain_belt_uids / tickSincePrev** | `chain_belt_uids` ✓（`structural.mjs:1064`）/ `tickSincePrev` ✗（`semantic.mjs` 里 **0 次**出现） | ✗ / ✗ | — | **两个都是死字段，一项没变。** `chain_belt_uids` 在 `src/` 里非测试引用只有 `structural.mjs`（写入）与 `constants.mjs:569`（一句注释），**0 个渲染器读它**；`tickSincePrev` 由 `loop.mjs:969` 传进 `semanticDiagnoses`，但 `semantic.mjs` 全文 **0 处**读它（唯一消费者 `WORLD_FROZEN` 已在 `6e98253` 删除）。 |

---

## 2. 逐条详查

### 2.1 dca5ae0 —— 真送达（三个提交里唯一一个）

**数据在 diag 里吗**：在。用真实快照
`research/ai-plan/runs/r-20261124092748-a764/obs-last.json` 现跑 `diagnose()`
（不是只跑 `semanticDiagnoses`，走完整的跨层 RANK + `PER_CODE:3 / TOTAL:8` 合并），
`MACHINE_STARVED` 是输出里的**第 1 条**，`slot: {"role":"lower"}`：

```json
{
 "code": "MACHINE_STARVED", "layer": "L4", "severity": "blocker",
 "subject": { "handle": "C4", "type": "stacker", "uid": 14684 },
 "slot": { "role": "lower" },
 "observed": "1 台机器缺进料：stacker#14684(1/2，缺 lower槽)",
 "evidence": { "starved": [{ "missing_cells": [[-2,6]], "missing": [{ "role": "lower" }] }] },
 "hint": "**1 台机器只吃到一半的料…**—— 缺的是 `lower` 槽（不是别的槽）。把这一路接上：`connect` 到它的 `lower` 口；…"
}
```

**在渲染后的 prompt 里吗**：在。重建的 user 段（13951 字符，与真机 `prompt_chars` 差 0.03%~1.24%），
`## DIAGNOSIS` 段（user 偏移 10979）的第 2 行就是它，整行 437 字符，**user 偏移 11209**：

```
MACHINE_STARVED [L4/blocker]: C4 (stacker) @lower; expected 每台多输入机器（stacker/painter/painterDouble）的每个输入槽都有货; observed 1 台机器缺进料：stacker#14684(1/2，缺 lower槽); nearest sources with a free output: C8(mixer, 7格, 造缺失色), C2(cutter, 6格), M4(miner, 8格); handles C4; hint: **1 台机器只吃到一半的料，永远不会产出**，整条链会一起冻死。**从 stacker#14684（句柄 C4）开始**—— 缺的是 `lower` 槽（不是别的槽）。把这一路接上：`connect` 到它的 `lower` 口；源头不存在就 `insert_machine`。; candidates connect,insert_machine
```

**任务书点名要查的那件事**：`prompt.mjs:2825-2827` 的 `@${d.slot.role}` 渲染位，
**在此之前是真的死代码**。我把全仓 3861 个 diagnose 快照 / **24395 条诊断**扫了一遍：

```
diagnose snapshots 3861   entries 24395   with .slot 0
```

dca5ae0 之后它才第一次有值。**渲染成什么样**：` @lower`（`prompt.mjs:2826` 的
`` ` @${d.slot.role || "slot"}${d.slot.index !== undefined ? "[" + d.slot.index + "]" : ""}` ``），
因为 `slot.index` 没填，所以没有 `[N]` 后缀。+6 字符，与提交信息里说的 +6 逐字符对得上。

**三处修复分别的落点**（都用同一份重建文本量的）：

| 修复 | 渲染位置 | 偏移 | 状态 |
|---|---|---|---|
| `slot: {role:"lower"}` → 标题行 | `… C4 (stacker) @lower;` | user 11252 | 送达 |
| observed 写角色名 | `observed … 缺 lower槽` | user 11354 | 送达（不再是 `缺 [<coord>]`） |
| hint 删「上游」+ 点名 lower | `… 缺的是 \`lower\` 槽 …` | user ~11390 | 送达，**hint 140 字符 < 180，不被截断** |

上一轮担心的是 hint 会被 180 字符截掉「lower」：**不成立**。hint 全长 140 字符，
`lower` 第一次出现在第 69 字符，`缺的是` 在第 64 字符 —— 都在 180 之内，一次都没被切。

**一个必须说的边界**：这个渲染结论是我**重建**出来的，不是从一个 `mode:"live"` 的新 run 里读出来的。
三个提交之后**没有任何新的 live run**（最新的 live transcript 停在 2026-11-24 17:31，
三个提交在 18:13 / 19:11 / 20:12；之后只有 `mode:"mock"` 的 `.tmpverify/` 与 `.tmp-redteam/` 共 34 个）。
所以「会渲染成什么样」是从真实世界快照 + 当前 HEAD 代码推出来的，不是从「模型真的收到了」读出来的。
重建的可信度见 §4。

### 2.2 3bfe6b4 —— 修活了，但只覆盖一半

**死代码确实复活了。** 用 `.findings/data-EXISTENCE-WORLD-FROZEN/pinned-380.json` 的 380 个
零产出快照，把同一份输入分别喂给**旧树**（`git archive dca5ae0`）和 **HEAD**，
逐 run 对比 CAPACITY 的形态：

| 形态 | 旧树（dca5ae0） | HEAD |
|---|---|---|
| `full`（224 字符） | 336 | 169 |
| `short`（115 / 104 字符） | **0** | **167** |
| `none`（整段缺失） | 44 | 44 |

`full → short` 逐 run 翻转 **167** 个，没有任何一条反向。**提交信息说的「短版永远不出现」被证伪了 —— 现在出现了。**

**但有三个必须记下来的缺口：**

**① 仍有 44/380 整段缺失，而且降门槛也救不了。** 我在一份 HEAD 副本里给 `room` 打了日志：

```
none room min/median/max: 2 / 22 / 65
buckets:  room<100: 48 快照 (cap 0 / none 48)
          100-119: 0 快照
          120-199: 101 快照 (cap 101 / none 0)
          >=200:   231 快照 (cap 231 / none 0)
```

`room` 的分布是**双峰**的，100–119 这个带里**一个快照都没有**。所以 7978c23 说的
「把门槛从 120 降到 100 就能兜住那 93 个」**在物理上不成立** —— 那 44 个快照的 room 是 2~65，
降到 100 一个也救不到。我把门槛真的改成 100 重跑了一遍 380：**332 cap / 48 none，一个都没变**
（这就是为什么它「已回退」—— 但它回退的理由写错了，写成「会挤掉带子」，真实理由是「根本够不到」）。

**② 167 条短版里，67 条不是「零产出」触发的。** `renderCapacity` 的零产出分支是在
`if (produced === 0 && delivered === 0)` 里、并且**不看 `form`** 直接 `return` 的。
也就是说：只要这一轮零产出且 room<200，**无论外层传 full 还是 short，返回的都是短版**。
这本身没错，但它造成两个后果：

- 对**本来就会用 short 形态**的那批快照（room 120–199 且原本 full 塞得下的），短版现在**提前**出现了 ——
  它抢在 `full` 分支之前返回，于是「full 里有、short 里没有」的那几行（瓶颈、两条路）永远看不到了。
  这是提交信息没提到的**副作用**：不是「多了个保底」，是「零产出时把 full 降级成 short」。
- `blocks.capacity_downgraded` **恒为 `false`**（`prompt.mjs:4326` 的赋值只在
  `for (const form of [...])` 循环里发生，而零产出分支在循环第一次迭代就 `return` 了字符串、
  走不到 `capacityDowngraded = form === "short"`）。实测 380 快照里 167 条短版**没有一条**
  把 `downgraded` 置 true。**送达账本会把它显示成 "full"** —— 工具没说谎，是代码没标记。

**③ 零产出这句话现在有 3 种长度，靠 `room` 隐式选择，没有任何一个地方记录「选了哪种」。** 115（flowing short）
/ 104（empty short）/ 224（full）三档，判定逻辑分散在 `renderCapacity` 内部与调用点的
`if (room >= 120)` 两处，两处的门槛值还不一样（内部 `< 200`，外部 `>= 120`）。这个不一致本身是个雷。

### 2.3 7978c23 —— 文档对，代码是假修复

提交信息里第二处「真错」写的是：

> 3bfe6b4 改了 renderCapacity 内部（让它按 room 降级），但调用点的 `if (room >= 120)` 没动 …
> 100 是短版（115 字符）能放下的下限，留 15 字符余量给分隔符。

**注释进了 `prompt.mjs:4306-4319`（10 行），代码 `prompt.mjs:4320` 一字未改：**

```js
            if (room >= 120) {
```

`git log -L 4320,4321:src/agent/loop/prompt.mjs` 显示这一行自 `957d7e7` 起就没动过。
提交信息里说「我试过把门槛降到 100，prompt_belt_visibility 的 4 条立刻红…已回退」——
**代码里根本没有这次改动留下的任何痕迹**（连注释都说「降到 100」，与代码相反）。
这不是「修了一半」，是**注释与代码方向相反**，而这正是本项目 `CLAUDE.md` 反复强调要避免的那类缺陷
（「注释即文档，文档骗人」）。下一个读到 4306 行注释的人会以为门槛已经是 100。

**第一处（`34/380` 符号反了）是对的** —— 我复核了 `.findings/CROSS-CHECK-2026-11-25.md` 的算术：
保留 WF 时 CAPACITY 260/380、删掉 WF 时 282/380，差额 22 是**收益**，不是损失。
`CHANGELOG.md` 与 `prompt.mjs:2572` 的注释现在都写对了。这一处提交是真修复。

### 2.4 上一轮「没送达」的，现在还是没送达吗

| 字段 | 上一轮判 | 这一轮实测 | 结论 |
|---|---|---|---|
| `reorientedBelts` | 从未触发（count 恒 0） | 全仓 **2130 条 verify，55 条有 `belt_reorient`，count>0 = 0** | **仍死**。数据源没修，渲染再对也没用 |
| `health` 的 `net_effect` | 部分送达（判词进，delta 不进） | 3 个真实 run 里：round 3 有 `## LAST STEP @17180`（`inert — WASTE`），round 1/2 无（首轮本来就没有） | **不变**：只有 `kind + why` 进 prompt，`delta` 原始行永不进。这是设计如此，不是缺陷 |
| `chain_belt_uids` | 纯噪音字段，0 消费者 | `src/` 非测试引用：`structural.mjs:1064`（写）+ `constants.mjs:569`（注释）。**0 个渲染器读** | **仍死** |
| `tickSincePrev` | 死机制（`WORLD_FROZEN` 唯一消费者，已删） | `semantic.mjs` 全文 **0 处**出现；`loop.mjs:969` 传了，没人接 | **仍死** |

---

## 3. 我实际跑了什么（可复现）

**工具**：`tools/delivery-ledger.mjs`，**未修改**。跑了 3 个 run（任务书要求的下限）：

| run | mode | 重建 / 真机 | 偏差 | 结论 |
|---|---|---|---|---|
| `r-20261124092748-a764` | live | R1 18776/18771 · R2 18765/18536 · R3 18652/18723 | +0.03% / +1.24% / −0.38% | 对齐 |
| `r-20261124090316-0c8d` | live | R1 …/… · R2 18780/18808 · R3 18681/18723 | −0.15% / −0.22% | 对齐 |
| `r-20261124120947-65c2` | mock | 11096/11087 | +0.08% | 对齐（但这 run CAPACITY 是 `confidence=low`，不适用） |

**账本表（`r-20261124092748-a764` round 1，原样贴）**：

```
1. reorientedBelts / LAST ROUND 'reoriented belts:'    —         ✗          —       verify 记录里有 belt_reorient：0 条，其中 count>0：0  ← 未送达
2. slotRoleAt -> {role,index} literal                  —         ✓          14146   "…下游=H1.{role:"primary", index:1}…"
3. health after-only (net_effect 判词)                 —         ✗          —       …  ← 未送达
5. obsTickLastSeen / tickSincePrev                     —         ✗          —       …  ← 未送达
7a. CHAIN_UNFED chain_belt_uids                        —         ✗          —       …  ← 未送达
8. ## CAPACITY zero-production short fallback          ✓ @46     ✗          —       …
```

**注意表里第 8 行在 round 1 显示 ✗，但那不是「没送达」** —— 它是**旧 run 的 fast-forward 形态**：
`r-…a764` 的 round 1 用的是 `obs-last.json`（run 末快照）近似，且该轮 room 落在 full 档。
真正的「零产出短版」覆盖度只能用 380 快照实验量（§2.2），不能用单 run 的账本读。

**额外实验程序**（全部在 `.tmp-audit-r2/`，已删）：

1. 真实快照上跑完整 `diagnose()` → 验证 `slot` 存活到合并后（§2.1）。
2. `git archive dca5ae0` 与 `git archive HEAD` 各建一棵树（`research/ai-plan/runs/` 用 junction
   软链过去 —— 上一轮踩过的坑，这回没踩），同一份 380 输入各跑一遍 `buildPrompt`，
   逐 run 比 `CAPACITY` 形态（§2.2）。
3. 在 HEAD 副本里给 `room` 打日志，量 380 快照的 room 分布（§2.2 ①）。
4. 把副本的门槛真改成 100 重跑 380，验证「降门槛救不了」。
5. 全仓 3861 个 transcript 扫 `.slot` / `belt_reorient` / `chain_belt_uids` / `tickSincePrev`（§2.4）。

---

## 4. counterEvidence —— 重建误差能不能解释掉「没找到」？

**能解释「没找到」的一部分，但不能解释本节所有「没找到」。逐条自查：**

**① 重建误差的量级：0.01%~1.24%（单 run 账本），16.0%~25.4%（380 快照批量重建）。**
后者大得多，原因是 380 那批我用的是**run 末快照 + 合成的 recipe tag**，而真机的 `prompt_chars`
是那一轮的真实值 —— 中间世界已经变过。**所以 380 那批的「字符数」不可信，我只用它比「形态（full/short/none）」，
形态是**同一份输入下两种代码**的对比（旧树 vs HEAD 喂同样数据），对照实验里误差会互相抵消。
单 run 账本那 3 个 run 的 0.01%~1.24% 才是「重建 ≈ 真机」的证据。**

**② 「没找到」里最硬的一条不依赖 prompt 重建，所以误差解释不了它：**
`reorientedBelts` 的 `count>0 = 0` 是直接从 **transcript 的 verify 记录**里数的（2130 条），
不经过 `buildPrompt`。`tickSincePrev` 在 `semantic.mjs` 里 0 处出现，是 **grep 源码**得出的，
也不经过重建。这两条的「没送达」与重建误差**完全无关**。

**③ `chain_belt_uids` 的「没送达」也是 grep 源码得出的**：`src/` 里没有渲染器读它。
但要注意：它**在 transcript 里有 0 条**（全仓 `evidence.chain_belt_uids` = 0），
而上一轮说「真实世界 25/401 有」。这两个数字对不上 —— 我的扫描只扫了
`diagnose` 记录里的 `evidence`，上一轮可能扫的是别的载体（如 `structural.mjs` 的直接输出）。
**这条我给不出定论，只能说「HEAD 上它仍然是死字段」，与上一轮一致。**

**④ 最应该被质疑的一条：dca5ae0 的「送达」是从重建 prompt 读的，不是从新 live run 读的。**
三个提交之后**没有任何 live run**。所以「模型真的收到了 `@lower`」这一步**没有直接证据**，
只有「真实世界快照 + HEAD 代码渲染出来是这样」的间接证据。我要诚实标出这一条。

**反向证据（支持「送达」的）**：`slot.role` 的渲染位是 `prompt.mjs:2826`，而
`renderDiagnoses` 的 `lines.push(sanitize(line).text)` 是**无截断**的（`prompt.mjs:3042`），
整行 437 字符完整进了 user 段。`## DIAGNOSIS` 段本身在不可截断清单里（`s4` 不进 `composeWith` 的
可裁项 —— 只有 `s3Belts` 会被砍）。所以「这一行会不会被裁掉」的答案是**不会**，
这一点有代码结构保证，不依赖重建。

**⑤ 另一个反向可能：`PER_CODE:3 / TOTAL:8` 会不会把 `MACHINE_STARVED` 挤掉？**
实测不会 —— 它排在 `RANK = 3`，`diagnose()` 输出里是**第 1 条**（8 条诊断），
离被挤掉很远。但如果换一个世界（比如 `HUB_FED_BY_COLOR` + `MIXER_UNFED` + `PROCESSOR_REQUIRED`
同时出现），它有可能被挤到第 8 位之后。**这条我没有在所有 380 快照上验证过**，
只验证了 `r-…a764` 这一个世界。这是本报告一个未覆盖的边界。

---

## 5. 结论

**现在有 1 个修复真的到了模型眼前（dca5ae0），第 2 个（3bfe6b4）到了一半，第 3 个（7978c23）的代码部分是假的。**

按「送达」的定义（信息真的进了渲染后的 prompt，且模型能看到），三个提交的记账是：

| 提交 | 送达状态 | 一句话 |
|---|---|---|
| `dca5ae0` | **完整送达** | `slot.role` 第一次真的渲染（历史上 24395 条诊断 `.slot` = 0），三处修复全部活着，hint 不被截断 |
| `3bfe6b4` | **送达，半覆盖** | 短版 0 → 167/380；仍有 44 个整段缺失（room 2~65，降门槛救不了）；`capacity_downgraded` 恒 false，账本会显示成 "full" |
| `7978c23` | **文档对、代码错** | `CHANGELOG` 的 `34/380` 纠正是真的；但「门槛 120→100」的注释进了代码、`if (room >= 120)` 一字未改 |

**三个提交之后仍未送达的（与上一轮相同）：** `reorientedBelts`（数据源 count 恒 0）、
`chain_belt_uids`（0 个渲染器）、`tickSincePrev`（`semantic.mjs` 0 处读）、
`net_effect.delta`（设计如此，只有 kind+why 进）。

**给下一轮的最小建议（按性价比排序）：**

1. **把 7978c23 的注释与代码对齐**（要么真改门槛 —— 但 380 实测证明它救不了那 44 个；
   要么把注释改成「保持 120，因为 room<100 的快照降到 100 也够不到」）。现在这样是最坏的一种：
   下一个人会照着注释以为它是 100。
2. **`capacity_downgraded` 在零产出分支里置位**，否则送达账本永远显示 "full"，工具说谎。
3. **要真正兜住那 44 个 room<100 的快照，只能改预算优先级**（把 CAPACITY 零产出句放进不可截断清单，
   或让它在 `compose` 里排在带子之前）。降门槛是无效动作，已被实测证伪。
4. **`reorientedBelts` 不要再看渲染了** —— 渲染是对的，**数据源**要修（`verify.mjs:136` 的判据
   「两份 obs 都在的带子 `(r,rv)` 变了」在真机上从未成立）。这是唯一一项三个提交都没碰、也不该靠 prompt 修的。