# 如果 `delivered >= 1000` 不可达，那「有没有在进步」该用什么判据？

2026-11-25。验证 Agent（成功判据重定义）。**全程离线**：只读 `research/ai-plan/runs/`、
`recon/upstream-full/src/`、`src/`。**没连 bridge，没发 tx/act/step，没改 `src/`**，
没 `git stash/commit/push/checkout/reset`，没读 `ANTHROPIC_BASE_URL`。
存档 7c93b3dd 只读引用；用户存档 5c967065 全程未触碰。临时脚本在 `.tmp-success/`（已删除）。

**方法：不引用任何报告的数字，全部自己重算。** 机器速率从游戏源码算，
配方用 `research/ai-player/proto/solver.mjs` 实解，历史统计扫全部 581 个 run
（其中 514 个是 L12 goal=`CbCbCbRb:CwCwCwCw`，573 个有三件套快照）。

---

## 一句话结论

**`delivered >= 1000` 不可达是真的，但它不是「预算不够」——是「产出恒为 0」。**
把 514 个 L12 run 的全部游戏时间加起来是 **994.9 游戏分钟**，而 1000 件只需 **200 游戏分钟**
（12 s/件 × 1000）。**历史累计的游戏时间够做 5 倍的目标，却一件都没产出来。**
所以判据不该问「够不够时间」，该问「这条链有没有接上、能不能产出一件」。

我提议的判据是一句话：**「本关目标配方 DAG 里，被实际产出过的最深一层」抬升了几级**
（见 §3）。它在历史上任何一个 L12 快照上都不超过 1 级（只到 `cyan` 或 `RuRuRuRu`），
**最深一级（`CbCbCbRb` / `CwCwCwCw` / 合层）一次都没到过。**

---

## 1. 复算算术：我和传闻哪里不同

### 1.1 单件成品的机器时间（源码实算，不是抄表）

`recon/upstream-full/src/js/core/config.js:81` `beltSpeedItemsPerSecond: 2`；
`:101-111` `buildingSpeeds`；`hub_goals.js:49-63` `upgradeImprovements` 累加；
`regular.js:80` `fixedImprovements = [0.5,0.5,1,1,2,1,1]`。
L12 快照 `upgrade_levels = {belt:1, miner:2, processors:0, painting:1}`：

```
upgradeImprovements = { belt:1.5, miner:2.0, processors:1.0, painting:1.5 }
```

代进 `hub_goals.js:489/511/520-575` 的各档 rate 公式：

| 机器 | 实际速率 |
|---|---|
| belt | 3.0 /s |
| miner | 0.8 /s |
| cutter | 0.500 /s |
| rotater | 2.000 /s |
| **stacker** | **0.250 /s** ← 最窄 |
| painter | 0.500 /s |
| mixer | 0.600 /s |

配方（`solver.mjs "CbCbCbRb"` + `"CwCwCwCw"` 两层都解得出，JSON 输出，未手推）合起来：

```
mine×3  cut×4  stack×3  rotate×1  paint×2  mix×2
```

单线吞吐 = min over 机器类（rate / 该机器在配方里的次数）：

```
stack: 0.250 / 3 = 0.0833 件/s  ← 瓶颈（12.00 s/件）
```

**⇒ 1000 件 = 12000 机器秒 = 200 游戏分钟。这一条和 WHY-NO-PRODUCTION §1.3 一致。**
（顺带：mine×3 在 0.8/s 下是 0.267 件/s，比 stacker 宽 3.2 倍——所以 stacker 确实是唯一瓶颈。）

### 1.2 「每轮 119.3 秒」——这个数是**每 run**，不是每轮

WHY-NO-PRODUCTION §1.2 的口径是「首次落地 tx 之前那次 observe → run 末 observe」。
我按**完全相同的口径**在 514 个 L12 run 上重算：

```
n=323（有 tx 且 >=2 次 observe）
median 121.0 s   p90 219.1 s   max 386.1 s
```

**数字对得上（119.3 vs 121.0，差在分母取舍），但它度量的是「一个 run 从首笔 tx 到结束的跨度」。**
一个 run 的 observe 轮数中位数是 **5**（max 8，mean 4.77）。
所以**真正的每轮推进**是（我按「上一轮有没有 apply」拆分 observe→observe 的差）：

| 口径 | n | median | p90 | max |
|---|---|---|---|---|
| 上一轮**有** apply 的 observe 间隔 | 876 | **35.8 s** | 63.5 | 173.3 |
| 上一轮**没有** apply 的 observe 间隔 | 1086 | 15.1 s | 43.4 | 288.0 |
| 全部 observe 间隔 | 1962 | 28.2 s | 55.0 | 288.0 |

**⇒ 「每轮 120 秒」是把 run 跨度当成了轮跨度。真实的每轮推进（有落地时）中位数是 35.8 秒。**
这很重要：35.8 s/轮 × 0.0833 件/s = **2.98 件/轮**。1000 件要 **336 轮**（不是 32~100 轮）。
即使按最好的 173.3 s/轮拉满，也要 **70 轮**。

### 1.3 常量里的 ROUNDS_MAX=3，与实际运行的预算不是一回事

`constants.mjs:290` 写 `ROUNDS_MAX: 3`，但 **514 个 L12 run 的 `run_start.data.budget`
里 ROUNDS_MAX 的实际分布是**：

```
R5: 352   R6: 131   R2: 19   R3: 8   R1: 8   R10: 1   R8: 1
```

**绝大多数历史 run 跑的是 5 或 6 轮，不是 3。** `constants.mjs` 里的 3 是**后来的 v2 裁决**，
不是历史实际。用「ROUNDS_MAX=3 ⇒ 最多 3 次落地」去算历史需求，分母是错的。
按实测中位数 5 轮/run：1000 件 / 2.98 件/轮 = **336 轮 / 5 轮每 run = 67 个 run。**

### 1.4 关键反转：**历史累计游戏时间够做 5 倍**

514 个 L12 run，把每一对相邻 observe 的 `tick` 差（`obs.tick` 是**游戏秒**，
`recon/upstream-full/src/js/game/game_time.js:152` `now(){return this.timeSeconds}`）加起来：

```
总 game-seconds = 59696.8 s = 994.9 游戏分钟
```

按瓶颈 0.0833 件/s，**如果链是通的**，这段时间能产：

```
994.9 min × 60 × 0.0833 = 4973 件 —— 是 goal 的 5.0 倍
```

**⇒ 所以「1000 件」的瓶颈根本不是总预算。是这 995 分钟里，链从来没通过、一件都没产出。**
这就是任务书里「问题不是预算不够，是连一件都做不到；这两件事要分开」——我把它量化了：
预算够 5 倍，产出是 0。

### 1.5 但**单个 run 内**确实不够（这一条传闻是对的）

一个 run 中位数推进 121 游戏秒（1.2）⇒ 121 × 0.0833 = **10.1 件/run**（按瓶颈口径）。
1000 件要 **~100 个 run**。所以「一个 run 内 delivered>=1000」是真的不可达，
但原因不是「每轮 40 秒 / ROUNDS_MAX=3」那套过时算式，而是：
**每 run 只有 ~120 游戏秒、每轮 ~36 秒，而 1000 件要 200 游戏分钟。**

> ⚠️ **一个会改变判据设计的补充**：`goal.delivered` = `getShapesStored(goal 定义)`
> = hub 的 `storedShapes[hash]`（`hub_goals.js:169-182`），这是**跨 run 累计、跨关不清零的账本**
> （`takeShapeByKey` 只在买升级时扣，`onGoalCompleted` 不扣）。
> 所以 `delivered >= 1000` **本质是一个跨 run 的累计目标，不是单 run 目标**。
> 这直接决定：判据必须是「跨 run 单调量」，不能是「本 run 涨了没」。

---

## 2. 三档成功判据：现在能不能达到

全部用 514 个 L12 快照 + 历史 transcript 实测。

### L0（最小）：`delivered > 0`（任何一件目标形状进 hub）

**从没达到过。** 514 个 L12 快照，hub `stored_shapes["CbCbCbRb:CwCwCwCw"]` **恒为 0**，
`goal.requirement.delivered` **恒为 0**（`production-last.delivered_total` 里目标形状出现 **0 次**）。

**理论上需要什么**：整条两层链全部走通 + 末端物理到 hub。最少 1 件 = 12 机器秒 = **0.2 游戏分钟**。
**所以 L0 在单 run 预算内绰绰有余**（一个 run 有 ~120 游戏秒）。L0 不是预算问题，
是「链没接上」——这一条比 WHY-NO-PRODUCTION 更尖锐：**L0 的时间成本小到可以忽略，它纯粹卡在接线。**

### L1（中间）：`produced_total` 里出现目标形状一次（不要求进 hub）

**从没达到过。** 514 个 L12 快照里 `produced_total` 出现 `CbCbCbRb:CwCwCwCw` 的次数 = **0**。

### L2（现状目标）：`delivered >= 1000`

**从没达到过**（max = 0）。理论上单 run 需要 200 游戏分钟 vs 实际 121 秒/run ⇒ 差 ~100 倍；
跨 run 累计则需要 ~100 个「每 run 都满产」的 run，而历史 514 个 run 的**总**游戏时间虽够 5 倍，
但那是「整条链一直通」才成立，实际是 0。

---

## 3. L0 也做不到吗？—— 用更细的阶梯

L0（1 件进 hub）理论上 0.2 游戏分钟就够，**所以 L0 不是「做不到」，是「从没被接通过」**。
真正的问题是：**在最接近的那一层之前，中间任何一步都没被走完过。** 我把目标配方拆成
一条**依赖有序的阶梯**，逐级扫历史（每级都在 514 个 L12 快照里找「曾经达到过」）：

| 级 | 判据（任一带上或产出里出现即算） | 达到过？ | 命中快照数 / 514 |
|---|---|---|---|
| R1 | 5 种矿色各有一台矿机 | ✅ | 85 |
| R2 | **RuRuRuRu（rey 矿）真正流到带上** | ✅（仅 1 次） | 1 |
| R3 | **cyan 产出（第一台 mixer 工作了）** | ✅ | 26 |
| R4 | **white 产出（cyan+red 第二台 mixer）** | ❌ | 0 |
| R5 | `CbCbCbRb`（下层全链） | ❌ | 0 |
| R6 | `CwCwCwCw`（上层上色） | ❌ | 0 |
| R7 | `CbCbCbRb:CwCwCwCw`（合层） | ❌ | 0 |
| R8 | `delivered > 0`（进 hub） | ❌ | 0 |

**⇒ 历史最高水位是 R3（cyan 产出），R4 从来没到过。**
**R3→R4 就是那道坎：把 cyan 和 red 喂进**同一台** mixer 产出 white。**
任务书列的三条候选（「中间产物在带上」「链上游槽都有货」「mixer 在转」）**都只覆盖到 R3**，
而 R3 已经达到过 26 次——用它们当判据，会把「已死的老世界」判成「有进展」。

### 提议判据（一句话）

> **「本关目标配方 DAG 的『最深已产出层』（R1..R8）这一轮有没有被抬升。」**

- 它是**跨 run 单调**的（对应 `delivered` 是跨 run 账本这件事）；
- 它**每一级都对应一次真实产出**（在 `produced_total` 里出现，不是「带上摆着」）；
- 它**只在 R3→R4 及以后才会动**（R1/R2/R3 已经在历史里被跨越过，不会虚高）；
- 它**不会把老世界的 cyan 尸体当成进展**（R3 是历史既成事实，不算「本轮进步」）。

**具体到「这一轮」的可测数字**：本轮 `produced_total` 里出现的、**属于目标配方且高于当前水位的节点数**。
现在水位=3（cyan），要进步就得看到 `white`（R4）。看到一次 `white` > 0，就是历史性进步。

---

## 4. 反过来查：曾经最接近的是哪一次？差什么？

### 4.1 最接近的 run：`r-20261115111349-0095`（2026-11-15 11:13，tick 553517）

这是 514 个 L12 快照里唯一有**活的 mixer 在产 cyan**、且**同一次 run 里 L11 那条线真的在交货**的：
`produced_total` 10 种形状各 14 件、`delivered CgScScCg=14`、`delivered_per_sec=0.25`
（正好等于一台 stacker 的 0.25/s——它是**真在跑**的）。

但**它离目标差得很远，而且方向错了**：

| 目标需要 | 11-15 世界有吗 |
|---|---|
| 下层 `CbCbCbRb`：需 **Ru（rect 矿）** | **有矿机 #16597 吗？没有。5 台矿机是 Cu/blue/red/green/Su，一台 rect 都没有**（`Ru on belts = 0`） |
| 上层 `CwCwCwCw`：需 **white** | 没有（cyan 有 83 件，但 **red 在带上 0 件**，white 0 件） |
| 合层 | 没有 |

它产的是 **CgScScCg（上一关 L11 的目标）**，不是本关目标。
**它离 L12 成功差的是：整个下层（Ru 矿一条都没有）、以及 white（缺 red 到 mixer）。**

### 4.2 那条链是怎么死的（最硬的一条线索）

那 83 件 cyan 在带上**从来没动过**：15 台 ejector **全部 `progress=1`（堵死）**，
cyan 件数从 11-15 到 11-19 一直是 83，直到 11-19 14:19 突然掉到 0——不是被消耗，
是**被删掉了**（`r-20261116134236-36b2` 那一次 `apply` 删了 10+3+2 个实体，
last-present 是 `r-20261116133845-3ab8`）。

**⇒ 世界不是「从来没接通过」这么简单：11-15 有一条真在交货的 L11 线 + 一台真在产 cyan 的 mixer。
问题是它产的是上一关的形状，而且随后被拆了。**

### 4.3 当前世界最接近的那一步：Ru 矿机已就位，输出口空着

当前 749 实体的世界（`r-20261123135733-fe21`）里：

- **Ru 矿机 #16597 在 (2,-6)，脚下是 `RuRuRuRu` 矿**；`slotsOf` 输出格 = `(3,-6)`，**EMPTY**；
- 它在 **356 个快照里出现过，输出口 356/356 全空**（首次 11-16 12:41 `r-20261116124154-3059`）；
- 同一快照 `MINER_UNWIRED` **确实在诊断里**（`codes` 含 `MINER_UNWIRED`），
  `ORE_UNMINED` 没有（因为矿机踩在矿上了）——正是 `miner-placed-but-never-wired` 记的那个「中间态」：
  **两条诊断都不管它**；
- 而目标下层**必须**用 Ru（`solver` 实解：`RuRuRuRu → cut right → RuRu---- …`）。

**⇒ 最接近成功的那一步，就是「把 #16597 的输出格 (3,-6) 接一条带子出去」。**
它离 R2（Ru 上带）只有 **1 条 connect**；R2 历史只达到过 1 次（11-21 那次 `RuRuRuRu=1`）。
这是整条 L2 链的**第一块多米诺**，而且是**唯一一块「原料已在手、机器已就位、只差接线」的**。

---

## 5. 判据会不会变成「又一个可刷的指标」？（counterEvidence）

**会，而且我已经踩到一个具体的坑，必须写下来。**

### 5.1 「目标配方节点被产出过」会被 L11 尸体线刷高

下层和 L11 共享 `----CuCu`（`solver` 两个配方都有它）。L11 那条死线**仍在产 `----CuCu`**。
如果判据写成「目标配方里的任意节点被产出」，那么**一个完全不碰 L12 链的 run，
只要让 L11 线继续吐 `----CuCu`，就会被判成「有进展」**。
实测：5 个快照的 `produced_total` 里 `----CuCu` 和 `----CgCg` 同批出现（都来自 L11 线）。
**⇒ 判据必须用「目标专属节点」（R4 的 white 及以后），共享节点不计数。**
我 §3 的阶梯已经这么做了：R4 起才计入，R1-R3 是历史既成事实不重复计分。

### 5.2 「mixer 在转 / 带上有货」这两个候选本身就可刷

任务书列的候选「mixer 在转」「中间产物在带上」——**历史证明它们可刷**：

- `items_on_belts` 在**一个堵死的世界里只会往上涨**（货堆在带上）。
  `health.mjs:409` 的注释已经记过：零产出 run 里 221 次因为「▲ items_on_belts」被判 GOOD，
  而世界正在死（`12951-39ea` 世界死亡那轮被评 cleanup）。
- 「mixer 在转」：cyan 那 83 件**一直摆着没动**（ejector progress=1），
  但它让 `cyan on belts > 0` 恒真 —— 一个「在转」的假象。
- 我实测：**504 个有 mixer 的快照里 360 个（71%）所有 mixer 输入槽全空**
  （用 `slotsOf` 逐槽查 cargo，不是几何近似）。所以「mixer 在转」这条判据
  在 71% 的快照上是假的，在剩下 29% 里也大多只是「摆着不动」。

### 5.3 防刷的三条硬约束（判据必须同时满足）

1. **必须来自 `produced_total`（游戏 `itemProduced` 信号，`item_processor.js:318`），
   不是 `items_on_belts`（摆着不算）。**
2. **必须是目标专属节点（R4+），共享节点（`----CuCu` / `CuCuCuCu` / L11 全系）不计数。**
3. **必须是跨 run 单调的「最深水位」，不是「本 run 有没有」**——否则一个 run 里
   借 L11 线吐一件 `----CuCu` 就刷上去了。

### 5.4 残余风险（诚实说明）

即使加了这三条，`white`（R4）仍然**可以被刷**：造一台 mixer + 挖 cyan/red 喂进去，
产一件 white 就永久满足 R4，但离「white 喂进 painter 上色 → 上层 `CwCwCwCw` → 合层」还差得远。
**所以 R4 只应作为「跨过了历史最高水位」的里程碑，不能当作「这个 agent 变好了」的结论。**
这是所有阶梯式指标的共性缺陷：**你在第 k 级看到进步，不代表到达第 k+1 级的能力变强了。**
真正不能刷的只有 R7（完整目标形状被产出）和 R8（进 hub）——而这两个恰恰是现在的 L0/L1。
**判据的诚实形态是：用 R4/R5/R6 作为「有没有在动」的早期警报，用 R7/R8 作为唯一算数的成功。**

---

## 6. 如果有矛盾，以谁为准

| 说法 | 来源 | 我的实测 | 裁决 |
|---|---|---|---|
| 每轮 119.3 游戏秒 | WHY-NO-PRODUCTION §1.2 | 121.0 s，但这是**每 run**；每轮（有 apply）是 35.8 s | **口径错位**：把 run 跨度当轮跨度 |
| ROUNDS_MAX=3 ⇒ 最多 3 次落地 | 任务书 / constants.mjs:290 | 历史实际 R5=352 / R6=131，中位 5 轮/run | **常量≠历史**，用 3 算历史需求分母错 |
| 1000 件需 32~100 轮 | WHY-NO-PRODUCTION §1.4 | 按真实每轮 2.98 件，需 **336 轮 / ~67 run** | **低估了 3~10 倍** |
| 总预算不够 | GOAL-IS-OUT-OF-BUDGET | 历史累计 994.9 游戏分钟，够做 5 倍 | **总预算够；单 run 不够；真因是产出=0** |
| 历史 995 tx / 2479 轮 | 任务书 | ok apply=1011 / observe=2482 / L12 run=520 | 同量级，一致 |
| `delivered` 是本 run 目标 | 任务书措辞 | `hub_goals.js:169` = hub 累计账本，跨 run 不清零 | **是跨 run 累计，判据必须跨 run 单调** |

---

## 7. 给主 Agent 的一句话

**判据**：`delivered >= 1000` 是跨 run 累计账本（不是单 run），所以**别用「本 run 涨了没」**；
用「**目标配方 DAG 的最深已产出层（R1..R8）有没有抬升**」。当前水位是 **R3（cyan）**，
历史最高从没到过 **R4（white）**。**下一个真正的进步数字 = 在 `produced_total` 里第一次看到 `white`**，
或者更硬：`CbCbCbRb`（下层）第一次被产出。
**最接近成功的那一步已定位**：Ru 矿机 #16597 在 (2,-6) 踩在 `RuRuRuRu` 矿上，
输出格 `(3,-6)` 在 356/356 个快照里全空——**1 条 connect 就到 R2**，是整条链唯一「原料已在手」的第一块多米诺。

---

## 附：本次复算用到的调用（可复现）

```bash
# 配方（两层都实解，未手推）
node research/ai-player/proto/solver.mjs "CbCbCbRb" --colors blue --resources C,R --no-cutquad --json --depth 8
node research/ai-player/proto/solver.mjs "CwCwCwCw" --colors red,green,blue --json
node research/ai-player/proto/solver.mjs "CgScScCg" --no-cutquad --colors red,green,blue --json   # L11 对照

# 速率（源码）
#   config.js:81 beltSpeedItemsPerSecond=2 ; :101-111 buildingSpeeds
#   regular.js:80 fixedImprovements ; hub_goals.js:49-63 upgradeImprovements 累加
#   hub_goals.js:489/511/520-575 各档公式

# 历史统计（本报告全部数字的来源）
#   514 L12 snapshots: obs-last/items-last/production-last 三件套
#   observe→observe 差 = 每轮推进；first-tx→末 observe = 每 run 跨度（WHY 的口径）
#   slotsOf(verify_runtime.mjs) 逐槽查 mixer 输入 → 360/504 全空
#   goal.delivered = getShapesStored(goal) = hub_goals.js:169-182（跨 run 账本）
```

**证据文件（绝对路径）**

```
D:\Projects\rea\Project work\shapez\recon\upstream-full\src\js\core\config.js:81,101-111
D:\Projects\rea\Project work\shapez\recon\upstream-full\src\js\game\modes\regular.js:80
D:\Projects\rea\Project work\shapez\recon\upstream-full\src\js\game\hub_goals.js:49-63,169-182,489-575
D:\Projects\rea\Project work\shapez\recon\upstream-full\src\js\game\systems\item_processor.js:318
D:\Projects\rea\Project work\shapez\recon\upstream-full\src\js\game\game_time.js:152
D:\Projects\rea\Project work\shapez\src\agent\loop\constants.mjs:290
D:\Projects\rea\Project work\shapez\src\agent\loop\health.mjs:409
D:\Projects\rea\Project work\shapez\research\ai-plan\runs\r-20261115111349-0095\   (最接近的 run：L11 在交货)
D:\Projects\rea\Project work\shapez\research\ai-plan\runs\r-20261123135733-fe21\   (当前 749 实体世界，Ru 矿机 #16597 输出空)
D:\Projects\rea\Project work\shapez\research\ai-plan\runs\r-20261116134236-36b2\   (拆掉 cyan 线的那一轮)
D:\Projects\rea\Project work\shapez\.findings\WHY-NO-PRODUCTION-2026-11-25.md       （被复核的报告）
```
