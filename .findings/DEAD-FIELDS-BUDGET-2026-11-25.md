# 死字段 + CAPACITY 预算取舍 —— 裁决策与实测表

2026-11-25。执行 Agent（死字段 + 预算取舍）。
**全程离线**：没连游戏、没碰存档（7c93b3dd 也没碰，一次读写都没有）、没 `git stash/commit/push/checkout/reset`、
没读 `ANTHROPIC_BASE_URL`。临时脚本在 `.tmp-execdead/`（**已删除**）。

**FINDING_SCHEMA**
- `id`: DEAD-FIELDS-BUDGET-2026-11-25
- `role`: exec
- `status`: done

---

## 一句话结论

**两个死字段都删了**（`chain_belt_uids`、`tickSincePrev` 四环链路），留下墓碑注释说明「为什么当时是对的、现在为什么没有消费者」。
**CAPACITY 的零产出分支不该继续靠 `room>=gate` 这个外闸** —— 但真正的缺陷不是门槛值（120/100/60），
而是**零产出分支造了 161~265 字符的段却不检查 `room`**：实测现状下 **151/269（56.1%）的 CAPACITY 段比它自己的余量长**，
最坏超 64 字符，这也解释了「为什么 HUB stored 在 269 个快照里只剩 9 个」（超支的 CAPACITY 挤掉了它）。
按 `room` 真选长度的修法（D 档）**一条带子都不损失**、CAPACITY 存在率不变（269/269）、
**HUB stored 从 9 恢复到 148**。

---

## 一、死字段：确认 → 删除 → 验证

### 1.1 `chain_belt_uids`

**确认无消费者**（我自己 grep，不引用审计报告）：

```
grep -rn "chain_belt_uids" src/ --include="*.mjs"
  src/agent/loop/constants.mjs:569   ← 一句注释
  src/agent/loop/structural.mjs:1064 ← 生产（写字段）
  src/agent/loop/structural.test.mjs:651/659/660/663/664/769 ← 测试断言这个字段自己
grep -rn "chain_belt_uids" tools/   ← 只有 delivery-ledger.mjs 的**探针字符串**
```

动态访问排查：`prompt.mjs` 里对 `evidence` 只有三处读取 —— `evidence.handles`（`:1159`/`:2830`）、
`evidence.suppressed_total`（`:3061`）、`d.evidence || {}` 后**按具名字段**取值（`ev.feed_sources` /
`ev.site_handles` / `ev.starved` 等）。**没有 `Object.keys/entries(evidence)` 的泛化渲染**。
`fingerprintOf` 只读 `evidence.handles` / `evidence.uids`。所以它没被字符串拼接或动态访问引用。

**删除位置**：`src/agent/loop/structural.mjs` 的 `CHAIN_UNFED` evidence 块，把 `chain_belt_uids: beltUids`
换成一段墓碑注释（说明意图是「remove_run 的选区」、那条线从没接上、将来重启用时从 `evidence.handles` 取带子）。
**`beltUids` 变量本身保留** —— 它还被 `chainEndsOf(idx, beltUids)` 用来算 live 末端，那是活的。

**测试改动**：`structural.test.mjs` 的 T-chain-1 从「下游带子必须在独立字段里」改成两条更强的断言：
1. `"chain_belt_uids" in d.evidence === false` —— 用 `in` 而不是取值比较，
   这样字段以 `undefined` 复活（`chain_belt_uids: undefined`）也会红。
2. 它要表达的**事实没丢**：`evidence.handles` 里的带子句柄数必须等于 `chain_belts`；
   `uids` 里不许出现下游带子。
（第一版我写了「uid 3/4/5 的句柄必须叫 B3/B4/B5」，那是我猜的映射 —— 实测夹具是 B1/B2/B3，
当场红。改成**按语义断言**（`/^B\d+$/` 计数 == `chain_belts`），不再写死名字。这条教训记在这里：
夹具 uid 与句柄名无对应关系。）

### 1.2 `tickSincePrev` 四环链

**确认 `semantic.mjs` / `structural.mjs` 一次都没读过它**：

```
grep -n "opts\." src/agent/loop/semantic.mjs | grep tick   → 0
grep -n "opts\." src/agent/loop/structural.mjs | grep tick → 0
src/agent/loop.mjs 里 4 处（生产 / 传递），全是这条链自己
```

`git show 3967aa5 -- semantic.mjs` 证明它**曾经**有读者（`WORLD_FROZEN` 的 `windowReady = dt !== null && dt >= SLICE_SECS`）；
`git show c63df17` 删掉 `WORLD_FROZEN` 时，那 14 行判据一起没了，但传参链原样留下。

**删除四处**（逐行列出，供复核）：

| 文件 | 原位置 | 改了什么 |
|---|---|---|
| `src/agent/loop.mjs` | `st` 初始化（原 `:3135`） | 删 `obsTickLastSeen: null` + 它的 doc comment，换成墓碑注释 |
| `src/agent/loop.mjs` | 轮首 observe（原 `:3589-3590`） | 删 `st.obsTickPrev = …` 与 `st.obsTickLastSeen = …` 两行，留墓碑（含「别用 `st.lastObs` 当窗口判据」的 B4 推理） |
| `src/agent/loop.mjs` | `diagnose()` 调用（原 `:4030`） | 删 `tickSincePrev: ob.obs.tick - st.obsTickPrev` |
| `src/agent/loop.mjs` | `semanticDiagnoses` 调用（原 `:969`） | 删 `tickSincePrev: Number.isFinite(cx.tickSincePrev) ? … : null` |

墓碑保留了 B4 的**时序发现**（`st.lastObs` 有三个写入点，所以不能用来量 observe→observe），
因为「预热期 10 秒」这件事本身仍然是真的 —— 只是当前没有消费者。

### 1.3 测试结果（真实数字）

| 命令 | 改前 | 改后 |
|---|---|---|
| `node --test src/agent/loop/structural.test.mjs` | **41 pass / 1 fail**（T4 早已红） | **41 pass / 1 fail**（同一个 T4） |
| `node --test src/agent/loop/prompt_capacity.test.mjs` | **39 pass / 0 fail** | **39 pass / 0 fail** |

**没有新增失败**。T4（「L4 冷启动的完整输出可复现，钉住 7 条与它们的码」）是**基线就红**的：
它钉的 7 条带子句柄与当前世界不一致（实测 `actual` 是 `B7/B14/B19/M8/B148/B18/B15`，
`expected` 是 `B129/B130/B136/M4/B83/B134/B131`），与本轮改动无关 —— 是 `.findings/REDTEAM-28-FAILS-2026-11-25.md`
里的 stale-fixture 之一。

> ⚠️ 收尾时工作区已被主线程提交为 `ac7e347`（它同时含另一个 Agent 的 `handles.mjs` 句柄稳定修复，
> 全球基线 28 fail → 23 fail）。**我的 3 个文件都在那个提交里**。在该提交上复跑
> `structural.test.mjs` 仍是 **41 pass / 1 fail（同一个 T4）**，`prompt_capacity.test.mjs` 仍 **39 / 0**。

---

## 二、预算取舍：382 个零产出快照上的实测表

### 2.1 装置（必须读懂，否则数字不可复现）

- 群体：`research/ai-plan/runs/` 里 **382** 个「`produced_total` 全零/空 **且** transcript 最后两次
  observe 的 `tick` 差 ≥ 10 秒」的快照（这正是 `WORLD_FROZEN` 当年触发的那个子集；
  523 个零产出里 382 个窗口够老，另 8 个 run 缺三件套被排除）。
- 每个快照都跑**真的** `diagnose()` + `buildPrompt()`，参数逐项对齐 `loop.mjs:4265` 的调用点
  （`production` / `itemsOnBelts` / `items` / `recipe` 都传，`in_chars_max:24000` / `prompt_tokens_max:5300`）。
- 唯一的改动是在 `.tmp-execdead/src/` 的副本里把外闸 `room >= 120` 参数化，并让零产出分支可以选择
  「按 room 真选长度」。**工作区 `src/` 在这个实验里一行没动**（实验只用副本）。

### 2.2 那张表

| 配置 | CAPACITY 出现 | 其中 short | belts_shown 总和 | HUB stored 出现 | 段自身长度和 | text 长于 room 的份数 | 超 targetChars(18550) |
|---|---|---|---|---|---|---|---|
| **A 现状 `room>=120`**（full 不看 room） | **269 / 382** | 0 | **2478** | **9** | 56507 | **151（56.1%，最坏超 64 字符）** | 260 |
| **B `room>=100`** | 269 | 0 | 2478 | 9 | 56507 | 151 | 260 |
| **C `room>=60`** | **279**（+10） | 0 | 2478 | 9 | 57657 | **161** | 270 |
| **D `room>=120` + 零产出分支真读 room**（full→short→drop） | 269 | 0 | **2478** | **148**（+139） | **33894** | **0** | 260 |
| E `room>=60` + 同上 | 279 | 0 | 2478 | 148 | 35044 | 10 | 270 |

**逐条答任务书的问题**：

- **每一档损失几条带子？** **一条都不损失。** A/B/C/D/E 五档的 `belts_shown` 总和**完全相同（2478）**，
  逐快照比也 **0 个不同**。原因是结构性的：`renderCapacity` 在带子截断**之后**才拿余量，
  它只能吃剩下的，不能反向抢带子。所以「降门槛会挤掉带子」这个担心在本群体上**不成立**。
- **救回几个快照？** `100` 档救回 **0 个** —— room 分布是 `[0,60):103 / [60,100):10 / [120,200):98 / [200,+):171`，
  **[100,120) 里一个快照都没有**，所以 120→100 是**纯粹的 no-op**。`60` 档救回 **10 个**（room 60~76）。
- **代价是什么？** 那 10 个快照的 115/104 字符段被塞进 60~76 字符的余量里 ——
  它们本来就**已经超 `targetChars`**（18758~18774 vs 18550），所以内容确实溢出了设计目标，
  但没有超硬上限 24000（`PROMPT_OVER_BUDGET` 不会抛）。**代价是「超设计预算」而不是「丢东西」**。
- **D 档（真修）**：CAPACITY 存在率不变（269），但**段长度从 56507 降到 33894**（省 22613 字符），
  于是 **HUB stored 从 9 恢复到 148**，且 **text 长于 room 的份数从 151 降到 0**。
  这就是那段注释自己说的「现在是『自己声明 ≤120 字符、但实际返回 265、还绕过 room 检查』，
  三处不一致」的直接量化。

### 2.3 这张表最反直觉的一格

**现状下 CAPACITY 在 151 个快照上「比自己的余量长」，而 HUB stored 在这 151 个上 0 个出现；
在另外 118 个「装得下」的快照上 HUB stored 出现 9 个。** 这两个数字不是巧合：
HUB 段排在 CAPACITY **之后**，用的是「剩余空间」的硬判据（`s1+user+2+text <= targetChars`），
而 CAPACITY 的零产出分支绕过了这个判据 —— 它把余量吃成负数，HUB 自然一行都放不下。

这也纠正了 `.findings/CROSS-CHECK-2026-11-25.md` 里那句「真正的受害者是 HUB stored，lost 7」的量级：
在**零产出**这一个子集上，HUB stored 的缺失不是 7 而是 **260**（382-148+26… 精确说：现状 9 vs 真修后 148，
即现状下 373 个快照丢了 HUB stored，其中 139 个能靠「CAPACITY 不超支」救回来）。
（其余部分来自 `HUB stored` 段自己有内容闸门 —— 它只在 hub 里真有「非目标形状」时才渲染。
D 档修好的 139 个是**确定性可救**的那部分。）

---

## 三、一句话裁决

> **CAPACITY 的零产出分支不该靠「让位/不让位」来定，而应当「按 room 选长度」：full 装不下就退 115 字符短版，短版也装不下才整段消失。**
> 门槛 120 更不是问题所在 —— 120→100 实测**救回 0 个快照**（[100,120) 是空的），
> 降到 60 只多救 10 个且每一个都超设计预算；而现状 56.1% 的段超支、挤掉 373 个快照的 HUB stored。
> 带子不必让位也不是运气：CAPACITY 在带子截断**之后**才拿余量，它抢不到带子；它真正抢的是 HUB stored。

**理由（为什么不是「带子更重要」或「有别的来源」）**：
- 「全图零产出」这个事实**没有第二个来源**。`NO_PRODUCTION` 只说「目标形状窗口产出 0」，
  模型会去建一条新线；`MACHINE_STARVED` 说从哪接；`DEAD_LINES` 说哪些线死了。
  没有一条说「全图一件都不产，先别建，去疏通」。`WORLD_FROZEN` 删掉后，CAPACITY 零产出分支是**唯一**载体
  （与 `CROSS-CHECK` 的 93/381、`EXISTENCE` 的 98/380 一致）。
- 「带子更重要」在本群体上**是可证伪的**：五档 `belts_shown` 逐快照相同，降门槛没有换到任何一条带子。
- 「有别的来源」不成立 —— 见上。
- 因此正确取舍是：**保 CAPACITY 的零产出句（它唯一），但让它守自己的账**（不超 room），
  这样它与 HUB stored 从「互斥」变成「共存」，实测 139 个快照上两者同时出现。

---

## 四、counterEvidence（任务书要求的两条必须答）

### 4.1 删字段 / 降门槛有没有可能让某个现在绿的测试以后红？

**删 `chain_belt_uids`：有一处真实风险，已处理。**
- 直接风险：`structural.test.mjs` 有 4 处断言它（T-chain-1 三条断言 + T-chain-7 的标题与注释）。
  我把 T-chain-1 改成「字段不许回来」，T-chain-7 只留 `live_chain_ends`。
  **没有用 skip** —— 两条都是 fail 型断言。
- 间接风险（**这是我判断里最可能错的地方**）：如果将来有人实现「自动选区」，
  会想从 `evidence` 里找那一组带子。现在只有 `evidence.handles`（混着矿机句柄 `M1`）。
  从 `handles` 里筛带子需要「哪些句柄是带子」的知识 —— `handles` 表里有 `type`，所以做得到，
  但**不再是现成的数组**。这正是删它的代价：把一个「看起来像答案」的字段换成了
  「要自己筛一遍的原料」。我认为这个交换是对的（现状那个字段从没被任何消费者用，留着只会误导），
  但它确实是**可逆性变差**的一处，记在这里。

**删 `tickSincePrev`：风险是「重做窗口判据时少了一条现成的路」。**
- 现在 `diagnose()` 的 `ctx` 里没有「窗口年龄」这个输入。将来要重做（比如复活一条类似
  `WORLD_FROZEN` 的诊断），必须自己从 `ob.obs.tick` 与上一轮记录的 tick 相减 ——
  且**必须新加一个只由轮首 observe 写的字段**（不能复用 `st.lastObs`，它有三个写入点）。
  墓碑注释把这条写清楚了，所以「以后红」的概率主要是「有人不读注释、用 `st.lastObs` 算」，那是可查的。
- 测试风险：0 —— `src/` 里没有任何测试读过它（grep 确认）。

**降门槛（如果将来有人真的改 120→60）：会红的是「超 targetChars」而非现有测试。**
- 实测 `prompt_capacity` / `prompt_budget` / `prompt_belt_visibility` 三个文件在 gate=120/100/60 下
  **pass/fail 数字逐字节相同**（38+1 / 6+0 / 5+4）。原因是这些测试的夹具都是**中小世界**，
  room 远大于 120，外闸从不触发 —— 所以它们**测不到这个决策**。
  这是本仓库那条纪律的又一例：「测试绿了 ≠ 那条路被走到」。
- 会红的反而可能是**将来新增的**「prompt 总长 ≤ targetChars」类断言。**现状就已经违反它**（260/382 超 targetChars），
  只是没有测试在数。所以 D 档（真修）实际上是把一条**已经存在但无人断言**的债还了。

### 4.2 「删了会不会破坏以后可能用得上的意图」

**两个字段的意图都没有被删除，被删除的是「实现了意图的一半」。**
- `chain_belt_uids` 的意图（`remove_run` 的选区）在 `constants.mjs:569` 的注释里、在 `CHAIN_UNFED` 的
  `candidates` 里仍然存在（`remove_run` 仍在候选表，权重 3，index 3 —— **顺带记一笔：审计说的
  「index 3 读不到」仍然成立**，`candidatesFor` 的两轮读法只碰 index 0 和 slice(1,3)）。
  删字段不影响那个意图，只是把「造了选区却没人用」这个假象去掉了。
- `tickSincePrev` 的意图（判统计窗口够不够老）在墓碑注释里完整保留，
  包括 B4 的**做法**（单独记轮首 tick）与**为什么不能用 `st.lastObs`**。

---

## 五、我可能是错的（最可能错在哪）

1. **D 档的 HUB stored +139 可能被高估。** 我用的是 `blocks.s3_hub_stored` 非空计数，
   而 `renderHubStored` 是**确定性渲染**（同一份 obs 两次相同），所以计数本身可信；
   但「HUB stored 在某些快照上是 `nothing-to-say`（hub 里没有非目标形状）」这部分
   **与 CAPACITY 超支无关**，D 档救不回来。反弹后 148 里有 26 个本来就是「没内容」的空档，
   真正因 CAPACITY 超支而丢的是 **139**（= 148 - 9）。我报 139 是对的，但**不要**把它读成
   「HUB stored 总共丢了 373、全怪 CAPACITY」—— 其中一部分是段自己的闸门。
2. **`text>room` 的 151 是「设计预算超支」，不是「硬上限超支」。** 全 382 个快照里
   没有一个超 `in_chars_max=24000`（maxChars 18783）。所以这**不会**让 run 抛 `PROMPT_OVER_BUDGET`，
   它是「按设计该省的地方没省」。若有人认为 targetChars 只是软目标、超了无所谓，
   那 D 档的价值就只剩「HUB stored +139」这一条 —— 我认为那一条足够。
3. **room 的算法是近似的。** 我用 `targetChars - (s1 + user) - 2`，其中 `user` 是**含 CAPACITY 之前**
   的渲染结果（与生产一致），但它**不含** S4/S5/S6（那些在 `user` 之后拼）。所以 `room` 偏大。
   这不改变「A 档超支 151 个」的方向（超支只会更严重），但**具体数字**（151、64）是**下界**。
4. **382 这个分母与别处的 381 差 1。** 我多的是 `r-20261124090316-0c8d`（`CROSS-CHECK` 提到的那一个）。
   它在我这算「零产出 + dt≥10」，在 EXISTENCE 归档时还没落盘。不影响任何结论的方向。

---

## 六、改了什么（供主线程决定保留与否）

**只改了 3 个文件，全部在工作区 `src/`：**

| 文件 | 改动 |
|---|---|
| `src/agent/loop/structural.mjs` | 删 `evidence.chain_belt_uids: beltUids` 一行 + 它的单行注释，换成 18 行墓碑注释。`beltUids` 变量保留（`chainEndsOf` 在用）。行为**零**变化（除证据字段）。 |
| `src/agent/loop.mjs` | 删 `tickSincePrev` 四环链：`st.obsTickLastSeen` 初始化（原 3135 附近）、轮首 `st.obsTickPrev`/`st.obsTickLastSeen` 两行赋值（原 3589-3590）、`diagnose()` 的 `ctx.tickSincePrev`（原 4030）、`semanticDiagnoses()` 的 `tickSincePrev` 传参（原 969）。四处各留墓碑注释。行为**零**变化（无人读过它）。 |
| `src/agent/loop/structural.test.mjs` | T-chain-1 重写（断言字段不许回来 + 事实没丢 + uids 不许混带子）；T-chain-7 标题/注释去掉 `chain_belt_uids`。 |

**没有改 `prompt.mjs`。** 预算那一节的结论是**处方**（`renderCapacity` 零产出分支应当检查 `room`，
并在调用环里让 `full → short → drop` 真的可退化），但我**没有把它写进工作区** ——
那是 `.findings/DELIVERY-AUDIT-2026-11-25.md` 已经开出的处方 #1，
本轮任务是「量出代价 + 裁决」，不是「实施预算修法」。实验用的副本周转完后已删除。

**测试结果**：`structural.test.mjs` 41 pass / 1 fail（T4，基线早已红）；`prompt_capacity.test.mjs` 39 pass / 0 fail。
**无新增失败。**
