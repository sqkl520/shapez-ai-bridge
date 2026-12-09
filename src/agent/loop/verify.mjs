/**
 * verify.mjs — loop 的**裁决层**：把「一次 tx 的结果」与「两个世界快照」变成可机器判定的结论。
 *
 * 唯一真值：`research/ai-plan/PHASE2-CONTRACT-V2.md` §2.1 / §2.2 / §2.4。
 * 本文件与 v1 契约的五处差异**全部来自红队实测**，每一处都在代码里写死原因：
 *
 *   1. `tx.verify` **只在 `rolled_back===true` 时非 null**（bridge:3361-3362）。
 *      成功路径读 `tx.verify.uid_set_equal` 会 TypeError —— 所以 `applyVerdict` 只在回滚分支读它。
 *   2. `tx.results[i]` 只有 `{index, op, ok, uid, applied}`（bridge:3402-3406）：
 *      **没有 `mismatch`，也没有 `actual`**。所以 `GAME_COERCED`（游戏把 rv 改了）
 *      不在 apply 阶段判，交给 L1 的 `wrong_rv` / `wrong_code`（比较依据是世界，不是 op 返回值）。
 *      pending 桥接只用真实存在的 `results[i].uid`。
 *   3. `L4-behavior` 的 evidence **没有 `produced_delta`**（f619cca 故意删掉：跨窗口相减无意义）。
 *      增量只能读 `goal_delivered_delta`（hub 累计计数）或 `delivered_in_window_after`（同一窗口求和）。
 *      `goal_delivered_*` 为 null ⇒ 判红：读不到权威计数时**不许假设它涨了**。
 *   4. `report.uidDiff` 不存在 —— 必须由 `undeclaredDestruction()` 用两份 obs 自己算（v2 §2.4）。
 *   5. `verifyRuntime().ok` 是 `checks.every(c => c.ok || c.skipped)`（verify_runtime.mjs:919）——
 *      **skipped 会被当成绿**。所以 `strictVerdict` 是独立判据，不能拿 `report.ok` 当成功。
 *
 * 本文件不写世界、不发 tx：它只读 reader 并把读到的结果裁决掉。
 */

import { verifyRuntime, slotsOf, beltRvOf } from "../verify_runtime.mjs";
import { DIRV, beltExit, beltEntry } from "../../ai/belt-rules.mjs";
/* 「改前/改后各自把货送到哪」只借 topology 的**跑链**实现（`runEnd` / `accepts` /
   `exitCellOf` / `exitDirOf` / `indexOf`），不在本文件再写一套几何 ——
   同一个问题两份实现，这个仓库已经因此出过三次事故（见 `topology.mjs` 文件头）。 */
import { indexOf, runEnd, accepts, exitCellOf, exitDirOf } from "./topology.mjs";
import { worldHealth, healthDelta, classifyNetEffect } from "./health.mjs";

const isInt = n => typeof n === "number" && Number.isInteger(n);
const K = c => `${c[0]},${c[1]}`;
const BELT_KINDS = new Set(["belt", "underground_belt"]);

/* ══════════════════════════ obs 归一化与哈希 ══════════════════════════ */

function unwrapObs(obs) {
    if (obs && typeof obs === "object" && !Array.isArray(obs.entities)
        && obs.result && Array.isArray(obs.result.entities)) return obs.result;
    return obs && typeof obs === "object" ? obs : {};
}

/**
 * 世界里 uid 集合的稳定哈希。
 *
 * 用途只有一个：在 transcript / evidence 里留一个「两份 obs 是不是同一个世界」的指纹。
 * **它不是判据** —— 判据必须是 `undeclaredDestruction()` 给出的具体 uid 列表
 * （哈希变了但说不清是谁消失了，对修复毫无用处）。这里用 FNV-1a 64（零依赖、足够区分），
 * 而不是 sha256：本文件要能在浏览器/受限环境里无 import 跑，且这个值只做对账。
 */
export function worldUidSetHash(obs) {
    const o = unwrapObs(obs);
    const uids = (o.entities || []).map(e => e && e.uid).filter(v => isInt(v)).sort((a, b) => a - b);
    let h = 0xcbf29ce484222325n;
    const prime = 0x100000001b3n;
    for (const uid of uids) {
        for (const ch of `${uid},`) {
            h ^= BigInt(ch.charCodeAt(0));
            h = (h * prime) & 0xffffffffffffffffn;
        }
    }
    return `fnv1a64:${h.toString(16).padStart(16, "0")}:n=${uids.length}`;
}

/* ══════════════════════════ v2 §2.4：未声明的销毁 ══════════════════════════ */

/**
 * before 里有、after 里没有、且**不在计划声明的 destroys 里**的 uid。
 * 非空 ⇒ 硬停（不是「继续修」）：有人删了我们没打算删的东西。
 *
 * 注意 v2 §2.4 的两条边界：
 *   · `declaredDestroys` 必须是**计划**声明的（planToTxOps 的 `destroys`），不是 tx 的 diff；
 *   · live 的 obs 可能是 region 过滤 / max_entities 截断的 —— 调用方必须保证两份 obs 的取数口径
 *     相同（verifyRound 用同一组 params 读两次），否则差集里会出现假消失。
 *     这也是为什么本函数只返回 uid 列表而不返回「结论」：调用方能看见具体是谁。
 *
 * @param {object} beforeObs
 * @param {object} afterObs
 * @param {number[]} declaredDestroys
 * @returns {number[]}
 */
export function undeclaredDestruction(beforeObs, afterObs, declaredDestroys) {
    const b = unwrapObs(beforeObs), a = unwrapObs(afterObs);
    const before = new Set((b.entities || []).map(e => e && e.uid).filter(v => isInt(v)));
    const after = new Set((a.entities || []).map(e => e && e.uid).filter(v => isInt(v)));
    const declared = new Set((Array.isArray(declaredDestroys) ? declaredDestroys : []).filter(v => isInt(v)));
    const out = [];
    for (const uid of before) {
        if (after.has(uid)) continue;
        if (declared.has(uid)) continue;
        out.push(uid);
    }
    return out.sort((x, y) => x - y);
}

/* ═══════════════ 被游戏静默重算方向的带子（邻居重算） ═══════════════ */

/**
 * 找出「两份 obs 之间朝向变了、但**没有任何 op 声明要改**」的带子。
 *
 * ## 为什么需要它（2026-11-24，接 `ROOTCAUSE-COLOR-SLOT-2026-11-23.md`）
 *
 * 游戏把 `BeltSystem.updateSurroundingBeltPlacement` 挂在 `entityAdded` /
 * `entityDestroyed` 上（`systems/belt.js:59-64`）：一次 `insert_machine` /
 * `place` / `delete` 落地时，它会把这栋建筑**周围一圈**的带子按邻居重算
 * `rotation` 与 `rotationVariant`，并**覆写 `code`**（`systems/belt.js:117-212`）。
 *
 * 实测事故（2026-11-15 12:14:35，`r-20261115121125-264d` r3）：
 * 一次「放垃圾桶」只声明 `destroys:[15021] + placements:1`，
 * 但游戏顺手把
 *
 *   belt#14953@(-3,-7)  rv 2 → 0   （左→下转角 变成 左→右直带）
 *   belt#15019@(-2,-7)  r 180 → 90
 *
 * 掰断了 painter 唯一的颜料供料线；5 分钟后全图产出归零。
 * **这两格改向没有出现在任何 op、任何 warning、任何 diff 里** ——
 * 旧版的 `tx.diff` 只报 `added`/`removed`，模型和人都看不见。
 *
 * ## 为什么在 loop 侧算，而不是在 mod 侧报
 *
 * `tx` 返回里其实能算出来（`snapshotWorld` / `diffSnapshots` 已有 `modified` uid 列表），
 * 但那需要**改 mod → 重新 patch 游戏 → 真机验证**；而这一步的判据是纯数据：
 * loop 每轮本来就有 `beforeObs` 与 `afterObs` 两份同口径的世界，
 * 两份一减就知道谁被改了。所以这里用 obs 差集，**不改 mod、可离线验**。
 *
 * 判据刻意窄：只看**两份 obs 都在**的带子（`added`/`removed` 归 diff 管），
 * 且 `(r, rv)` 任一变化。`code` 不单独看 —— 它由 `rv` 决定（`code = 1 + rv`），
 * 多看一遍只会重复计数。
 *
 * @param {object} beforeObs
 * @param {object} afterObs
 * @param {object} [opts]
 * @param {Array<number>} [opts.declaredDestroys] 计划声明要删的 uid（它们不在 afterObs，天然被排除）
 * @param {object} [opts.handleTable] 可选：afterObs 的句柄表（`buildHandles`），用于给模型认得出的名字
 * @param {number} [opts.limit=8] 进 prompt 的条数上限（后果只对这些条算）
 * @param {number} [opts.consequenceLimit=2000] 参与「后果计算 + 排序」的候选上限，见下方 ★
 * @returns {{count:number, items:Array<{uid:number, handle:string|null, x:number, y:number,
 *            before:{r:number|null, rv:number|null}, after:{r:number|null, rv:number|null},
 *            entry:{before:string|null, after:string|null}, exit:{before:string|null, after:string|null},
 *            consequence:{before:object|null, after:object|null,
 *                         impact:"broke_feed"|"restored_feed"|"no_change"|"unknown"}}>,
 *            truncated:boolean, consequencesCapped?:boolean}}
 */
export function reorientedBelts(beforeObs, afterObs, opts = {}) {
    const b = unwrapObs(beforeObs), a = unwrapObs(afterObs);
    const beforeList = Array.isArray(b.entities) ? b.entities : [];
    const afterList = Array.isArray(a.entities) ? a.entities : [];
    const beforeByUid = new Map();
    for (const e of beforeList) {
        if (e && isInt(e.uid)) beforeByUid.set(e.uid, e);
    }
    const wanted = new Set(Array.isArray(opts.declaredDestroys) ? opts.declaredDestroys.filter(isInt) : []);
    const handleTable = opts.handleTable || null;
    const LIMIT = 8;

    const rvOf = e => beltRvOf(e);
    const items = [];
    for (const e of afterList) {
        if (!e || !isInt(e.uid)) continue;
        if (!BELT_KINDS.has(e.type)) continue;
        /* 计划自己声明要删的：即便它又出现在 after 里（uid 复用之类），也不算静默改向 */
        if (wanted.has(e.uid)) continue;
        const before = beforeByUid.get(e.uid);
        if (!before) continue;                       // 新放的带子 = added，不是「被改」
        const rBefore = isInt(before.r) ? before.r : null;
        const rAfter = isInt(e.r) ? e.r : null;
        const rvBefore = rvOf(before);
        const rvAfter = rvOf(e);
        const sameR = rBefore === rAfter;
        const sameRv = rvBefore === rvAfter;
        if (sameR && sameRv) continue;               // 朝向没动 —— 这才是「静默」

        /* 入口/出口方向：让模型读得懂「从哪进、往哪出」，而不只是两个数字。
           任一 r/rv 缺失时退成 null（不猜）。 */
        const dirOf = (r, rv, which) => {
            if (r === null || rv === null || ![0, 1, 2].includes(rv)) return null;
            try { return which === "entry" ? beltEntry(rv, r) : beltExit(rv, r); } catch { return null; }
        };
        const handle = handleTable && handleTable.byUid ? (handleTable.byUid.get(e.uid) || null) : null;
        items.push({
            uid: e.uid,
            handle,
            x: isInt(e.x) ? e.x : null,
            y: isInt(e.y) ? e.y : null,
            before: { r: rBefore, rv: rvBefore },
            after: { r: rAfter, rv: rvAfter },
            entry: { before: dirOf(rBefore, rvBefore, "entry"), after: dirOf(rAfter, rvAfter, "entry") },
            exit: { before: dirOf(rBefore, rvBefore, "exit"), after: dirOf(rAfter, rvAfter, "exit") },
        });
    }
    items.sort((p, q) => p.uid - q.uid);
    /* ★ 后果只对**真要送出去的那几条**算，而且排序必须发生在截断之前（T1，2026-11-25）★
     *
     * 判据全在 obs 里：一条带子的出口是哪一格、那一格通向哪里、改前改后各是什么。
     * 模型 2026-11-25 实验里的驳回理由逐字是
     *   "The rewritten belts are not identified as feeding a machine"
     * —— 它说对了：旧版只产 `r/rv` 增量，**整份 prompt 里没有任何一个字段**能回答
     * 「这条带子改前喂谁、改后还喂不喂」。
     *
     * ## 为什么排序在 slice 之前（红队实测的必修项）
     *
     * 旧设计先 `slice(0, LIMIT)` 再算后果：`items` 按 uid 升序，于是「uid 排第 9 位的
     * 那条真断了供给的带子」会被**静默丢掉**，而渲染侧的领头句还说 `no feed lost`。
     * 实测（6190 快照，8 条低 uid 的 no_change 打底 + uid 17648 真 broke_feed 当受害者）：
     * 受害者被丢，S5 里三条全是 no_change。这是本项目最高频的
     * `computed-but-never-delivered` 家族。所以：先算后果 → 按影响排序 → 再截断。
     *
     * ## 代价（本机实测，c6c7 快照 749 实体 / 699 条带子，median of 9 × 3 轮）
     *
     *   · 没改向（`count===0`）⇒ **0.11 ms**：连索引都不建，等于没加东西；
     *   · 真实一轮的量级（8 条改向）⇒ **3.9 ms**，其中大头是两次 `indexOf`（各 ~1.7 ms），
     *     走链本身 8×2 次只有 0.33 ms；
     *   · 病态极端（699 条**全部**改向）⇒ **39 ms**。
     *
     * 对照：同一个 `verifyRound` 里已有的 `worldHealth` 单次 **68 ms**、调两次。
     * 所以这一层贵不过它一个数量级以内，而它只在真有改向时付。
     * 为了不让 5 万条带子全改向的世界（≈ 数秒）把一轮卡死，`consequenceLimit`
     * 是显式的**安全阀**：越过它的条目 `consequence:null`（= 未知）并把
     * `consequencesCapped:true` 报出去 —— 不静默冒充「没断供」。
     */
    const LIMIT_N = isInt(opts.limit) && opts.limit > 0 ? opts.limit : LIMIT;
    const CAP = isInt(opts.consequenceLimit) && opts.consequenceLimit > 0 ? opts.consequenceLimit : 2000;
    let consequencesCapped = false;
    if (items.length) {
        let beforeIdx = null, afterIdx = null;
        const idxFor = which => {
            if (which === "before") {
                if (beforeIdx === null) beforeIdx = indexOf(b);
                return beforeIdx;
            }
            if (afterIdx === null) afterIdx = indexOf(a);
            return afterIdx;
        };
        for (let i = 0; i < items.length; i++) {
            const it = items[i];
            if (i >= CAP) { consequencesCapped = true; it.consequence = null; continue; }
            /* ★ before 侧必须用**before 里那一格**，不是 item 上的 x/y ★
             *
             * item 的 `x`/`y` 取自 after 实体（它就是「现在在哪」）。正常情况两边的格子相同
             * （改朝向不会移动实体），但**没有东西保证这一点**：一条带子被搬走又改向时，
             * 用 after 的格子去跑 before 的链会从一个错误起点出发，算出一条不存在的供给。
             * 这条函数只判「朝向变了」，没排除「顺带挪了位置」，所以必须逐侧取各自的坐标。
             * 不改 item 的既有字段（调用方与 prompt 都在读 `x`/`y`），用局部表带过去。 */
            const be = beforeByUid.get(it.uid);
            const bx = be && isInt(be.x) ? be.x : it.x;
            const by2 = be && isInt(be.y) ? be.y : it.y;
            const before = consequenceOf(idxFor("before"), handleTable, bx, by2, it.exit.before);
            const after = consequenceOf(idxFor("after"), handleTable, it.x, it.y, it.exit.after);
            it.consequence = { before, after, impact: impactOf(before, after) };
        }
        /* 排序与 `prompt.mjs#rank` **同一口径**：broke_feed → unknown → restored_feed → 其余。
         *
         * 两边必须一致，否则这里的截断会先把「算不出来」挤掉、而渲染侧还在按
         * 另一套优先级说「no feed lost」。`unknown` 排在 `restored_feed` 前面是刻意的：
         * 算不出来的那条是唯一可能藏着事故的条目，而 `restored_feed` 已经被证明是改善。
         * 没有 consequence（被安全阀截掉的）排最后 —— 它确实是未知，
         * 但排序只决定名字出现的次序，不改变事实。 */
        const rank = it => {
            const k = it.consequence && it.consequence.impact;
            if (k === "broke_feed") return 0;
            if (k === "unknown") return 1;
            if (k === "restored_feed") return 2;
            return 3;
        };
        items.sort((p, q) => rank(p) - rank(q) || p.uid - q.uid);
    }
    const kept = items.slice(0, LIMIT_N);
    const out = { count: items.length, items: kept, truncated: items.length > LIMIT_N };
    /* 只在真发生截断时出现 —— 不往正常路径上加字段（调用方按字段存在与否判读）。 */
    if (consequencesCapped) out.consequencesCapped = true;
    return out;
}

/**
 * 一条带子的出口**通到哪里**（纯读 obs，不改任何输入）。
 *
 * @param {object} idx          `indexOf(obs)`（footprint 级索引）
 * @param {object|null} handleTable 用于把终点渲染成模型认得出的名字（C4 / T20 / H1）
 * @param {number|null} x @param {number|null} y 带子自身格
 * @param {string|null} exitDir 该带子**在这一份 obs 里**的出口方位（由 r/rv 算好传进来）
 * @returns {{kind:"machine"|"trash"|"belt"|"empty"|"cycle"|"unknown",
 *            handle:string|null, uid:number|null, hops:number, accepted:boolean|null}|null}
 *   `null` = 这一侧算不出来（方向缺失 / 索引坏了）—— **不猜**，渲染侧退回旧口径。
 */
function consequenceOf(idx, handleTable, x, y, exitDir) {
    if (!idx || !isInt(x) || !isInt(y)) return null;
    if (typeof exitDir !== "string" || !DIRV[exitDir]) return null;
    /* 出口**外面那一格**，以及货进入它时的行进方向（= 出口方位）。 */
    const cell = [x + DIRV[exitDir][0], y + DIRV[exitDir][1]];
    let end = null;
    try { end = runEnd(idx, cell, exitDir); } catch { return null; }
    if (!end || typeof end.kind !== "string") return null;
    let raw = end.kind;
    let by = isInt(end.by) ? end.by : null;
    let accepted = typeof end.accepted === "boolean" ? end.accepted : null;
    /* ★ `runEnd` 的 "empty" 会漏掉「槽位本体格」——必须补一次 `accepts()` ★
     *
     * `runEnd` 在 `at(cur)` 为 null 时**直接** return `stop("empty", …)`（topology.mjs:295），
     * 从不调用 `accepts()`；而 `accepts()` 的空格分支会扫四邻机器，认出「这一格是
     * 某台机器的输入槽本体」（topology.mjs:205-236 的 `viaSlotBody`）。
     *
     * 红队实测（6190 快照，722 条带子）：**15 条**真实供给被这一处漏成 `empty`，
     * 渲染成 `dead-ends`，其中 uid 17585@(29,-51) 的终点正是 mixer 17319 的 color 槽本体
     * （`accepts` = `{ok:true, kind:"mixer", by:17319, viaSlotBody:true}`）。
     * 也就是说：新字段不能只照抄 runEnd，必须把本模块借用的那份几何**用完整**。
     * 补法：沿 `end.belts` 走到最后一条带子的出口格/出口方位，在那里再问一次 `accepts()`。 */
    if (raw === "empty") {
        const t = terminalOf(idx, end, cell, exitDir);
        if (t) {
            let acc = null;
            try { acc = accepts(idx, t.cell, t.dir); } catch { acc = null; }
            /* `acc.kind === "belt"` 不会出现在这里（`at(t.cell)` 为空才走到这条分支），
               但防御性保留：只有 viaSlotBody 的机器才升级成 machine。 */
            if (acc && acc.ok && acc.kind !== "belt" && acc.kind !== "tunnel_sender"
                && acc.kind !== "tunnel_receiver") {
                raw = acc.kind;
                by = isInt(acc.by) ? acc.by : by;
                accepted = true;
            }
        }
    }
    /* `runEnd` 的 kind 是**实体类型名** + 三个哨兵（empty / cycle / truncated）。
       归并成 6 类：hub 与所有机器并成 "machine"（身份由 handle 带，H1 一看就是 hub），
       隧道 receiver 并成 "belt"（它是一条线的另一头，不是机器）。
       cycle / unknown 必须单列 —— 把环判成空格是**撒谎**，而撒谎比缺数据更糟。 */
    let kind;
    if (raw === "empty") kind = "empty";
    else if (raw === "cycle") kind = "cycle";
    else if (raw === "truncated") kind = "unknown";
    else if (raw === "trash") kind = "trash";
    else if (raw === "underground_belt") kind = "belt";
    else kind = "machine";
    const handle = (by !== null && handleTable && handleTable.byUid)
        ? (handleTable.byUid.get(by) || null) : null;
    /* ★ `accepted` 只在**有意义**的 kind 上给值 ★
     *
     * `runEnd` 对 `truncated` 恒返回 `accepted:false` —— 那不是「它拒收」，
     * 是「没走到头，无从知道」。把它照抄进 `kind:"unknown"` 会让下游读到
     * 「机器拒收」这个**不存在**的事实（渲染侧会写 `hits X (no port)`）。
     * 同理 `empty` / `cycle` 没有接收方，`accepted:false` 也是噪音。
     * 所以：machine / belt / trash 保留原值，其余一律 `null`（= 算不出来）。 */
    const accOut = (kind === "machine" || kind === "belt" || kind === "trash")
        ? accepted : null;
    return {
        kind, handle, uid: by,
        hops: Array.isArray(end.belts) ? end.belts.length : 0,
        accepted: accOut,
    };
}

/**
 * `runEnd` 停下来的那一格（以及进入它时的行进方向）。
 * 空链 ⇒ 就是起点那一格；否则沿 `end.belts` 的**最后一条**取它的出口格。
 * 取不到（实体索引坏了）返回 null —— 调用方据此**不猜**。
 */
function terminalOf(idx, end, firstCell, firstDir) {
    const belts = Array.isArray(end.belts) ? end.belts : [];
    if (!belts.length) return { cell: firstCell, dir: firstDir };
    for (let i = belts.length - 1; i >= 0; i--) {
        const lb = idx.byUid.get(belts[i]);
        if (!lb) continue;
        let d = null;
        try { d = exitDirOf(lb); } catch { d = null; }
        if (!d || !DIRV[d]) continue;
        return { cell: exitCellOf(lb), dir: d };
    }
    return null;
}

/** 「这一改有没有断掉供给」—— 渲染侧唯一需要的谓词。
 *  只有 **kind==="machine" 且 accepted===true** 才算「在喂」：
 *  进垃圾桶不是供给（那是销毁），机器拒收（accepted:false）也不是。 */
const feedsSomething = c => !!c && c.kind === "machine" && c.accepted === true;

/**
 * @returns {"broke_feed"|"restored_feed"|"no_change"|"unknown"}
 *   `unknown` 在三种情况下出现：有一侧算不出来（null）、有一侧是 `kind:"unknown"`
 *   （走链被 512 条上限截断）、或字段缺失。
 *
 * ★ 为什么 `kind:"unknown"` 必须单独短路（红队实测的必修项）★
 *
 * 旧设计只判 `feedsSomething(before) && !feedsSomething(after)`。而 `truncated`
 * 被映射成 `unknown` 之后 `feedsSomething(unknown)` 是 false，于是
 * 「改前喂着机器 + 改后走链被截断」会被判成 **broke_feed**，渲染成
 * 「a fed line is now a dead-end = you broke it」—— 对一条 513 格的长链，
 * 那句话是**纯捏造**（同一几何 100 格版本确实 still feeds）。一个专门为了
 * 「别再让模型猜」而加的补丁，不能自己开始断言。
 */
function impactOf(before, after) {
    if (!before || !after) return "unknown";
    if (before.kind === "unknown" || after.kind === "unknown") return "unknown";
    const b = feedsSomething(before), a = feedsSomething(after);
    if (b && !a) return "broke_feed";
    if (!b && a) return "restored_feed";
    return "no_change";
}

/* ══════════════════════════ v2 §2.2：apply 判据 ══════════════════════════ */

/**
 * 一次 tx 是否算「干净地落盘」。
 *
 * 三件检查（全部按 v2 §2.2 的真实字段写）：
 *   ① `dry_run` 必须 false（loop 从不传 dry_run；传了说明调用方接错线）；
 *   ② `ok && !rolled_back`，且 `applied === requestedOps`；
 *   ③ **只有回滚路径**才读 `tx.verify.uid_set_equal`；为 false 时 `hardStop:true`
 *      （回滚没洗干净 ⇒ 继续写会污染下一次尝试，必须停手而不是重试）。
 *   ④ 成功但 `diff.added`/`diff.removed` 全空 ⇒ `NO_WORLD_CHANGE`
 *      （本项目最常见的假绿入口：tx 说成功、世界没动）。
 *
 * ★ 绝不做的事 ★
 *   · 不读 `tx.verify` 当成功证据（成功时它是 null）；
 *   · 不读 `tx.results[i].mismatch`（不存在）；
 *   · 不把 `tx.net`（「本来会发生什么」）当成功。
 *
 * @param {object} tx
 * @param {{requestedOps:number}} opts
 * @returns {{ok:boolean, hardStop:boolean, why:string[]}}
 */
export function applyVerdict(tx, { requestedOps } = {}) {
    const why = [];
    if (!tx || typeof tx !== "object") {
        return { ok: false, hardStop: true, why: ["tx 返回缺失 —— 没有可裁决的事务结果（不是「成功」）"] };
    }
    if (tx.dry_run === true) why.push("tx.dry_run=true（loop 不该传 dry_run：dry_run 不改世界，不能当落盘成功）");
    if (tx.ok !== true) {
        why.push(`tx.ok=${JSON.stringify(tx.ok)}（${tx.aborted === true ? "aborted" : "未成功"}）`);
    }
    if (tx.rolled_back === true) {
        why.push("tx.rolled_back=true —— 世界已还原，这一轮等于零动作");
        /* ★ verify 只在回滚时非 null（bridge:3361-3362）。成功时读它会 TypeError。 ★ */
        if (tx.verify && tx.verify.uid_set_equal === false) {
            why.push("回滚后世界没洗干净（uid 集合不等）→ 硬停，继续写会污染下一次尝试");
            return { ok: false, hardStop: true, why };
        }
    }
    if (isInt(requestedOps) && tx.applied !== requestedOps) {
        why.push(`applied ${JSON.stringify(tx.applied)} ≠ requested ${requestedOps}`);
    }
    if (tx.rolled_back !== true && tx.diff && typeof tx.diff === "object") {
        const added = Array.isArray(tx.diff.added) ? tx.diff.added : [];
        const removed = Array.isArray(tx.diff.removed) ? tx.diff.removed : [];
        if (added.length === 0 && removed.length === 0) {
            why.push("NO_WORLD_CHANGE：tx 成功但世界没变（added/removed 全空）");
        }
    }
    return { ok: why.length === 0, hardStop: false, why };
}

/* ══════════════════════════ pending → 真 uid 的桥接 ══════════════════════════ */

/**
 * `pendingByOp[opIndex] = token` + `tx.results[]` → `{token: uid}`。
 *
 * v2 §2.3 的裁决：桥接**只能**用 `results[i].uid`（真实存在；place 返回 entity_uid 被 mod 归一成 uid）。
 * `results[i].mismatch` 不存在，所以这里既不能判断「游戏是否改了 rv」，也不假装判断。
 * 这点事后由 L1（`wrong_rv` / `wrong_code`）负责 —— 它比的是世界，比 op 返回值更可信。
 *
 * @param {object} tx
 * @param {Record<number,string>} pendingByOp
 * @returns {{uidMap:Record<string,number>, missing:string[], coerced:Array<{token:string,uid:number}>}}
 */
export function buildUidMap(tx, pendingByOp) {
    const uidMap = {};
    const missing = [];
    if (!tx || !Array.isArray(tx.results) || !pendingByOp) return { uidMap, missing, coerced: [] };
    for (const [idxStr, token] of Object.entries(pendingByOp)) {
        const idx = Number(idxStr);
        const r = tx.results.find(x => x && x.index === idx);
        if (!r || !isInt(r.uid)) { missing.push(token); continue; }
        uidMap[token] = r.uid;
    }
    /* `coerced` 字段**不是** mismatch：tx 里没有 mismatch。这里恒为空，
       保留它只是为了给调用方一个稳定的形状（读者看到空数组就该去 L1 找 wrong_rv）。 */
    return { uidMap, missing, coerced: [] };
}

/* ══════════════════════════ obs 内的连通性（不依赖 debug_items） ══════════════════════════ */

/**
 * 从一台实体出发，在 **obs**（不是 paths）里沿「输出槽 → 下一格」能到达的 uid 集合。
 *
 * 为什么需要它：L3 的 `checkFlow` 依赖 `debug_items.paths`，而 paths 是
 * **前 40 条 + 全局 pathCount**（mod 语义；>40 就永久 undecidable）。
 * 计划自己派生的 flows 里有一类 via:"chain"（输出落在既有带子链上），
 * 这类**不靠 paths 也能验**：照着带子的 (rv, r) 逐格走即可。本函数就是那一步。
 *
 * 走法与 planToTxOps.deriveFlows 的 ③ 同源（同一套 beltExit 规则），
 * 但这里是**独立实现**（验证器不借生成器的结论 —— 只借 belt-rules 的几何定义）。
 */
export function obsReach(fromUid, obs) {
    const o = unwrapObs(obs);
    const entities = (o.entities || []).filter(e => e && isInt(e.uid));
    const byUid = new Map(entities.map(e => [e.uid, e]));
    const byCell = new Map();
    for (const e of entities) {
        const w = footprintOf(e);
        for (const c of w) if (!byCell.has(K(c))) byCell.set(K(c), e);
    }
    const start = byUid.get(fromUid);
    const seen = new Set();
    const trail = [];
    if (!start) return { seen, trail, missing: true };

    /** 一个实体的「货从这里出去」的世界格（绝对坐标） */
    const nextCells = (e) => {
        if (e.type === "belt") {
            const rv = typeof e.rotation_variant === "number" ? e.rotation_variant : (e.code - 1);
            const dir = beltExit(rv, e.r || 0);
            return [[e.x + DIRV[dir][0], e.y + DIRV[dir][1]]];
        }
        if (e.type === "underground_belt") return [];      // 隧道语义不建模
        const s = slotsOf(e.type, e.variant, e.x, e.y, e.r || 0, beltRvOf(e));
        if (!s) return [];
        return s.outputs.map(out => [out.cell[0], out.cell[1]]);
    };

    let frontier = [start];
    for (let hop = 0; hop < 64 && frontier.length; hop++) {
        const next = [];
        for (const m of frontier) {
            for (const cell of nextCells(m)) {
                /* 带子链：一格一格走，直到撞上非带子实体（机器/hub/trash） */
                let cur = cell, guard = 0, hit = null;
                while (guard++ < 512) {
                    const e = byCell.get(K(cur));
                    if (!e) { hit = null; break; }
                    if (e.uid === m.uid) { hit = null; break; }       // 自环：不算到达
                    if (e.type === "belt") {
                        const rv = typeof e.rotation_variant === "number" ? e.rotation_variant : (e.code - 1);
                        const dir = beltExit(rv, e.r || 0);
                        cur = [cur[0] + DIRV[dir][0], cur[1] + DIRV[dir][1]];
                        continue;
                    }
                    if (e.type === "underground_belt") { hit = null; break; }
                    hit = e;
                    break;
                }
                if (!hit) continue;
                trail.push({ from: m.uid, to: hit.uid, type: hit.type });
                if (!seen.has(hit.uid)) { seen.add(hit.uid); next.push(hit); }
            }
        }
        frontier = next;
    }
    return { seen, trail, missing: false };
}

function footprintOf(e) {
    const s = slotsOf(e.type, e.variant, e.x, e.y, e.r || 0, beltRvOf(e));
    if (s && s.footprint) {
        const out = [];
        for (let dy = 0; dy < s.footprint[1]; dy++) for (let dx = 0; dx < s.footprint[0]; dx++) out.push([e.x + dx, e.y + dy]);
        return out;
    }
    return [[e.x, e.y]];
}

/* ══════════════════════════ v2 §2.1：strictVerdict ══════════════════════════ */

/**
 * loop 自己的成功判据（**不是** `verifyRuntime().ok`）。
 *
 * @param {object} report  verifyRuntime 的返回（或 verifyRound 的 report）
 * @param {{mode:"live"|"mock"|"replay", goalShape?:string, flowsProvided?:boolean,
 *          flowsNotApplicable?:boolean,
 *          hasMachines?:boolean, uidDiff?:number[]}} opts
 * @returns {{ok:boolean, why:string[]}}
 */
export function strictVerdict(report, {
    mode, goalShape, flowsProvided, flowsNotApplicable, hasMachines, uidDiff,
} = {}) {
    const why = [];
    if (!report || !Array.isArray(report.checks)) {
        return { ok: false, why: ["report.checks 缺失 —— 没有可裁决的对象（不许把「没有检查」当通过）"] };
    }
    if (report.error) {
        why.push(`verifyRuntime 返回 error：${report.error.code || "?"} ${report.error.message || ""}`.trim());
    }
    const byName = new Map(report.checks.map(c => [c && c.name, c]));
    const get = n => byName.get(n) || null;

    /* 1. L0：观测可信（截断/读失败时，下面每一条都不可信） */
    const l0 = get("L0-observation");
    if (!l0) why.push("L0-observation 缺失 —— 看不到完整世界，任何落地判据都不成立");
    else if (l0.undecidable === true) why.push(`L0-observation 不可判定（${l0.reason || "被截断"}）`);
    else if (l0.ok !== true) why.push(`L0-observation 未通过（${l0.reason || "ok=false"}）`);

    /* 2. L1：计划声称贴的东西真的在世界上 */
    const l1 = get("L1-landing");
    if (!l1) why.push("L1-landing 缺失 —— 没有任何落地证据");
    else if (l1.undecidable === true) why.push(`L1-landing 不可判定（${l1.reason || ""}）`);
    else if (l1.ok !== true) why.push(`L1-landing 未通过（${l1.reason || "ok=false"}）`);

    /* 3. L2：计划含机器时不得 skipped；不可判定即红 */
    const l2 = get("L2-slots");
    if (!l2) {
        if (hasMachines !== false) why.push("L2-slots 缺失 —— 无法判断机器是否被喂/有无去处");
    } else if (l2.undecidable === true) {
        why.push(`L2-slots 不可判定（${l2.reason || ""}）`);
    } else if (l2.skipped === true) {
        if (hasMachines !== false) {
            why.push("L2-slots skipped，但无法确认计划里没有机器（hasMachines 未声明 false）—— 不许把 skipped 当绿");
        }
    } else if (l2.ok !== true) {
        why.push(`L2-slots 未通过（${l2.reason || "ok=false"}）`);
    }

    /* 4. L3：必须给显式 flows；degraded 一律红（那是有边界的绿，不是验证过）
     *
     * ★ 例外：**纯删除计划**不声称任何新货流，没东西需要 flow 来证明 ★
     *
     * `scanFlows` 只从 placements 派生，所以只拆不建的计划天然派生出 0 条。
     * 旧口径把它判成「FLOW_UNVERIFIED」——但那条码的意思是「你建了东西却
     * 没给我验它的办法」，纯删除不存在这个缺口。混为一谈的后果是
     * `remove_run` 永远判不绿（实测 65 次 verify、goal_delta 全 0），
     * 跨 run 记忆攒不出一条 positive。
     *
     * **`skipped` 也要放过，不只是 `ok`**
     *
     * `checkFlow` 在「没有 placements 也没有 flows」时返回 `{ok:true, skipped:true}`
     * ——它自己就在说「这一轮没有货流可验」。旧代码把这个 `skipped` 也判红
     * （`else if (l3.ok !== true)` 前面没有 skipped 分支），于是那句
     * 「没有 placements 也没有 flows」的诚实结论被翻译成了「不合格」。
     *
     * 拆得对不对有另一层判据兜底：`V-health` 看的是 before/after 两份世界的
     * 连通性，纯删除改坏了它一定红 —— 那才是「这步该不该做」的正确判据，
     * 而 L3 只管「我声称的货流通不通」。两层分工不能混。
     *
     * `flowsNotApplicable` 由调用方按 `hasPlacements === false` 给出。
     * 有 placements 却派生不出 flows 时它**不成立**，照旧判红。 */
    const l3 = get("L3-flow");
    if (flowsProvided !== true && flowsNotApplicable !== true) {
        why.push("L3 未提供显式 flows（FLOW_UNVERIFIED）—— 降级检查不能当连通已验证");
    }
    if (!l3) {
        /* 纯删除没有新链路可验，缺 L3 不算缺口。 */
        if (flowsNotApplicable !== true) why.push("L3-flow 缺失 —— 没有连通性证据");
    } else if (l3.degraded === true) why.push(`L3-flow 降级（${l3.reason || "degraded"}）—— 只覆盖计划附近，不能当通过`);
    else if (l3.undecidable === true) {
        /* ★ 离线纯删除：`debug_items` 取不到 items 是**已知且无法避免**的 ★
         *
         * 真机上 `verify_runtime` 现在会读它（用实体 bbox），所以这条只在
         * 离线/夹具环境出现。离线本来就不做撤销，硬判红只会让
         * `offline_boundary` 把每一轮删除都记成失败 —— 那是假红，不是诚实。 */
        if (flowsNotApplicable === true) { /* 无链路可验，放行 */ }
        else why.push(`L3-flow 不可判定（${l3.reason || ""}）`);
    }
    else if (l3.skipped === true && flowsNotApplicable === true) { /* 纯删除：无链路可验，放行 */ }
    else if (l3.ok !== true) why.push(`L3-flow 未通过（${l3.reason || "ok=false"}）`);

    /* 5. L4：live 必须有真实交付增量；读不到 hub 计数即红 */
    const l4 = get("L4-behavior");
    if (mode === "live") {
        if (!l4) why.push("L4-behavior 缺失 —— live 模式必须有行为证据（goal 推进）");
        else if (l4.skipped === true) why.push("L4-behavior skipped —— live 模式不许跳过行为检查");
        else if (l4.undecidable === true) why.push(`L4-behavior 不可判定（${l4.reason || ""}）`);
        else {
            const ev = l4.evidence || {};
            /* ★ 跨关：`goal_delivered_delta` 合法地为 null ★
             *
             * `delivered` 是**当前关卡**的计数，升级会归零。若 step 窗口跨过关口，
             * `goalAfter - goalBefore` 会是个大负数，毫无意义 —— 所以
             * `checkBehavior` 在跨关时把它记为 **null**（「读到了但不可比」），
             * 判据改用 hub 的**累计**账本 `target_stored_*`（升级不清零）。
             *
             * 这一条不修的话：`checkBehavior` 判绿、`strictVerdict` 却因为
             * 「delta 为 null」判红 —— 又一次在真正成功的那一刻把成功读成失败。 */
            const crossed = ev.level_changed === true
                || (ev.level_before !== null && ev.level_after !== null && ev.level_before !== ev.level_after);
            const storedDelta = ev.target_stored_delta;
            const storedOk = typeof storedDelta === "number" && storedDelta > 0;

            /* 读不到 before/after 才是真的「没有证据」。delta 为 null 但两端
               delivered 都读到了 ⇒ 那是跨关，不是读失败。 */
            const readFailed = ev.goal_delivered_before === null || ev.goal_delivered_after === null
                || ev.goal_delivered_before === undefined || ev.goal_delivered_after === undefined;

            if (readFailed && !storedOk) {
                /* v2 §2.1：读不到权威计数时**不许假设它涨了**。
                   注意这里比 v2 原文更严：原文允许「或 delivered_in_window_after>0」兜底，
                   但那条分支在 hub 读不到时恰好最可疑（窗口求和分不清是本次还是旧线的存量），
                   所以 null 一律红。
                   例外：hub 累计账本确实涨了 ⇒ 那才是真权威，放行。 */
                why.push("L4-behavior 的 goal_delivered_* 为 null —— 读不到 hub 权威计数，不能假设关卡推进了");
            } else if (l4.ok !== true) {
                why.push(`L4-behavior 未通过（${l4.reason || "ok=false"}）`);
            } else if (crossed) {
                /* 跨关：只认 hub 累计账本。delivered 归零是**正常**的，不能当证据。 */
                if (!storedOk) {
                    why.push(`L4-behavior 跨关（${ev.level_before}→${ev.level_after}）但 hub.stored_shapes 没有增长`
                        + `（${ev.target_stored_before}→${ev.target_stored_after}）—— 升级不是交付的证据`);
                }
            } else {
                const delta = ev.goal_delivered_delta;
                const window = ev.delivered_in_window_after;
                const advanced = (typeof delta === "number" && delta > 0)
                    || (typeof window === "number" && window > 0)
                    || storedOk;
                if (!advanced) {
                    why.push("L4-behavior：goal_delivered_delta、delivered_in_window_after 与 target_stored_delta 都为 0 —— 关卡没有推进");
                }
            }
            if (goalShape && ev.shape && ev.shape !== goalShape) {
                why.push(`L4-behavior 测的形状是 "${ev.shape}"，不是目标 "${goalShape}" —— 测错了对象`);
            }
        }
    } else if (l4 && l4.skipped !== true && l4.ok !== true) {
        /* 非 live：允许 skipped（离线没有产线），但**不允许**「跑了且失败」被忽略 */
        why.push(`L4-behavior 未通过（${l4.reason || "ok=false"}）`);
    }

    /* 6. 任何 undecidable 都是红（不能把「没看见」读成「没问题」） */
    for (const c of report.checks) {
        if (c && c.undecidable === true && !why.some(w => w.startsWith(`${c.name}`))) {
            why.push(`${c.name} 不可判定（${c.reason || ""}）`);
        }
    }

    /* 7. 未声明销毁：硬失败（由调用方算好传进来，或由 verifyRound 放在 report.uidDiff） */
    const undeclared = Array.isArray(uidDiff) ? uidDiff
        : (Array.isArray(report.uidDiff) ? report.uidDiff
            : (report.uidDiff && Array.isArray(report.uidDiff.undeclared) ? report.uidDiff.undeclared : null));
    if (undeclared && undeclared.length) {
        why.push(`UNDECLARED_DESTRUCTION：${undeclared.length} 个实体消失了且不在 destroys 里（${undeclared.slice(0, 8).join(", ")}）`);
    }

    /* 8. ★ 部分执行：**不是成功** ★（2026-11-02，partial 模式）
     *
     * `buildTxPlan(..., {partial:true})` 会跳过失败的/不可撤销的调用，只提交一个子集。
     * 那个子集本身可能全绿 —— L1/L2/L3/L4 都在验它，而它确实做成了。
     *
     * **但「计划的一部分做成了」不等于「计划达成了」。**
     *
     * 红队（`REDTEAM-PARTIAL-APPLY.md`）用真实样本证明过：模型说的第一件事
     *（「喂 cutter，把产出送进 hub」）从未执行，而 L1/L2/V-obs-flow 全绿。
     * 只要 hub 在收货，`phaseTwoVerdict` 就会给 `achieved: true`。
     *
     * ## 判据从哪来
     *
     * 从 `report.partial` / `report.skipped` 读（由 `runLoop` 从 `buildTxPlan` 的返回值
     * 传进 `verifyRuntime` 的输入）。不新增参数 —— 那样会改签名、影响所有调用点。
     *
     * ## ⚠️ 这一条**绝不能**带 `skipped: true`
     *
     * 红队实测（`holes.mjs`）：
     *   · `{name:"P-partial", ok:false}`                → strict.ok=false, achieved=false ✔
     *   · `{name:"P-partial", ok:false, skipped:true}`  → strict.ok=true,  achieved=true  ✗
     *
     * 因为 `classifyChecks`（`offline_boundary.mjs:63`）第一句就是
     * `if (c.skipped) continue;`。本项目所有「有意跳过」的 check 都带 skipped:true，
     * 实现者照抄邻居就会踩中。
     *
     * 这里**不加到 report.checks**，直接进 `why` —— 绕开 `classifyChecks` 的
     * skipped 过滤，也就绕开了那个坑。 */
    if (report.partial === true) {
        const sk = Array.isArray(report.skipped) ? report.skipped : [];
        const detail = sk.length
            ? `：${sk.slice(0, 4).map(s => `${s.macro}(${s.reason})`).join(", ")}${sk.length > 4 ? ` 等 ${sk.length} 条` : ""}`
            : "";
        why.push(`PARTIAL_APPLY：计划没有完整执行，${sk.length} 个调用被跳过${detail}`
            + ` —— 做成了子集不等于达成了计划`);
    }

    return { ok: why.length === 0, why };
}

/* ══════════════════════════ 端点解析（token / uid / cell → uid） ══════════════════════════ */

function resolveUid(ep, uidMap) {
    if (isInt(ep)) return ep;
    if (typeof ep === "string") {
        const v = uidMap ? uidMap[ep] : undefined;
        return isInt(v) ? v : null;
    }
    if (ep && typeof ep === "object") {
        if (isInt(ep.uid)) return ep.uid;
        if (typeof ep.token === "string" && uidMap && isInt(uidMap[ep.token])) return uidMap[ep.token];
    }
    return null;
}

/* ══════════════════════════ verifyRound ══════════════════════════ */

/**
 * 一轮的验证：读 after obs（**与 before 同一取数口径**）、跑 `verifyRuntime`、裁决 apply/uidDiff/strict。
 *
 * @param {object} p
 * @param {object} p.reader              {obs, debugItems, production, step}（真桥或 FakeGame）
 * @param {object} p.txPlan              planToTxOps 的返回
 * @param {Record<string,number>|Map} [p.uidMap]  token → tx 分配的真 uid
 * @param {object} p.beforeObs           apply 之前的完整 obs（用于 undeclaredDestruction）
 * @param {"live"|"mock"|"replay"} p.mode
 * @param {string} [p.goalShape]
 * @param {Array<{from,to,via_slot?}>} [p.flows]  planToTxOps 派生的 flows（端点可为 token）
 * @param {object} [p.tx]                本轮的 tx 返回（给了才裁决 apply；apply 阶段在 loop 里是前一步）
 * @param {{ticks?:number,minPerSec?:number}|false} [p.behavior] live 下的步进参数；false = 不跑 L4
 * @returns {Promise<{ok:boolean, checks:Array, strict:{ok:boolean,why:string[]},
 *                    apply:null|{ok:boolean,hardStop:boolean,why:string[]},
 *                    uidDiff:number[], evidence:object}>}
 */
export async function verifyRound({
    reader, txPlan, uidMap, beforeObs, mode, goalShape, flows, tx, behavior, handles,
}) {
    const uidMapObj = uidMap instanceof Map ? Object.fromEntries(uidMap) : (uidMap || {});
    const evidence = {
        mode: mode || null,
        goal_shape: goalShape || null,
        before_hash: beforeObs ? worldUidSetHash(beforeObs) : null,
        after_hash: null,
        flows: Array.isArray(flows) ? flows.length : 0,
        uid_map: { ...uidMapObj },
    };
    const fail = (why) => ({
        ok: false,
        checks: [],
        strict: { ok: false, why },
        apply: null,
        uidDiff: [],
        evidence,
    });
    if (!txPlan || !Array.isArray(txPlan.placements) || !Array.isArray(txPlan.removes)) {
        return fail(["txPlan 形状不对：需要 {placements[], removes[]}（planToTxOps 的返回）"]);
    }
    if (!reader) return fail(["verifyRound 缺 reader —— 没有读取面就没有验证"]);
    if (!beforeObs) return fail(["缺 beforeObs —— 既算不出 undeclaredDestruction，也无法对账 world_hash"]);

    /* ── 计划：token → 真 uid；removes 原样（planToTxOps 已按 obs 填好 expect） ── */
    const placements = txPlan.placements.map(p => {
        const uid = p.token ? resolveUid(p.token, uidMapObj) : (isInt(p.uid) ? p.uid : null);
        return {
            uid: isInt(uid) ? uid : null,
            kind: p.kind, variant: p.variant || "default",
            x: p.x, y: p.y,
            rot: isInt(p.rot) ? p.rot : 0,
            rv: isInt(p.rv) ? p.rv : null,
            code: p.code === undefined ? null : p.code,
        };
    });
    const plan = { placements, removes: txPlan.removes, flows: null };

    /* ── flows 解析：端点可以是 uid（int）、token（string）或 {uid}/{token}/{cell} ── */
    const declaredFlows = Array.isArray(flows) ? flows : (Array.isArray(txPlan.flows) ? txPlan.flows : []);
    const resolvedFlows = [];
    const unresolvedFlows = [];
    for (const f of declaredFlows) {
        const from = resolveUid(f && (f.from !== undefined ? f.from : f.from_token), uidMapObj);
        const to = resolveUid(f && (f.to !== undefined ? f.to : f.to_token), uidMapObj);
        if (from === null || to === null) { unresolvedFlows.push(f); continue; }
        /* 自环在这里再拦一次：L3 的 reach() 从 from 起手，from===to 恒绿。 */
        if (from === to) { unresolvedFlows.push({ ...f, why: "from===to（自环，禁止）" }); continue; }
        resolvedFlows.push({ from, to, ...(f.via_slot ? { via_slot: f.via_slot } : {}) });
    }
    evidence.flows_resolved = resolvedFlows.length;
    evidence.flows_unresolved = unresolvedFlows.length;

    /* ── L4 只在 live 下自动请求（strictVerdict 会因此判红，不能静默跳过） ── */
    const wantBehavior = behavior === false ? null
        : (behavior && typeof behavior === "object" ? { shape: goalShape, ticks: behavior.ticks === undefined ? 2400 : behavior.ticks, minPerSec: behavior.minPerSec || 0 }
            : (mode === "live" ? { shape: goalShape, ticks: 2400, minPerSec: 0 } : null));

    let report;
    try {
        report = await verifyRuntime(plan, {
            reader,
            flows: resolvedFlows,
            ...(wantBehavior ? { behavior: wantBehavior } : {}),
            /* 选项里的 flows 必须与 strict 的 flowsProvided 同源：这里一律传（可能为空数组）。
               空数组时 checkFlow 会走「无显式 flows」的降级分支 → degraded=true → strict 红。
               这正是想要的行为：没有 flows 不允许「跳过」。 */
        });
    } catch (e) {
        return fail([`verifyRuntime 抛异常：${e && e.message ? e.message : String(e)}`]);
    }

    /* ── after obs：**与 before 同一组 params**。live 的 obs 是 region 过滤的，
       两份 obs 取数口径不同会让差集出现假消失（v2 §2.4 的边界）。 ── */
    let afterObs = null;
    try {
        /* ★ 参数必须与 loop 的首轮 observe 完全一致 ★
         *
         * 第二轮验收审计（B-1）发现 loop 的主 obs 没要 resources，导致
         * `pickBeltsForGoal` 的原料线判据失效、冷启动 prompt 里一条正解带子都不出现。
         * 修的时候把这里也一起对齐 —— 两处 obs 口径不同会让「首轮看到的」与
         * 「verify 时看到的」不是同一个世界视图，排查时会白白绕路。
         * verify 本身不读 resources，但口径一致的成本是零。 */
        afterObs = await reader.obs({
            layer: "all", max_entities: 50000, include_stats: true,
            include_resources: true, max_resources: 20000,
        });
    } catch (e) {
        afterObs = null;
        evidence.after_obs_error = String(e && e.message ? e.message : e);
    }

    const uidDiff = afterObs
        ? undeclaredDestruction(beforeObs, afterObs, txPlan.destroys || [])
        : [];
    if (afterObs) evidence.after_hash = worldUidSetHash(afterObs);

    /* ── 游戏静默重算的邻居带子（2026-11-24） ──
     *
     * 这一项**不进 strict 判据、不判红**：邻居重算本身是游戏正常行为，
     * 而且大多数时候它算出来的方向和我们要的一致（`systems/belt.js:117-212`）。
     * 把它判红会让每一次「正常放置」都被当成失败 —— 那正是
     * `tx.verify` 注释里那条纪律（「modified 非空可能是合法重算」）。
     *
     * 但它**必须可见**：2026-11-15 那次事故的教训是「一个放垃圾桶的动作
     * 静默掰断了供料主链，而所有报告里都看不出来」。所以这里只做两件事：
     *   ① 把明细放进 `report.reoriented`（transcript / 下一轮 prompt 的原料）
     *   ② 加一条 `ok:true` 的 check，把「改了几条」放进 evidence ——
     *      让「没有」和「有但没算」在 verify-last.json 里长得不一样。 */
    const reoriented = afterObs
        ? reorientedBelts(beforeObs, afterObs, {
            declaredDestroys: txPlan.destroys || [],
            handleTable: handles || null,
        })
        : { count: 0, items: [], truncated: false };

    /* ── 额外判据（verifyRuntime 不管的两件事） ── */
    const checks = Array.isArray(report.checks) ? report.checks.slice() : [];
    if (!afterObs) {
        checks.push({
            name: "V-after-obs", ok: false, undecidable: true,
            reason: "apply 之后读不到 obs —— 无法算「谁消失了」", evidence: {},
        });
    } else {
        checks.push({
            name: "V-undeclared-destruction",
            ok: uidDiff.length === 0,
            reason: uidDiff.length
                ? `${uidDiff.length} 个实体的消失不在 destroys 里（${uidDiff.slice(0, 8).join(", ")}）—— 硬停`
                : null,
            evidence: { undeclared: uidDiff, declared: (txPlan.destroys || []).length },
        });
    }

    /* 邻居重算：**不判红**，只让「有几条带子被游戏改了朝向」这件事可观测。
     *
     * 判红的理由不够：游戏按邻居重算本身是正常行为（`systems/belt.js:117-212`），
     * 且大多数时候算出来与我们要的一致。但它**必须留下痕迹** —— 2026-11-15
     * 那次「放垃圾桶掰断供料主链」的事故，证据链上唯一缺的就是这一格。
     * `ok:true` 是刻意的：它不是一条批评，是一条读数。 */
    checks.push({
        name: "V-belt-reorient",
        ok: true,
        reason: null,
        evidence: {
            reoriented: reoriented.count,
            items: reoriented.items,
            truncated: reoriented.truncated,
            note: "game recomputed neighbour belt rotation_variant on entityAdded/entityDestroyed; "
                + "not declared by any op",
        },
    });

    /* obs 版连通性：不依赖 debug_items（>40 条 path 时 checkFlow 永久 undecidable），
       用「从 from 沿 beltExit 走到 to」这一条独立证据。它验不了「机器输出 → 下游」之外的东西，
       所以只在 flows 解析成功时给出，且**不能**替代 L3（L3 若红，strict 仍红）。 */
    if (afterObs && resolvedFlows.length) {
        const misses = [];
        for (const f of resolvedFlows) {
            const r = obsReach(f.from, afterObs);
            if (r.missing) { misses.push({ flow: f, why: "from 不在世界（uid 过期）" }); continue; }
            if (!r.seen.has(f.to)) misses.push({ flow: f, why: "沿带子链走不到 to", trail: r.trail });
        }
        checks.push({
            name: "V-obs-flow", ok: misses.length === 0,
            reason: misses.length ? `${misses.length}/${resolvedFlows.length} 条 flow 在 obs 里走不通（首条 ${JSON.stringify(misses[0].flow)}）` : null,
            evidence: { flows: resolvedFlows.length, missed: misses.length, sample: misses.slice(0, 3) },
        });
    } else if (unresolvedFlows.length) {
        checks.push({
            name: "V-obs-flow", ok: false, undecidable: true,
            reason: `${unresolvedFlows.length} 条 flow 的端点解析不到真 uid —— uidMap 缺 token`,
            evidence: { sample: unresolvedFlows.slice(0, 3) },
        });
    }

    const apply = tx ? applyVerdict(tx, { requestedOps: Array.isArray(txPlan.ops) ? txPlan.ops.length : undefined }) : null;
    if (apply) {
        checks.push({
            name: "A-tx", ok: apply.ok,
            reason: apply.why.length ? apply.why.join(" / ") : null,
            hardStop: apply.hardStop,
            evidence: { applied: tx.applied, requested: tx.requested, rolled_back: !!tx.rolled_back },
        });
    }

    /* ── V-health：**这次改动有没有把世界改坏** ──
     *
     * ## 为什么必须有这一层
     *
     * 用户贴图那次（2026-11-03）的复盘数据：`replace_run` 一路 `applied 5/5`、
     * L1-landing 绿、A-tx 绿，而**到 hub 的带子从 140 掉到 133、死带子从 23 涨到 27**。
     * 也就是说：整个验证体系在说「一切正常」，同时世界在变糟。
     *
     * 根因是**每一层都在验「计划是否按请求落盘」，没有一层验「落盘之后世界是否更差」**：
     *   · L1-landing —— 我要放的格子真的有我要的东西吗（落盘正确性）
     *   · L2-slots   —— 我点名的槽有运行时证据吗
     *   · L3-flow    —— 我声明的 flow 走得通吗（**只管我声明的那几条**）
     *   · L4-behavior—— 关卡的交付涨了吗（只管一个数）
     *
     * 于是「在我的视角里全对，在世界的视角里更糟」是一个**结构上允许**的结果。
     * 这一层补的就是那个视角差：它不看计划，只看 before/after 两份世界的连通性。
     *
     * ## 判据（保守：只报「更差」，不奖励「更好」）
     *
     * `regressive` 才红。`cleanup` / `constructive` / `churn` / `inert` 都绿 ——
     * 因为在没有交付的一轮里，「清理死带子」和「加了东西」都是合理的中间状态，
     * 判红会让 loop 把正确的小步也回退掉。**只有确实变差才拦。**
     *
     * 与 `strictVerdict` 的关系：它进 `checks`，因此会参与 `strict` 的整体判定，
     * 但不是 `hardStop`（那会立刻终止 run）。一次改坏了应该让 loop 有机会在下一轮
     * 自己修回来，而不是当场崩掉 —— 它现在有 `## LAST STEP` 那段提示来知道自己改坏了。
     */
    let healthEffect = null;
    if (afterObs && beforeObs) {
        try {
            const hb = worldHealth({ obs: beforeObs, items: null, production: null });
            const ha = worldHealth({ obs: afterObs, items: null, production: null });
            const hd = healthDelta(hb, ha);
            healthEffect = classifyNetEffect(hb, ha, hd);
            checks.push({
                name: "V-health",
                ok: healthEffect.kind !== "regressive",
                reason: healthEffect.kind === "regressive"
                    ? `这次改动把世界改坏了：${healthEffect.why.join("；")}`
                    : null,
                evidence: {
                    kind: healthEffect.kind,
                    why: healthEffect.why,
                    belts_reaching_hub_before: hb.belts_reaching_hub,
                    belts_reaching_hub_after: ha.belts_reaching_hub,
                    belts_dead_before: hb.belts_dead,
                    belts_dead_after: ha.belts_dead,
                },
            });
        } catch (e) {
            /* 算不出来就**不判**（不伪造绿）。与 ITEMS_UNAVAILABLE 同一纪律：
               「没算出来」不许长得像「没问题」。 */
            checks.push({
                name: "V-health", ok: false, undecidable: true,
                reason: `算不出世界健康度：${e && e.message ? e.message : e}`,
                evidence: {},
            });
        }
    } else {
        checks.push({
            name: "V-health", ok: false, undecidable: true,
            reason: "缺少 before/after 世界快照 —— 无法判断改动是否让世界变差",
            evidence: {},
        });
    }

    const hasMachines = placements.some(p => !BELT_KINDS.has(p.kind));
    const hasPlacements = placements.length > 0;
    /* 纯删除轮：L1 能验「声明的删除真的发生了」，但 L3 必然不可判定（verifyRuntime 只在有
       placements 时读 debug_items）。这不是缺陷，是诚实：拆完的那一轮本来就没有可验的货流。 */
    const strict = strictVerdict(
        {
            ...report, checks, uidDiff,
            /* ★ 2026-11-02：把 partial 透传给 strictVerdict ★
             *
             * `txPlan.partial` 由 `buildTxPlan(..., {partial:true})` 设置
             * （`loop.mjs` 的 ③b 段）。这里是它到达判据层的唯一通道。
             *
             * **不传的后果**：部分执行会被判成完全成功。
             * 红队 `REDTEAM-PARTIAL-APPLY.md` 用真实样本证明过 ——
             * 模型说的第一件事（喂 cutter）从未执行，而 L1/L2/V-obs-flow 全绿，
             * `phaseTwoVerdict` 照样给 `achieved: true`。
             *
             * ⚠️ `partial` 为 false 时这两个字段是 `false` / `[]`，
             * 与「没有 partial」等价 —— 现有 345 条测试不受影响。 */
            partial: txPlan.partial === true,
            skipped: Array.isArray(txPlan.skipped) ? txPlan.skipped : [],
        },
        {
            mode,
            goalShape,
            flowsProvided: resolvedFlows.length > 0,
            hasMachines: hasPlacements ? hasMachines : false,
            /* ★ 纯删除计划没有「新建」，也就派生不出 flows —— 那不是缺陷 ★
             *
             * L3 的契约是「**这次改动声称的**货流真的通」。纯删除（`remove_run` /
             * `remove_machine`）不声称任何新货流，`scanFlows` 自然派生出 0 条，
             * 于是 `flowsProvided:false`，于是 `strictVerdict` 第 4 条无条件判红。
             *
             * 后果与 `verify_runtime` 那处 placements 门控是同一个病：
             * 拆得再干净也永远判不绿 ⇒ outcome 永远不是 success ⇒
             * 跨 run 记忆里攒不出 positive ⇒ agent 只学到「什么错」，从没学到「什么对」。
             *
             * 判据不能只看「有没有 flows」，要看「有没有东西需要 flow 来证明」：
             * `hasPlacements === false` 时没有任何新链路需要验，L3 的 flows 要求不适用。
             * 这**不是**放宽 —— placements 存在却派生不出 flows 时（那才是真缺口，
             * `planToTxOps` 会发 FLOW_UNVERIFIED 警告）依然照旧判红。 */
            flowsNotApplicable: hasPlacements === false,
            uidDiff,
        },
    );

    const ok = strict.ok && uidDiff.length === 0 && (!apply || apply.ok);
    evidence.has_machines = hasMachines;
    evidence.has_placements = hasPlacements;
    evidence.checks_ok = checks.filter(c => c.ok && !c.skipped).length;
    evidence.checks_failed = checks.filter(c => !c.ok && !c.skipped).map(c => c.name);
    /* 邻居重算的明细单列一份 —— 下一轮 prompt 与 transcript 都从这里取，
       不必再从 checks[].evidence 里翻（那条是给 verify-last.json 的读数）。 */
    evidence.reoriented = reoriented;

    return { ok, checks, strict, apply, uidDiff, evidence, reoriented };
}

export default verifyRound;
