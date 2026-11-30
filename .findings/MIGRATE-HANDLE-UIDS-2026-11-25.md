# 句柄编号迁移：判断与方案

日期：2026-11-25
执行 Agent：S1（句柄编号迁移）
范围：`src/agent/loop/handles.mjs` 的编号规则；`src/agent/loop.mjs` 的建表调用点
硬约束：没碰游戏、没改工作区 `src/`（全部改动在 `.tmp-handle/` 副本里）、
没 `git stash/commit/push/checkout/reset`、没读 `ANTHROPIC_BASE_URL`。

---

## 0. 一句话结论

**不选 A（uid 编号）、不选 C（全面改测试）**，选 **B 的一个变体：命名字典由调用方持有、默认关闭**。

它把 89.3% 的跨轮漂移降到 **0**，**一个测试都不用改**（0 新增失败），
并且修好了 6 个真 bug 测试里的 5 个。关键点是：
`buildHandles` 是**纯函数**这件事必须保留（失败指纹和「同一份 obs ⇒ 同一张表」都依赖它），
所以命名上下文只能作为**可选参数**传进来，默认行为一字不动。

patch 已产出：**`.tmp-handle/migration.patch`**（174 行，3 个文件，已 `git apply --check` 通过）。

---

## 1. 迁移面到底多大

### 1.1 字面句柄名（可执行位置，已剥注释）

扫 `src/agent/` 下 57 个 `*.test.mjs`，剥掉注释后统计形如 `B12`/`C3`/`H1`/`M4` 的字面量：

| 指标 | 数 |
|---|---|
| 含字面句柄的测试文件 | **57** |
| 不同的字面句柄名 | **469** |
| 出现总次数 | **1362** |

（分布见 `.tmp-handle/surface.json`；最高的 6 个文件：`semantic.test` 151 次、
`prompt.test` 103、`structural.test` 99、`health.test` 96、`verify_runtime.test` 85。）

⚠️ 这 1362 次**不等于**迁移要改的次数 —— 大量字面量是「合成夹具里自己 `uid: 1`」造出来的，
名字由测试自己定，与真实编号规则无关。真正会因编号变而碎的只有那些**从真实夹具
（`L4-obs.json` / `L5-obs.json` / `runs/*/obs-last.json`）建表后按名字取的**。

### 1.2 真的会红的：A/B 实测（不是估）

在副本里把编号从名次改成 uid（`handle = ${p}${e.uid}`，`HANDLE_RE` 放宽到 6 位），
在 `src/agent/loop/` + `src/agent/*.test.mjs` 上跑，与基线对拍：

```
NEWLY BROKEN 20        FIXED 6
```

**20 个新增失败，落在 12 个文件：**

| 文件 | 新增失败（测试名/组） |
|---|---|
| `loop/handles.test.mjs` | 每类连续递增、唯一 hub 是 H1、`H1` 可解析… |
| `loop/llm.test.mjs` | `l4-coldstart: assertNoHumanCoords 也绿` |
| `loop/partial_apply.test.mjs` | P1 P4 P4c P5 P7 P13 P14 S5（7 个） |
| `loop/prompt_belt_visibility.test.mjs` | A（正例 B34） |
| `loop/prompt_capacity.test.mjs` | D1 插入 CAPACITY 不减少 belts_shown |
| `loop/prompt_diag_hint.test.mjs` | H7 端到端 rebind hint |
| `loop/semantic.test.mjs` | T3 T4 T7 T8 T11 |
| `loop/structural.test.mjs` | T4 可复现、T8 subject 形态 |
| `loop/slot_role_unique.test.mjs` | stacker 两路、hub 同名入口 |
| `loop/tohub_machine.test.mjs` | E. 回归：字符数没有变差 |
| `agent/loop.test.mjs` | plan 行记了成功 |
| `agent/loop_pipeline.test.mjs` | provenance 两条 |

主线程试过的那 18 个几乎都在这张表里（差 A2/E/E2 —— 它们在我的基线上本来就是红的，
所以不体现在「新增」里，但 uid 编号下仍然红）。

### 1.3 这 20 个新增失败的**三种成因**（必须分开，因为修法不同）

**(甲) 名字变长 → 挤掉带子名额（真·预算问题，5 个）**
`B10003` 比 `B7` 长 2~3 字符，而 prompt 预算**已经饱和**
（`.findings/PROMPT-BUDGET-SATURATED.md`：L12 余量 −72 字符）。实测 L4 的
`prompt.user.length`：名次 4706 → uid **4950**（+244）。于是：
- `E. 回归：字符数没有变差`：4950 > 4710 上限，红。
- `D1 belts_shown`：tok=2800 时 12 → 8，红。
这一类**改测试也修不掉** —— 是模型真的少看见 4 条带子。

**(乙) 正则/格式写死 `{1,3}` 位（3 处生产代码 + 2 处测试，5 个）**
```
src/agent/loop/prompt.mjs:649        /^[A-Z]{1,2}\d{1,3}$/      ← normalizeHandles 兜底
src/agent/loop.mjs:3268              /^[A-Z]{1,2}\d{1,3}$/      ← summarizeCalls 收集 refs
src/agent/loop/coords.mjs            （import HANDLE_RE，跟着改即可）
src/agent/loop/semantic.test.mjs:385 /^[A-Z]{1,2}\d{1,3}$/
src/agent/loop/structural.test.mjs:383 /^[A-Z]{1,2}\d{1,3}$/
```
前两处**不报错、只静默少收集**（典型的 `computed-but-never-delivered`）——
uid 编号下 `B10003` 会被这两条正则判成「不是句柄」，于是 LAST ROUND 的动作摘要
少掉引用、`normalizeHandles` 的兜底路径吞掉整张表。这类**最危险**，
因为测试可能是绿的。

**(丙) 夹具把旧句柄名写死（剩余 10 个）**
`B34`/`B83`/`B2`/`B81`/`H1`/`B90`/`B133` 之类。红队已逐条给出旧名→新名映射。

### 1.4 有没有办法不改测试也能修？

**有，而且这是本题的答案。** 三段论证：

1. 20 个新增失败里，**只有 (丙) 10 个**是因为「名字变了」。
   (甲) 是长度，(乙) 是正则 —— 都不是「名字本身变了」造成的。
2. 所以只要**名字保持与今天一模一样**（同一份 obs 建出同一张表），(甲)(乙)(丙) **全部消失**。
3. 稳定性只需要在「世界变了」的**跨调用**场景里成立。而「同一份 obs ⇒ 同一张表」
   与「世界变了名字不变」**不矛盾** —— 前者约束「同样的输入」，后者约束「不同的输入，
   但存活部分的输出相同」。一个**可选的**命名字典同时满足两者。

> 这正是我这一轮的实测结论：默认关闭命名字典时，`src/agent/loop/` 里 **0 新增失败**。

### 1.5 历史日志/报告的影响面

这不是「改了测试」的问题，是**人读历史**的问题：

| 对象 | 量 | 影响 |
|---|---|---|
| `research/ai-plan/runs/*/timeline.log` | 577 份，其中 **556 份**含句柄名 | 若名字规则变，历史日志里的 `B106` 与今天 prompt 里的 `B106` 不再指同一实体 |
| `.findings/*.md`（60 份调查报告） | 大量 `B90`/`B34`/`C4` 引用 | 同上，且这些是**结论性**文档 |
| `attempts.json`（跨 run 记忆） | 按 goal 分组，键是动作名不是句柄 | **不受影响** |

**关键：`fingerprintOf` 用 `subject.handle` 做失败指纹**（`loop.mjs:306-320`）。
所以编号规则一变，**同一个错误的历史指纹全部失效** —— 「同一错误不重试第三次」的防线
会从零开始重建。这是任何「让名字变化」的方案（A 和 C）的**隐藏代价**，
也是我坚持「默认名字不变」的第二个理由。

---

## 2. 三个方案 + 我的选择

### 方案 A：编号直接用 uid（`B10003`）

- **优点**：绝对稳定；改动 3 行。
- **代价（实测，不是推测）**：**20 个新增失败**。其中 5 个是**预算真的变差**
  （prompt +244 字符，belts_shown 12→8），改测试也修不掉 —— 是模型少看见 4 条带子。
  另有 2 处生产正则静默失效。历史指纹清空。
- **不选**。

### 方案 B：名次编号 + 跨轮持久化映射

原任务书担心的是「引入状态会让『同一份 obs ⇒ 同一个句柄表』失效」。
**这个担心是对的，但可以精确规避**：

> 把命名字典做成 **可选第三参**（`buildHandles(obs, items, naming)`），
> `naming === undefined` 时查「这份 obs 有没有被绑定过上下文」，没有就**退回名次编号**。
> 于是：
> - 单元测试、`coords.mjs` 的复核、任何不传 `naming` 的调用 ⇒ **与今天逐字节相同**；
> - loop 的整次 run 持有一个 `st.naming` ⇒ 跨轮稳定。

这不是「buildHandles 变成了有状态的函数」，而是「它接受一个可选的持久命名上下文」。
纯函数性质在默认路径上完整保留。

**实测（`.tmp-handle/final` + `.tmp-handle/run`）**：

```
BASELINE fail 29   PATCHED fail 24
NEWLY BROKEN 0     FIXED 5
```

修好的 5 个正是真 bug 的投影：
`rollback.e2e` 的 E4 / E6 / E7 / E9 / E11（连续破坏 ⇒ 真撤销 ⇒ reverted ⇒ WORLD_REVERTED 标记）。
**E9 是最硬的证据**：它关掉了 ROLLBACK，`179 !== 177` 量的是「第二轮根本没执行」——
名字一稳，第二轮就能指回同一批带子，脚本正常执行。

稳定性实测（`.tmp-handle/verify-stable.mjs`，删 3 条低 uid 带子）：

```
默认（名次编号）        存活 178，漂移 160（89.9%）
带命名上下文            存活 178，漂移 0
```

而且名字**不变长**：L4 的 `prompt.user.length` 4743（默认 4706，+37 而非 +244），
`belts_shown` 保持 12。因为分配器按前缀连续发号（hub 仍是 `H1`，最高到 `B164`），
不是把 5 位 uid 印上去。

### 方案 C：保持名次，但测试与夹具改成「按坐标/uid 查句柄」

- `65ba014` 声称这么做了，实际只改了 8 个文件，剩 7 个没改 —— 红队已指出。
- 它是**无限后退**的工程债：每加一个用真实夹具的测试，就得记着「别写死名字」。
  57 个测试文件、1362 处字面量就是这笔债的规模。
- 更致命：它**只修测试，不修生产**。而 §1.5 说 `fingerprintOf` 用的是句柄名，
  C 方案下跨轮仍然漂移，只是测试不再指责它。
- **不选为主方案**；但它应当作为**长期纪律**（新测试用坐标/uid 定位）。

---

## 3. 我做了什么（patch 已产出）

**`.tmp-handle/migration.patch`** —— 183 行 diff（3 个文件，+105/−7）。
**注意：主线程已在 2026-11-30 09:15 把这个 patch 落进工作区** ——
落盘后的 `handles.mjs` / `loop.mjs` / `handles.test.mjs` 与生成 patch 时的版本逐字节相同，
所以 `git apply --check` 现在会报「已应用」（不是坏掉了）。
落盘后实测：`handles.test.mjs` **89/0**、`rollback.e2e.test.mjs` **11/11 全绿**。
`.tmp-handle/migration.patch` 保留作为「改了什么」的存档（工作区已含同样的改动）。

### 3.1 `src/agent/loop/handles.mjs`（核心，~45 行）

```js
const NAMING_OF_OBS = new WeakMap();                  // obs → 命名上下文
export function bindNaming(obs, ctx) { … }            // loop 每轮轮首调用一次

export function buildHandles(obs, items = null, naming) {
    const bound = (naming === undefined && obs && typeof obs === "object")
        ? NAMING_OF_OBS.get(obs) : undefined;
    const ctx = (naming && typeof naming === "object") ? naming
        : (bound && typeof bound === "object" ? bound : null);
    …
    for (const e of ents) {
        const p = prefixOf(e.type);
        let handle;
        if (ctx) {
            const prev = ctx.byUid.get(e.uid);
            if (typeof prev === "string" && prev[0] === p) handle = prev;  // 存活 ⇒ 沿用
            else {
                ctx.next[p] = (ctx.next[p] || 0) + 1;
                handle = `${p}${ctx.next[p]}`;                            // 新实体 ⇒ 新号
                ctx.byUid.set(e.uid, handle);
            }
        } else {
            counts[p] = (counts[p] || 0) + 1;
            handle = `${p}${counts[p]}`;                                  // 旧行为，一字未动
        }
```

**WeakMap 那一层是关键**：`coords.mjs` 有 3 处从**同一个 obs 对象**重新 `buildHandles(obs)`
（`assertProvenance` / `regionOfTag` / `path_of` 重算）。若它们拿不到同一套编号，
tag 里的句柄在复核时解析到别的实体 —— 那会引入**新的**跨轮不稳定。
入参 `naming` 为 `undefined` 时按 obs 查绑定，保证「同一轮同一份 obs ⇒ 同一套编号」。

### 3.2 `src/agent/loop.mjs`（接线，9 行）

- `st.naming = {}`（整次 run 一份）
- 3 处 `st.handles = buildHandles(...)` 前各加一行 `bindNaming(obs, st.naming)`，
  并传第三参。

### 3.3 `src/agent/loop/handles.test.mjs`（守卫，+55 行）

补上红队指出的缺口：**旧稳定性测试只测了「加」（加法不改变名次 ⇒ 恒真）**。
新增：
- 「删 3 条带子后存活实体句柄不变」—— 带命名上下文时 **0 漂移**；
- **对照**：「不带命名上下文时删除必然漂移」—— 实测 **157 个**。
  这条把上面那条钉死为「非恒真」：若有人把 naming 改回「总是名次」上面会红；
  若有人把 naming 改成「默认就持久化」，对照会红（纯函数被破坏）。

---

## 4. 我**没有**顺手做、但迁移时必须一起看的三处

这三处是**独立的存量 bug**，不是我引入的，但会让「迁移后看起来还是不对」：

1. **`semantic.mjs:2754` 按句柄名做字典序排序**：
   ```js
   hub_inlets.slice().sort((a,b) => a.handle < b.handle ? -1 : …)
   ```
   在「名次编号」下 `B2 < B10` 是对的（都短），但一旦名字变长（例如 `B164`），
   `B164 < B2` 在字典序下为真 —— 排序不再是数值序。
   实测：offset 编号下 `semantic.test` 的 T9「句柄重编号后结论不变」就是**因为这一行**红的
   （诊断顺序变了）。**建议改成按 uid 排**（uid 是身份，句柄只是它的投影）。
2. **`prompt.mjs:649` 与 `loop.mjs:3268` 的 `{1,3}` 正则**（见 §1.3 乙）。
   任何放宽编号位数的方案都必须同步改这两处，且它们**不报错**。
3. **`Gates`/`verify` 侧对 `B2` 形态的假设**：`structural.test.mjs:383` 与
   `semantic.test.mjs:385` 的 `{1,3}` 是测试内联副本 —— 迁移时应改为 `import { HANDLE_RE }`，
   否则又是「两份真值」。

---

## 5. 如果主线程决定「这一轮不做」

那就只落地 **§3.3 的守卫**（不动 `handles.mjs` 的编号规则）：
把稳定性测试从「只测加」扩到「加 + 删 + 对照」。这是**最小改善**，
它不会让任何一个测试变绿，但会让下一个人**第一次**在 CI 里看到「删一条 ⇒ 159 个名字换人」
这个数字，而不是靠 `.tmp-28/p16.mjs` 这种一次性脚本。

我的判断是：**应当做 §3 的完整 patch**。理由是它满足三个硬条件：

| 条件 | 实测 |
|---|---|
| 0 新增失败 | ✅ 29 → 24，NEWLY BROKEN **0** |
| 修掉真 bug | ✅ 5/6（E4 E6 E7 E9 E11） |
| 名字不变长、不挤带子 | ✅ prompt +37 字符（非 +244），belts_shown 12 |

---

## 6. counterEvidence：迁移之后有没有可能引入**新的**跨轮不稳定？

**有四个真实风险，其中两个我已在 patch 里堵住，两个必须写进交接。**

### ✅ 已堵住 1：`coords.mjs` 从同一份 obs 重建表

`assertProvenance` / `regionOfTag` / path 重算各有一处 `buildHandles(obs)`，
都是**同一个 obs 对象**。原来它们必然拿到「名次表」；迁移后若拿不到命名上下文，
tag 里的 `computed:bbox_of[B105]` 在复核时会解析到**漂移后的**实体 ⇒
「落地时对、复核时错」的静默失败。
→ 用 `NAMING_OF_OBS` WeakMap 按 obs 绑定解决（`bindNaming`）。实测 `loop/` 0 新增失败。

### ⚠️ 已堵住但仍需注意 2：撤销会**回退世界**，句柄字典不回退

`loop.mjs:3856` 撤销后重读世界、重建句柄表。字典里保留着**被删实体的旧名字**
（`ctx.byUid` 只增不删）。这是**故意的**：若将来游戏把同一 uid 还回来（restore），
它会拿回原名。但若某个 uid **永不复用**（实测 573 个 run 全部如此，最低 uid 恒 10000），
`ctx.byUid` 会随 run 增长。一个 run 最多几千实体，内存可忽略；但**不要**把它落盘成
跨 run 的持久文件 —— 那才真的会破坏确定性。

### ⚠️ 未堵住 3：命名上下文**不能**跨 run

`st.naming` 必须在每次 `runLoop` 新建（patch 里是 `const st = { naming: {} }`）。
若有人把它提到模块级、或写进 `attempts.json`，那么「同一份 obs 两次独立 run ⇒
同一张表」就破了，`transcript_sha` 与失败指纹一起失效。
**这是方案 B 的唯一真实代价，必须在代码注释里写死「per-run，不落盘」**
（patch 已在 `st.naming` 上方写了）。

### ⚠️ 未堵住 4：分配顺序 = 排序顺序，而排序是**按 uid**

新实体拿 `next[p]++` 的顺序由 `ents`（按 uid 升序）决定。两个新实体的 uid 顺序
若与「世界里的创建顺序」不同，名字会与直觉不符 —— 但这**不影响稳定性**
（名字一旦分配就钉住）。真正的坑是：若将来把 `cmpEntity` 改成不是 uid 序，
新实体的编号顺序会变，**已有实体仍稳定**，但新增部分的编号不再可预测。
所以 §4 第 1 条（`semantic.mjs` 的字典序排序）**必须一起改**，否则诊断顺序会抖。

### 还有一条：`describeEntity` 的 `cachedTable` 缓存（已在 patch 里堵住）

`cachedTable(obs, items)` 用 `WeakMap` 按 obs 缓存 `buildHandles(obs, items)`。
如果它先于 `bindNaming` 被调用（例如某个测试直接 `describeWorld(obs)`），
它会缓存**名次表**；之后 loop 再 `bindNaming` 就晚了 —— 同一份 obs 会有两张表。

`bindNaming` 里已加 `TABLE_CACHE.delete(obs)`：绑定新上下文时把该 obs 的旧缓存清掉。
当前生产路径上 `describeEntity` 都从 `buildHandles` 内部带着显式 `table` 调用
（`handles.mjs:211`），不经过 `cachedTable`，所以**今天本来不咬人**；
但迁移后「同一份 obs 两张表」是会静默复发的形态，一行删除比「记得按绑定分桶」可靠。
