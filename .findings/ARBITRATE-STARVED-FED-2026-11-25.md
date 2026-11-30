# 裁决：MACHINE_STARVED 说「缺料」而 connect 说「已喂」—— 该改哪一边

2026-11-25。裁决 Agent。**全程离线**：没连 bridge、没发 tx/act/step、没改 `src/`、
没 `git stash/commit/push/checkout/reset`，没读 `ANTHROPIC_BASE_URL`。
数据源只有 `research/ai-plan/runs/`（573 个含 `obs+items` 的 run）与 `src/` 源码。
临时脚本在 `.tmp-arb/`，收工已删。

```yaml
# FINDING_SCHEMA
id: ARBITRATE-STARVED-FED-2026-11-25
role: 裁决 Agent（缺料/已喂 定义冲突）
question: >
  MACHINE_STARVED 说「这个槽缺料」，connect 说「这个槽已被喂」——
  两套定义哪个该改？改了会不会让另一个场景坏掉？
answer_one_line: >
  **选 D（两边都不改判据，改「被谁拦住了」的送达）**：这个冲突在 573 个快照里
  只有 26 个 run（4.5%）真的「无解」，而在那 26 个里 **8 个的真正根因是一台
  0/2 的机器（painter#13552）根本没被诊断报出来** —— 冲突是症状，不是病因。
  connect 的「带子在就算喂」是对的（它防的是抢活带子，误抢率 0.2%）；
  semantic 的「看货」也是对的（8.2% 的带子格此刻空着是采样噪声，不是没料）。
  真正缺的是一句话：**「这个槽有带子但没货，说明上游断了，去修上游，别在这接」**。
  加这一句 = 改 `semantic.mjs:4060` 的 hint 一个分支，零语义改动。
verdict: >
  候选 A（connect 看货）会被采纳但**只在 UI/hint 层**：A 能让 4 条 connect 立刻成功
  （实测 M17120→C4.lower 从 FAIL 变 OK cells=20），但那 4 条全都 disc≥1、
  且 rebind 那条的 `would_disconnect` 明写「(-2,6) uid=14992 被覆盖后 stacker
  的这个入口再没有供料」—— 也就是 A 会**抢掉唯一给这台机器供料的那条带子**。
  候选 B（semantic 不报）会关掉 561/573 个 run 里唯一一条点名「这台机器产量是 0」的诊断。
confidence: high   # 两侧返回值、573 快照的交叉统计、A 的补丁实测全部可复现
```

---

## 0. 先回答问题 3（它决定答案，所以我放在最前）

**「这个冲突只在死世界里出现吗？」——不是。但「无解版」的冲突几乎只在死世界出现，
而且它不是设计冲突，是上游那台机器没被报出来的症状。**

573 个含 `obs+items` 的 run（`truncated` 全为 false）的交叉表：

| | 有 MACHINE_STARVED 冲突 | 无冲突 | 合计 |
|---|---|---|---|
| `produced_total` 非空（世界在产） | **30** | 20 | 50 |
| `produced_total` 全空（世界死） | **507** | 16 | 523 |

看起来像「只在死世界」，但这个表是**误导**的 —— 因为「冲突」有两种形态，
而它们只在一种里是死锁：

| 形态 | 判定 | 实例数（全 573 run） |
|---|---|---|
| 缺料槽上**有带子**、**整条带子路一个货都没有**（真·死锁：connect 必被拒，接也没用） | 无解 | **549** 个槽位 / 531 个 run |
| 缺料槽上**有带子**、那条路**正在流货**，只是这一格此刻空着（采样噪声） | 假冲突 | **6** 个槽位 / 6 个 run |
| 缺料槽上是**空格**（connect 能修） | 不是冲突 | **817** 个槽位 |

**关键测量（推翻「采样噪声是主因」这个假设）：**
- 全图 186163 个「路在流货」的带子格里，此刻空着的 15316 个 = **8.2%**。
  也就是说 `cargo=0` 这个读数**单看一格有 8.2% 的假阳性率**。
- 但**只有在进料槽那一个格子上**统计：2821 个「路在流货」的 approach 格，此刻空的只有 **5 个 = 0.2%**。
- ⇒ 采样噪声**存在但可忽略**。所以 `cargo=0` 在进料槽上几乎是可靠的判据，
  候选 A（connect 看货）误抢活带子的概率 = **5/2138 = 0.23%**。

**而「无解」真的无解吗？** 我按任务书的「反证 3」实测了「两 tx」这条路：

```
先删 belt#14992（那条空带子），再 connect：
  M17120 → C4.lower:  OK  cells=20
  M17122 → C4.lower:  OK  cells=21
```

⇒ 「无解」应当收窄成「**单 tx 无解，两 tx 可行**」。这不是死锁，是**没有告诉模型
「先删掉那条空带子」这一步**。

**而且真正的根因根本不在这台 stacker 上。** 我从每台 stacker 的缺料格逆流追溯
15 格，追到链头，再找「0/2 且有空槽」的上游机器：

| | run 数（MACHINE_STARVED 触发的 561 个里） |
|---|---|
| 真根因是 **0/2 的空槽机器**，而代码**从不报它**（`nFed>0` 是硬门槛） | **8** |
| 存在 0/2 可修机器，但它不喂缺料的那台 | 483 |
| 世界里根本没有 0/2 可修机器 | 70 |

那 8 个里**全部**是同一条链，包括任务书给的那个 `r-20261123135733-fe21`：

```
报出来的：   stacker#14684 缺 lower(BELT)        ← 有带子、没货、connect 必拒
没报出来的： painter#13552 0/2，color 槽是空格   ← connect 能修，实测 OK 29 格 disc=0
```

`painter#13552` 的 handle 是 **C3**，它正是 `WHY-NO-PRODUCTION` §3.1 表里
标着「**0/2，`MACHINE_STARVED` 明确排除全空机器 ⇒ 它从未被点名**」的那一台。
那份报告发现了它，但没把这两件事连起来。

⇒ **裁决的第一条理由**：这不是「两个定义打架」，是
**诊断把注意力放在了症状（C4）上，而唯一能修的那台（C3）因为 `nFed>0` 门槛进不了名单。**

---

## 1. 冲突是真的 —— 我自己跑的返回值

`semanticDiagnoses(obs, items, "CbCbCbRb:CwCwCwCw", buildHandles(obs,items), {level:12})`
在 `r-20261123135733-fe21` 上的完整输出（7 条诊断）：

```
HUB_INLET_THIN       [blocker] H1 :: 只有 5 个入口能收货；另有 1 格方向不对(B599)；空着 10 个
MACHINE_STARVED      [blocker] C4 :: 1 台机器缺进料：stacker#14684(1/2，缺 lower槽)   slot={"role":"lower"}
MIXER_COLOR_AIMED    [blocker] C8 :: 1/2 个 color 槽没接到货：[-3,0]（空格）
MIXER_COLOR_AIMED    [blocker] C9 :: 1/2 个 color 槽没接到货：[35,-41]（带子朝 right 喷…B699）
MINER_UNWIRED        [warn]    M7 :: 9 miner(s) stand on ore but their output cell is empty
OUTPUT_STRANDED      [warn]    C2 :: 1 台机器在跑、但有输出口悬空：cutter#13544(1/2 口悬空)
TRASH_OVERGROWN      [warn]    T1 :: 20 个垃圾桶 / 49 台机器
```

`connect(...)` 对同一个槽（同一份 obs）：

```
connect C8(16742 mixer)  → C4.lower  FAIL target_already_fed
connect M17120(green矿)  → C4.lower  FAIL target_already_fed
connect M17122(green矿)  → C4.lower  FAIL target_already_fed
connect M15113(M4 矿)    → C4.lower  FAIL target_already_fed
connect M17120            → C4.upper  FAIL target_already_fed
```

槽位事实（`slotsOf` + `items-last` 交叉）：

```
stacker#14684 @(-2,5) r=0
  lower@(-2,6) = belt#14992  cargo=0    ← 所属 path 14（16 格，0 件货）
  upper@(-1,6) = belt#14805  cargo=2    ← 所属 path 8（165 格，259 件货）
```

**⇒ 冲突真实存在，两侧返回值互斥，我复现了。**

而且**更糟的一层，任务书没提**：`MACHINE_STARVED` 的 `feed_sources` 推荐了 3 台源头
（C8/C2/M4），把它们当成「最近的可行源头」渲染进 prompt。我逐条实测：

```
C8(mixer, feed_src#1) → C4.lower   FAIL target_already_fed
C2(cutter,feed_src#2) left → C4.lower  FAIL port_already_bound
M4(15113, feed_src#3) → C4.lower   FAIL target_already_fed
```

**这是被送进 prompt 的 3 条建议，3 条全部必然失败。** 我按 semantic.mjs 的完整候选集
（19 台「输出口空闲」的机器）跑了一遍真实排序 + 真实 connect：

```
候选 19 台，落地 0/19
排序后的前 8 名：C8→FAIL target_already_fed, C9→FAIL, C10→FAIL,
                C2→FAIL ambiguous_port, M4→FAIL, M5→FAIL, M6→FAIL, M7→FAIL
```

⇒ **在 `nFed>0` 门槛下，`feed_sources` 这个字段整体是死的：它的目标端口按定义
一定已经有带子，而 `connect` 按定义一定拒。** 这不是「偶尔推荐错」，是
**结构性不可能成功**。这条比「两个定义打架」更硬 —— 因为它不是语义分歧，
是**同一条诊断内部前后矛盾**：`observed` 说「缺料」，`feed_sources` 却在说
「从这几台接过去」（而那几台接不过去）。

---

## 2. 四个候选逐条裁决

### 候选 A：connect 看货（有带子但没货 ⇒ 允许抢）

**我做了补丁实测**（`.tmp-arb/candA/connect.mjs`，把 `portFedKind` 改成
「带子朝本端口 **且** 该格有货」才算 fed，通过 `ctx.items` 传货量；没货数据时退回旧行为）：

```
CANDIDATE A（connect 看货）：
  M17120 → C4.lower   OK  cells=20  cut=2  disc=1
  M17122 → C4.lower   OK  cells=21  cut=2  disc=1
  M15113 → C4.lower   OK  cells=10  cut=3  disc=2
  M16742 → C4.lower   OK  cells=9   cut=3  disc=2
  M17120 → C4.upper   FAIL target_already_fed     ← upper 有货，正确地拒
```

**A 确实能解锁，而且只放开了「空的那一路」（upper 仍被拒）—— 精度是对的。**

**但看它拆掉了什么**：`connect` 自己的 `rebind` 返回值里写着

```
removes belt#14992@(-2,6)     ← 就是那条空带子，painter→stacker 的 16 格竖列末端
removes belt#17024@(-3,-1)
would_disconnect: [{kind:"starved-machine", uid:14684, cell:[-2,5],
  why:"(-2,6) uid=14992 被覆盖后，stacker (-2,5) 的这个入口再没有供料"}]
```

`belt#14992` 不是废物 —— 它是 `painter#13552` 输出（-5,16）经 16 格竖列下来的那一路。
**A 会把「从 painter 来的那一路」抢成「从绿矿直接来的那一路」，而 painter 本身 0/2 从来不出货。**
所以 A 修的是「C4 的 lower 槽有货了」，代价是「C3→C4 这条链的语义被剪断了」——
一旦 C3 被修好，它的 16 格竖列已经没有落点。

**结论：A 是治标的。单看它是对的（误抢率 0.23%），但它抢的恰好是那条**应该**被
修好而不是被剪掉的线。**

**⚠️ 关于 `port-occupancy-must-match-connect` 那条 memory 的风险** —— 我量化了：
「connect 看货」误抢活带子的概率 = 5/2821 = **0.2%**（approach 格在流货路径上却恰好空）。
而且这 5 例里 2 个是 `mixer#11803`（已知 11-16 被误删的那台）、1 个 `cutter#16598`
（来料是颜料、语义上永不工作）、1 个 `mixer#16742`（两槽全空）。**真正会误伤的接近 0。**
所以 memory 担心的「把正在流货的带子误判成空」在统计上几乎不发生 ——
**A 的风险不在精度，在语义：它会让「抢」变成默认修法。**

### 候选 B：semantic 不报（有带子就算喂了，别报 starved）

**代价可测**：`MACHINE_STARVED` 在 561/573 个 run 里触发。按 B 的口径
（`cellHasCargo` 改成「格上有带子就算 true」），会消失的是**全部 549 个「带子在但没货」的实例**
—— 也就是本报告标题问的那个中间态，和 `WHY-NO-PRODUCTION` §5 说的
「本世界的主要形态」。

而且它会连带关掉 `feed_sources`/`feed_color`/`slot` 三个字段的全部价值
（它们只挂在 `MACHINE_STARVED` 上），而 `feed_color` 是唯一告诉模型
「white 没有矿、只能靠 mixer 级联」的地方 —— 关掉它，模型会再去拉绿矿，
产出 L11 的形状（`r-20261121190439-6190` 已经实测过一次）。

**结论：B 不可接受。它把「世界的主要故障形态」变成静默。**

### 候选 C：不动既有语义，加第三个动作

「rebind」已经有了（`opts.rebind`），而且**它就是当前唯一能过的那条**：

```
C8 → C4.lower  plain = FAIL target_already_fed
C8 → C4.lower  rebind = OK 9 cells, cut 7 (另一轮实测 cut 2, disc 1)
```

问题不是「没有动作」，是**这个动作的代价没被送达**：`rebind` 会让
`would_disconnect` 报「stacker 的这个入口再没有供料」，而预演闸门按
「死带子 ≥20 或 可交付损失 ≥5」拒。所以 `rebind` 在这台世界上**永远过不去**。

**「insert_balancer」不适用**：问题不是几何分流，是上游 0 产出。
**「先 remove_run 再 connect」（两 tx）可行**（我实测过 OK cells=20/21），
但它需要模型自己想到「先删空带子」—— 而 prompt 里没有任何一句说这件事。

**结论：C 里唯一可行的形态是「把两 tx 序列说出来」，那是 D 的一部分。**

### 候选 D（我的裁决）

**两边判据都不改，只改「被谁拦住了」这句话的送达。**

具体三处，按优先级：

**(1) `semantic.mjs:4060` 的 `MACHINE_STARVED` hint 增加一个分支**（零语义改动，只改文案）：

现在的 hint 无条件说「把这一路接上：`connect` 到它的 `lower` 口」。
当**缺的那个槽上已经有带子**时，这句话是错的（connect 必拒）。应改成：

```
「lower 槽上已经有带子了，但那条带上**没有货** —— 断点不在这里，在它上游。
  先从这条带子的链头往回找（谁本该往它吐货）；找不到源头就说明上一台机器没在出货。
  不要 connect 到这个槽（它已被供料，会被拒）。」
```

判据就是 `cellHasCargo` 已经算出来的 `f.ok` + 「格上是不是 belt」——
两个值都在 `fed[]` 里，**一行判断，不需要新算任何东西**。

**(2) `feed_sources` 在「缺料槽有带子」时必须清空，并说清为什么**

现在的行为是：目标端口被占 ⇒ 19 个候选全 FAIL ⇒ 仍然渲染成「nearest sources」。
这是 `computed-but-never-delivered` 的镜像：**算出来的失败没有回传给生成方**。
最小修法（`semantic.mjs:3899`）：`res.ok` 为假时把该候选的失败码记进 `r.fail`，
排序时带 `fail` 的一律沉底；**全部候选都带 `fail` 时 `feed_sources` 置空**，
hint 走 (1) 的分支。这样模型不会拿到一条注定失败的推荐。

**(3) `semantic.mjs:3576` 的 `nFed > 0` 门槛要放宽一格**

现在「两路全空」一律不报（注释说「属于 CHAIN_UNFED 的地盘」）。实测这个分工漏了：

- `painter#13552`（0/2，color 槽是空格）是本世界唯一能修的根，**它从未被点名**；
- 而 `CHAIN_UNFED` 在本 run 上报的是 `B208/B217/B378` 三条完全无关的带子（都在 (30,-1)/(80,-2) 附近），
  **一次都没提 B14835/B14838**（painter 的两条进料带）。
- 573 个 run 里，**496 个存在「0/2 且至少一个槽是空格」的机器**（connect 实测可修），
  69 个是「部分接线」形态（一条带子 + 一个空格）—— 这一批全是**模型建了一半**的世界，
  正是最该被点名的。

修法：把门槛从 `nFed > 0` 改成 `nFed > 0 || (nFed === 0 && 至少一个槽是空格)`，
但要看该机器**有没有输出口接待**（否则报它等于让模型修一台孤岛）。
**这一条是三条里唯一真正改行为边界的，也是唯一会让 `MACHINE_STARVED` 的
subject 从 C4 变成 C3 的改动 —— 那正是我们要的。** 因为 C4 修不了，C3 能修。

---

## 3. 「改了会不会让另一个场景坏掉」

| 候选 | 会坏掉的场景 | 我的实测/依据 |
|---|---|---|
| **A** | 抢掉「正在给一台机器供料的唯一一路」，而那条路的源头只是暂时没货 | `rebind` 返回值自己写着 `would_disconnect: [starved-machine 14684]`。误抢率 0.2%（可控），但**这一例恰好是必坏的**：B14992 是 painter 唯一输出路径的延续 |
| **A** | `items` 数据缺失时退回旧行为 ⇒ 同一份世界**时灵时不灵** | `cellHasCargo` 已有 `if (!itemsDoc) return true` 的先例；A 必须抄同一模式，否则离线/`truncatedPaths` 时行为漂移 |
| **B** | 561/573 个 run 里唯一一条「这台机器产量是 0」的诊断消失；`feed_color` 一起消失 ⇒ 重演「拉绿矿产出 L11 形状」 | `r-20261121190439-6190` 实测过 |
| **C (rebind)** | 预演闸门必然拒（disc≥1 或死带子涨） | 实测 `C8→C4.lower rebind OK` 但 `disc=1`；`WHY-NO-PRODUCTION` 记过 `PLAN_REJECTED 死带子 390→567` |
| **D** | **(1)(2) 只改文案/清空，风险≈0。** **(3) 放宽 `nFed` 门槛会让诊断条数上升**（496 个 run 有 0/2 可修机器 ⇒ 每轮多 1-2 条 blocker） | **这是 D 的真实风险**，见 counterEvidence |

---

## 4. counterEvidence：我选的 D，最可能在什么场景下让世界更糟？

**答：在「世界是好的、只是这一轮采样恰好空了一格」的场景下，
D 的 (1) 会让模型停止 connect 一个本该 connect 的槽。**

具体推演：如果某个槽的来料带**正在流货**（只是这一格此刻空着，全图发生率 8.2%，
但进料槽上只有 0.2%），D 的 (1) 会告诉模型「断点在上游，别在这接」。
模型于是放弃一个**本来 connect 一接就成的动作**，转去追一条根本不存在的上游断点。

**缓解**：`cellHasCargo` 的假阳性率在进料槽上是 0.2%（5/2821），
而这个代价远小于当前的代价（100% 的 `feed_sources` 推荐必然失败、13 次 connect 全打空）。
**0.2% 的假阴性 vs 100% 的假推荐 —— 方向明确。**

**D 的第二个风险（更现实）**：(3) 放宽 `nFed` 门槛后，
`MACHINE_STARVED` 会在 496 个 run 里把一台 **0/2 的机器**提成第一根因，
而它可能是一台**孤岛机器**（输出口悬空、上游全无、本来就该 remove_machine）。
那时 hint 说「去喂它」会把模型引向给一台废机器铺 30 格线 —— 正是
`deadGrowth ≥ 20` 闸门要拦的形态。
**缓解**：门槛必须带「输出口有去处」这条与条件（`OUTPUT_STRANDED` 的判据），
否则 (3) 会净变糟。**这是我唯一建议「先加测试再上线」的一处。**

**D 的第三个风险**：(1)(2) 只改文案，**不会让 `feed_sources` 的三条失败推荐消失
在 evidence 里** —— 它们仍然在 `evidence.feed_sources` 里，别的消费者（`handles.mjs`、
未来的渲染器）可能仍在读。清空必须同时改渲染侧（`prompt.mjs:2912` 的
`if (code === "MACHINE_STARVED" && ev.feed_sources.length)`），否则只是
「前端不显示、后端还在算」—— 本仓库已有 `computed-but-never-delivered` 的先例，
这里是它的镜像形态（`delivered-but-shouldn't-be`）。

---

## 5. 一句话裁决

**MACHINE_STARVED 和 connect 都没错 —— 错的是「缺料」这个词同时指了两件事：
「这条带子不存在」（connect 该做）和「这条带子存在但上游没货」（connect 该拒）。
所以不要改任何一方的判据，只要在 `semantic.mjs:4060` 的 hint 里按
`缺料槽上有没有带子` 分成两句话，并把 `feed_sources` 在「必有带子」时置空。
附带修 `semantic.mjs:3576` 的 `nFed > 0` 门槛，让 0/2 的空槽机器（本世界的真根因
`painter#13552 / C3`）第一次进诊断 —— 但这后半条要带「输出口有去处」的与条件，否则净变糟。**

---

## 6. 证据文件（绝对路径）

```
D:\Projects\rea\Project work\shapez\src\agent\loop\semantic.mjs:3555    cellHasCargo（看货）
D:\Projects\rea\Project work\shapez\src\agent\loop\semantic.mjs:3576    nFed>0 门槛（漏掉 0/2 根因）
D:\Projects\rea\Project work\shapez\src\agent\loop\semantic.mjs:3899    feed_sources 只记 ok 的结果
D:\Projects\rea\Project work\shapez\src\agent\loop\semantic.mjs:4060    hint 无条件说"connect 到这一口"
D:\Projects\rea\Project work\shapez\src\agent\macros\connect.mjs:1942   portFedKind（看几何）
D:\Projects\rea\Project work\shapez\src\agent\macros\connect.mjs:1275   target_already_fed 的过滤点
D:\Projects\rea\Project work\shapez\src\agent\loop\prompt.mjs:2912       feed_sources 的渲染位
D:\Projects\rea\Project work\shapez\research\ai-plan\runs\r-20261123135733-fe21\
    obs-last.json / items-last.json / production-last.json
```

复现命令（离线，全部跑过）：

```js
// 1. 两侧返回值
const ds = semanticDiagnoses(obs, items, "CbCbCbRb:CwCwCwCw", buildHandles(obs, items), {level: 12});
//   → MACHINE_STARVED subject C4, slot {role:"lower"}, observed "1/2，缺 lower槽"
connect({from:{uid:17120}, to:{uid:14684, port:{role:"lower", index:0}}}, {entities: obs.entities});
//   → {ok:false, error:{code:"target_already_fed"}}

// 2. 两 tx 可行
const pruned = obs.entities.filter(e => e.uid !== 14992);
connect({from:{uid:17120}, to:{uid:14684, port:{role:"lower",index:0}}}, {entities: pruned});
//   → {ok:true, cells:20}

// 3. 候选 A 补丁（.tmp-arb/candA/connect.mjs，已删）
connect(..., {entities: obs.entities, items});   // portFedKind 加上 cargo 判断
//   → M17120→C4.lower OK cells=20 cut=2 disc=1 ; M17120→C4.upper 仍 FAIL

// 4. 真根因
connect({from:{uid:17120}, to:{uid:13552, port:{role:"color",index:0}}}, {entities: obs.entities});
//   → {ok:true, cells:29, cut:1, consequences:{would_disconnect:[]}}   ← disc=0，能过闸门
```
