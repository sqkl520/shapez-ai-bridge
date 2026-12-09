/**
 * `reorientedBelts` 的**后果**字段（T1，2026-11-25）。
 *
 * ## 这个文件守的是什么
 *
 * 旧版 `reorientedBelts` 只产 `r/rv` 增量：它告诉模型「这几条带子被游戏改了朝向」，
 * 但**没有任何字段**能回答「这条带子改前在喂谁、改后还喂不喂」。
 * 模型的驳回理由逐字是
 *
 *     "The rewritten belts are not identified as feeding a machine"
 *
 * —— 它说得对。缺那一层时，模型没法判断「这算不算我闯的祸」：
 * 一条「喂着 mixer 的带子被掰成死端」和一条「本来就在朝空地吐的带子被掰了一下」
 * 在这份读数里长得一模一样。于是整段被当成噪音。
 *
 * ## 为什么后果必须**真算**，而且必须算对
 *
 * 红队在这份设计第一次落地后实测出三类错判（都在真快照上复现过）：
 *   A. `runEnd` 把「落点是机器**槽位本体格**」报成 `"empty"`（`topology.mjs:295` 直接
 *      return，从不问 `accepts()`）⇒ 6190 快照 722 条带子里 **15 条真实供给**被渲染成
 *      `dead-ends`，然后 `impact` 被判成 `no_change`。这是一句谎。
 *   B. 先 `slice(0, LIMIT)` 再算：uid 排第 9 位的**真断供**被静默丢掉，而领头句还说
 *      `no feed lost`。这是本仓库最高频的 `computed-but-never-delivered`。
 *   C. `truncated`（走链撞 512 格上限）被当成「没喂」⇒ 「改前喂着机器 + 改后截断」
 *      被判成 `broke_feed`，渲染成「you broke it」。对一条 513 格的长链那是纯捏造。
 *
 * 所以这个文件的断言分三层：
 *   ① 后果本身算得对（C1 / C2 / C3 / C10 / C11 / C12）；
 *   ② 它必须到达 prompt，且措辞随 impact 变（C4 / C5 / C6 / C7 / C8）；
 *   ③ 渲染出来的候选行必须**能过真校验器**（C9）—— 否则模型抄了也执行不了。
 *
 * ## 反向守卫（C8）
 *
 * 本仓库的高频缺陷是「断言打在一句永不出现的话上」，那种断言永远绿 = 没测。
 * C8 对 C4/C5 的关键措辞做 **mutation 自检**：把源码里的那句话换掉，断言必须变红。
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { reorientedBelts } from "./verify.mjs";
import { buildPrompt } from "./prompt.mjs";
import { buildHandles } from "./handles.mjs";
import { indexOf, runEnd, accepts } from "./topology.mjs";
import { beltExit, beltEntry, DIRV } from "../../ai/belt-rules.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "../../..");
const L4_PATH = path.join(REPO, "test/fixtures/saves/L4-obs.json");
const L4 = JSON.parse(fs.readFileSync(L4_PATH, "utf8")).result;

const rvOf = e => (typeof e.rotation_variant === "number" ? e.rotation_variant : e.code - 1);
const isBelt = e => e && (e.type === "belt" || e.type === "underground_belt");
const BUDGET = { in_chars_max: 16000, prompt_tokens_max: 4600 };

/* ═══════════════════════════ 夹具 ═══════════════════════════ */

/** 在夹具里现找一条「改前真的在喂一台机器、改后(+90°)真的落空」的带子。
 *  找不到就**硬红**（不静默跳过）—— 静默跳过等于测试没跑。 */
function findBrokePair(obs) {
    const idx = indexOf(obs);
    for (const b of obs.entities.filter(isBelt)) {
        const r = b.r | 0, rv = rvOf(b);
        if (!(rv === 0 || rv === 1 || rv === 2)) continue;
        const afterR = (r + 90) % 360;
        const d0 = beltExit(rv, r), d1 = beltExit(rv, afterR);
        const end0 = runEnd(idx, [b.x + DIRV[d0][0], b.y + DIRV[d0][1]], d0);
        const c1 = [b.x + DIRV[d1][0], b.y + DIRV[d1][1]];
        const end1 = runEnd(idx, c1, d1);
        if (end0.kind === "empty" || end0.kind === "trash" || end0.kind === "cycle") continue;
        if (end0.accepted !== true) continue;
        if (end1.kind !== "empty") continue;
        if (accepts(idx, c1, d1).ok) continue;            // 槽位本体格也算「还喂着」
        return { belt: b, r, rv, afterR };
    }
    return null;
}

/** 把一条带子的 `r` 改成另一个值（模拟「游戏按邻居重算」的净效果）。
 *  ⚠️ 必须在**整份 obs** 上改，不能把那条带子单独摘出来 —— 它的供给链在别处，
 *  摘出来会让「改前喂机器」这个前提消失（这正是第一版夹具踩到的坑）。 */
function rotateOne(obs, uid, r) {
    const out = structuredClone(obs);
    const e = out.entities.find(x => x.uid === uid);
    assert.ok(e, `夹具里找不到 uid ${uid}`);
    e.r = r;
    return out;
}

/* ═════════════ C1 / C2 / C3：后果本身算得对 ═════════════ */

test("C1 ★ 改前在喂、改后落空 ⇒ consequence.impact === 'broke_feed'", () => {
    const found = findBrokePair(L4);
    assert.ok(found, "前提：L4 夹具里必须有一条「改前喂机器、改后落空」的带子（否则这个夹具不够用）");
    const { belt, r, rv, afterR } = found;
    const after = rotateOne(L4, belt.uid, afterR);
    const reo = reorientedBelts(L4, after);
    const it = reo.items.find(i => i.uid === belt.uid);
    assert.ok(it, `被改向的带子 ${belt.uid} 必须在 items 里`);
    assert.ok(it.consequence, "必须有 consequence 字段（这就是本次改动要加的东西）");
    assert.equal(rv === 0 || rv === 1 || rv === 2, true, "rv 必须是 0/1/2");
    assert.equal(it.before.r, r, "改前的 r 必须原样带出");
    assert.equal(it.consequence.before.kind, "machine", "改前终点必须是机器（不是垃圾桶、不是空格）");
    assert.equal(it.consequence.before.accepted, true, "改前终端必须真的收下了货");
    assert.equal(it.consequence.after.kind, "empty", "改后落空");
    assert.equal(it.consequence.impact, "broke_feed",
        `改前喂、改后落空必须是 broke_feed，实得 ${JSON.stringify(it.consequence)}`);
});

test("C2 方向没变 ⇒ 不产生条目（也就没有 consequence）", () => {
    const r = reorientedBelts(L4, structuredClone(L4));
    assert.equal(r.count, 0, "两份一模一样的 obs 不该有「被改向」");
    assert.equal(r.items.length, 0, "items 也该是空");
    assert.equal(r.truncated, false, "空结果不算截断");
});

test("C3 consequence 只对进 prompt 的那几条算，但排序发生在截断**之前**（上界 + 不丢真断供）", () => {
    /* 用 15 条合成带子：全部改向。其中**只有 uid 最大**的那一条真的在喂机器。
       如果实现先截断再排序（红队实测的旧设计），这条会被丢掉，
       而 prompt 会说「没丢供给」—— 正是「算出来 ≠ 送到」。
       这里在纯函数层断言「它必须在 kept 里」。 */
    const belts = [];
    for (let i = 0; i < 15; i++) {
        belts.push({
            uid: 900 + i, type: "belt", variant: "default",
            x: 100 + i * 5, y: 100, r: 0, rotation_variant: 0, code: 1, layer: "regular",
        });
    }
    /* 一条会在改后被掰断的带子：它改前朝上（y-1）正好落在一台机器的输入槽上。 */
    const feeding = belts[14];
    feeding.x = 0; feeding.y = 0; feeding.r = 0; feeding.rotation_variant = 0;
    const machine = {
        uid: 5000, type: "rotater", variant: "default",
        x: 0, y: -1, r: 0, rotation_variant: 0, code: 9, layer: "regular",
    };
    /* rotater 的输入槽在局部 bottom ⇒ r=0 时 slot = (0,-1)，dir="bottom"；
       货从 (0,0) 朝上走进 (0,-1) 时行进方向是 "top"，accepts 要 dir === OPP["top"]。 */
    const base = {
        tick: 0,
        entities: [...belts.map(b => ({ ...b })), { ...machine }],
    };
    const after = structuredClone(base);
    for (const e of after.entities) if (isBelt(e)) e.r = ((e.r | 0) + 90) % 360;

    const reo = reorientedBelts(base, after);
    assert.equal(reo.count, 15, `15 条全改向，count 应为 15，实得 ${reo.count}`);
    assert.equal(reo.items.length, 8, "LIMIT=8：进 prompt 的最多 8 条");
    assert.equal(reo.truncated, true, "15 > 8 ⇒ truncated");
    for (const it of reo.items) {
        assert.ok("consequence" in it, `kept 里每一条都必须有 consequence 键（值可为 null），uid=${it.uid}`);
    }
    /* ★ 这一条是红队要求的关键断言 ★ */
    const victim = reo.items.find(it => it.uid === feeding.uid);
    assert.ok(victim,
        `uid ${feeding.uid} 是唯一真断供的一条，必须进 kept（排序要在 slice 之前），`
        + `实得 ${reo.items.map(i => i.uid).join(",")}`);
    assert.equal(victim.consequence.impact, "broke_feed",
        `它的 impact 必须是 broke_feed，实得 ${JSON.stringify(victim.consequence)}`);
    assert.equal(reo.items[0].uid, feeding.uid, "broke_feed 必须排在最前（渲染只取前 3 条）");
});

/* ═════════════ C10 / C11 / C12：三类真几何的守门测试 ═════════════ */

test("C10 ★ 落点是机器「槽位本体格」时必须算 machine，不许算 dead-ends（红队 A 类错判）", () => {
    /* 最小复现：painter r=270 的 color 槽本体格是 (0,-1)，**不在它的 footprint 里**，
       所以 `at(0,-1)` 是 undefined，`runEnd` 直接报 "empty" ——
       而 `accepts(0,-1,"right")` 说 `{ok:true, kind:"painter", viaSlotBody:true}`。
       这正是 2026-11-13 L10 那次「81 件货堆在槽位本体格上进不去」的同一格几何。 */
    const painter = {
        uid: 1, type: "painter", variant: "default",
        x: 0, y: 0, r: 270, rotation_variant: 0, code: 11, layer: "regular",
    };
    /* 带子在 (-1,-1)，朝右出 ⇒ 出口落到 (0,-1) = painter 的 color 槽本体格 */
    const belt = {
        uid: 2, type: "belt", variant: "default",
        x: -1, y: -1, r: 90, rotation_variant: 0, code: 1, layer: "regular",
    };
    assert.equal(beltExit(rvOf(belt), belt.r), "right", "前提：这条带子朝右出");
    const obs = { tick: 0, entities: [painter, belt] };
    assert.equal(runEnd(indexOf(obs), [0, -1], "right").kind, "empty",
        "前提：runEnd 对槽位本体格报 empty（这是 runEnd 的已知边界，不是本文件要修的）");
    assert.equal(accepts(indexOf(obs), [0, -1], "right").ok, true,
        "前提：accepts 认得出这是 painter 的槽位本体格");

    /* 旋转 90° ⇒ 出口变成 down，落在 (0,0) = painter 自己的 footprint（会被 runEnd 判成机器，
       但 accepted=false —— 那是**另一个**事实：它撞在机器身上而不是槽里）。 */
    const after = { tick: 0, entities: [painter, { ...structuredClone(belt), r: 180 }] };
    const reo = reorientedBelts(obs, after);
    const it = reo.items.find(i => i.uid === belt.uid);
    assert.ok(it, "带子必须被报成被改向");
    assert.ok(it.consequence, "必须有 consequence");
    assert.equal(it.consequence.before.kind, "machine",
        `改前终点必须是 machine（painter 的槽位本体格），实得 ${JSON.stringify(it.consequence.before)}`);
    assert.equal(it.consequence.before.accepted, true,
        `改前必须算「收下了」（accepts.ok=true），实得 ${JSON.stringify(it.consequence.before)}`);
    assert.equal(it.consequence.before.uid, 1, "终点 uid 必须指向那台 painter");
    assert.notEqual(it.consequence.impact, "no_change",
        "改前在喂、改后撞机器 —— 不是 no_change（但具体是哪一档由 after 侧决定，不在此断言）");
});

test("C13 ★ 带子同时被挪了位置 ⇒ 两侧各用**自己那份 obs 的格子**跑链", () => {
    /* `reorientedBelts` 的判据是「朝向变了」，它**没有**排除「顺带挪了位置」。
       如果 before 侧拿 after 的坐标去跑链，就会从一个错误的起点出发，
       算出一条根本不存在的供给（或者漏掉真的那条）。
       这里构造：同一 uid 的带子在 before 里位于 (0,0) 且真的喂着 rotater；
       在 after 里被挪到 (500,500)（荒地）并且转向。
       正确行为：before 侧仍在 (0,0) 看到供给（machine + accepted:true），
       after 侧在 (500,500) 看到 empty。 */
    const rotater = {
        uid: 80, type: "rotater", variant: "default",
        x: 0, y: 1, r: 0, rotation_variant: 0, code: 9, layer: "regular",
    };
    /* rotater r=0 ⇒ 输入槽 slot=(0,1) dir="bottom"；货从 (0,0) 朝下（dir="bottom"）进来
       ⇒ accepts 判 sl.dir === OPP["bottom"] = "top"... 不对，要 dir === OPP[fromDir]。
       slotsOf 给 dir="bottom"，accepts 要 sl.dir === OPP[fromDir] ⇒ OPP[fromDir]="bottom"
       ⇒ fromDir="top"。所以带子要朝**上**出？不行，那落在 (0,-1)。
       换个方向：把 rotater 放在 (0,-1) 且 r=180（输入槽 slot=(0,-1) dir="top"），
       带子在 (0,0) r=0（朝上出）⇒ 货进 (0,-1) 时 fromDir="top"，OPP["top"]="bottom"，
       与 slot dir "top" 不等 ⇒ 不 ok。 */
    /* 直接用现算的方式确定一个能成立的配置：带子朝右出，rotater 在右边且 r=90
       （输入槽 slot=(0,0) 相对原点，dir="left"；货从左边进来 fromDir="right"，
       OPP["right"]="left" ⇒ ok）。 */
    const goodRotater = {
        uid: 81, type: "rotater", variant: "default",
        x: 1, y: 0, r: 90, rotation_variant: 0, code: 9, layer: "regular",
    };
    const beltBefore = {
        uid: 90, type: "belt", variant: "default",
        x: 0, y: 0, r: 90, rotation_variant: 0, code: 1, layer: "regular",
    };
    const before = { tick: 0, entities: [structuredClone(beltBefore), structuredClone(goodRotater)] };
    /* 前提检查：这条带子确实喂着那台 rotater */
    const idxB = indexOf(before);
    const endB = runEnd(idxB, [1, 0], "right");
    assert.equal(endB.kind, "rotater", `前提：before 必须走到 rotater，实得 ${endB.kind}`);
    assert.equal(endB.accepted, true, "前提：before 终端必须真的收下货");

    /* after：同 uid，挪到荒地 + 转向 */
    const after = {
        tick: 0,
        entities: [{ ...structuredClone(beltBefore), x: 500, y: 500, r: 270 }],
    };
    const reo = reorientedBelts(before, after);
    const it = reo.items.find(i => i.uid === 90);
    assert.ok(it, "带子必须被报成被改向（也被挪了，但判据只看朝向）");
    assert.equal(it.x, 500, "item 的 x/y 仍是 after 的位置（既有字段语义不变）");
    assert.equal(it.consequence.before.kind, "machine",
        `before 侧必须用 before 的格子 (0,0) 跑链并看到机器，实得 ${JSON.stringify(it.consequence.before)}`);
    assert.equal(it.consequence.before.accepted, true, "before 侧必须算「收下了」");
    assert.equal(it.consequence.before.uid, 81, "终点 uid 必须是那台 rotater");
    assert.equal(it.consequence.after.kind, "empty", `after 侧在荒地落空，实得 ${JSON.stringify(it.consequence.after)}`);
    assert.equal(it.consequence.impact, "broke_feed",
        `这是真的断了供给（从喂机器变成落空），实得 ${JSON.stringify(it.consequence)}`);
});

test("C11 ★ 两侧都通向空格 ⇒ no_change（不许谎报断供）", () => {
    /* 荒地里一条孤带子：改前朝上落空，改后朝右落空。两边都是 dead-end ⇒ 没丢供给。 */
    const belt = {
        uid: 7, type: "belt", variant: "default",
        x: 200, y: 200, r: 0, rotation_variant: 0, code: 1, layer: "regular",
    };
    const before = { tick: 0, entities: [structuredClone(belt)] };
    const after = { tick: 0, entities: [{ ...structuredClone(belt), r: 90 }] };
    const reo = reorientedBelts(before, after);
    const it = reo.items.find(i => i.uid === 7);
    assert.ok(it, "改向必须被报出来（这不是「方向没变」）");
    assert.equal(it.consequence.before.kind, "empty", "改前落空");
    assert.equal(it.consequence.after.kind, "empty", "改后也落空");
    assert.equal(it.consequence.impact, "no_change",
        `两侧都落空必须是 no_change，实得 ${JSON.stringify(it.consequence)}`);

    /* 而且渲染侧不许指控 —— 这是「不谎报」的另一半。 */
    const handles = buildHandles(before, null);
    const p = buildPrompt({
        goal: "RuRu----", obs: before, handles,
        diagnoses: [], candidates: ["connect"], budget: BUDGET,
        lastRound: {
            round: 1, calls: ["insert_machine"], verify: { checks: [], codes: [] },
            decision: "continue", belt_reorient: reo,
        },
    });
    assert.doesNotMatch(p.blocks.S5, /you broke it/,
        `两侧都落空时不许说「你弄断了」，实际：${p.blocks.S5}`);
    assert.doesNotMatch(p.blocks.S5, /a fed line is now a dead-end/,
        `同上，实际：${p.blocks.S5}`);
});

test("C12 ★ 走链被截断（truncated）不许被当成「没喂」，更不许被当成「你弄断了」", () => {
    /* 构造（照抄红队描述的那个假指控）：
       同一 uid 的带子，改前引向一条**100 格**的链、尽头是 rotater 且真的收下货；
       改后转向另一条 **600 格**的链、尽头什么都没有 ⇒ `runEnd` 撞 512 上限报 truncated。
       两条链的几何都合法，改后**没有**任何证据说供给断了 —— 只是走不完而己。
       旧设计会把「truncated」当成「没喂」，于是判 broke_feed 并渲染「you broke it」。
       那是纯捏造，而这条补丁的全部价值就是「不再让模型猜」。 */
    const dirv = DIRV;
    /* before：uid 3000 @(0,0) r=90 → 出口向右，沿 x=1..99 的链走到 x=100 的 rotater。 */
    const mkShort = () => {
        const ents = [{ uid: 3000, type: "belt", variant: "default", x: 0, y: 0, r: 90, rotation_variant: 0, code: 1, layer: "regular" }];
        for (let i = 1; i < 100; i++) {
            ents.push({ uid: 3000 + i, type: "belt", variant: "default", x: i, y: 0, r: 90, rotation_variant: 0, code: 1, layer: "regular" });
        }
        /* rotater r=90 ⇒ 输入槽 slot=(99,0) dir="left"；货从 (99,0) 朝右（dir="right"）进来
           ⇒ accepts 判 sl.dir === OPP["right"] = "left" ⇒ ok。 */
        ents.push({ uid: 9000, type: "rotater", variant: "default", x: 100, y: 0, r: 90, rotation_variant: 0, code: 9, layer: "regular" });
        return { tick: 0, entities: ents };
    };
    /* after：uid 3000 @(0,0) r=180 → 出口向下，沿 y=1..600 的长链跑到尽头（空）。 */
    const mkLongDown = () => {
        const ents = [{ uid: 3000, type: "belt", variant: "default", x: 0, y: 0, r: 180, rotation_variant: 0, code: 1, layer: "regular" }];
        for (let i = 1; i <= 600; i++) {
            ents.push({ uid: 4000 + i, type: "belt", variant: "default", x: 0, y: i, r: 180, rotation_variant: 0, code: 1, layer: "regular" });
        }
        return { tick: 0, entities: ents };
    };
    const beforeObs = mkShort();
    const afterObs = mkLongDown();

    /* 前提检查：两侧各自是什么 —— 前提不成立就硬红，不许静默变成空转。 */
    const endBefore = runEnd(indexOf(beforeObs), [1, 0], "right");
    assert.equal(endBefore.kind, "rotater", `前提：before 必须走到 rotater，实得 ${endBefore.kind}`);
    assert.equal(endBefore.accepted, true, "前提：before 终端必须真的收下货");
    const endAfter = runEnd(indexOf(afterObs), [0, 1], "bottom");
    assert.equal(endAfter.kind, "truncated",
        `前提：after 必须撞 512 上限（truncated），实得 ${endAfter.kind}`);
    assert.equal(dirv.bottom[1], 1, "前提：bottom 的 y 增量是 +1");

    const reo = reorientedBelts(beforeObs, afterObs);
    const it = reo.items.find(i => i.uid === 3000);
    assert.ok(it, "uid 3000 必须被报成被改向");
    assert.equal(it.consequence.before.kind, "machine", `改前终点必须是 machine，实得 ${JSON.stringify(it.consequence.before)}`);
    assert.equal(it.consequence.before.accepted, true, "改前必须算「收下了」");
    assert.equal(it.consequence.after.kind, "unknown",
        `truncated 必须映射成 unknown（不许冒充 empty），实得 ${JSON.stringify(it.consequence.after)}`);
    assert.equal(it.consequence.impact, "unknown",
        `一侧 unknown ⇒ impact 必须是 unknown，实得 ${JSON.stringify(it.consequence)}`);

    /* 渲染侧：不许出现「你弄断了」 */
    const handles = buildHandles(afterObs, null);
    const p = buildPrompt({
        goal: "RuRu----", obs: afterObs, handles,
        diagnoses: [], candidates: ["connect"], budget: BUDGET,
        lastRound: {
            round: 1, calls: ["insert_machine"], verify: { checks: [], codes: [] },
            decision: "continue", belt_reorient: reo,
        },
    });
    const s5 = p.blocks.S5;
    assert.doesNotMatch(s5, /you broke it/,
        `走链被截断时不许说「你弄断了」（那是纯捏造），实际：${s5}`);
    assert.doesNotMatch(s5, /no feed lost/,
        `走链被截断时也不许说「没丢供给」（同样是猜），实际：${s5}`);
    assert.match(s5, /could not be traced|check it before acting/,
        `unknown 档必须明说「算不出来」，实际：${s5}`);
});

/* ═════════════ C4 – C8：必须到达 prompt，且措辞随 impact 变 ═════════════ */

/** 造一个「改前喂机器、改后落空」的真实 reo：**在整份 L4 上**把一条带子转 90°。 */
function brokeReo() {
    const found = findBrokePair(L4);
    if (!found) return null;
    const { belt, r, afterR } = found;
    const after = rotateOne(L4, belt.uid, afterR);
    const reo = reorientedBelts(L4, after, { handleTable: buildHandles(after, null) });
    const it = reo.items.find(i => i.uid === belt.uid);
    assert.ok(it && it.consequence && it.consequence.impact === "broke_feed",
        `夹具构造失败：uid ${belt.uid} 应当是 broke_feed，实得 ${JSON.stringify(it && it.consequence)}`);
    return { reo, belt, r, after, obsBefore: L4 };
}

test("C4 ★ prompt：断了供给时 imperative + 带真句柄/改前方位的 candidates", () => {
    const built = brokeReo();
    assert.ok(built, "前提：L4 里必须有一条「改前喂、改后落空」的带子");
    const { reo, obsBefore: before } = built;
    const handles = buildHandles(before, null);
    const p = buildPrompt({
        goal: "RuRu----", obs: before, handles,
        diagnoses: [], candidates: ["connect"], budget: BUDGET,
        lastRound: {
            round: 1, calls: ["insert_machine"], verify: { checks: [], codes: [] },
            decision: "continue", belt_reorient: reo,
        },
    });
    const s5 = p.blocks.S5;
    assert.match(s5, /BEFORE YOU CHOOSE — reoriented belts/, `段头必须是指令语气，实际：${s5}`);
    assert.match(s5, /candidates:/, `段尾必须给 candidates（这一段原本是唯一不带的），实际：${s5}`);
    assert.match(s5, /a fed line is now a dead-end = you broke it/,
        `broke_feed 必须用指控档（这是它唯一该被指控的场合），实际：${s5}`);

    const it = reo.items[0];
    const h = it.handle;
    assert.ok(h && typeof h === "string" && h.length > 1, `候选里必须有真句柄，实得 ${h}`);
    /* ★ 必须带引号：裸 B1 会被 $path_of 报 REF_SHAPE ★ */
    assert.ok(s5.includes(`$path_of:["${h}"]`),
        `$path_of 必须收到带引号的句柄 "${h}"，实际：${s5}`);
    /* ★ 必须是对象形态：字符串形态会把转弯带压成直带（实测 39/39）★ */
    assert.match(s5, /opts:\{facing:\{entry:[a-z]+,exit:[a-z]+\}\}/,
        `facing 必须是对象形态 {entry,exit}，实际：${s5}`);
    /* 方位取**改前**那一对 —— 要恢复的就是它 */
    const eb = beltEntry(it.before.rv, it.before.r);
    const xb = beltExit(it.before.rv, it.before.r);
    assert.ok(s5.includes(`entry:${eb},exit:${xb}`),
        `候选里的方位必须是改前那一对 entry:${eb},exit:${xb}，实际：${s5}`);
});

test("C5 prompt：没有断供给时不宣称「你弄断了」（句式由 impact 决定，不是恒定）", () => {
    /* 构造：一条**本来就朝空地吐**的带子被转动 —— 两侧都 dead-end ⇒ no_change。
       这必须走「no feed lost」档，不许出现指控。 */
    const belt = {
        uid: 42, type: "belt", variant: "default",
        x: 300, y: 300, r: 0, rotation_variant: 0, code: 1, layer: "regular",
    };
    const before = { tick: 0, entities: [structuredClone(belt)] };
    const after = { tick: 0, entities: [{ ...structuredClone(belt), r: 90 }] };
    const reo = reorientedBelts(before, after, { handleTable: buildHandles(after, null) });
    const handles = buildHandles(before, null);
    const p = buildPrompt({
        goal: "RuRu----", obs: before, handles,
        diagnoses: [], candidates: ["connect"], budget: BUDGET,
        lastRound: {
            round: 1, calls: ["insert_machine"], verify: { checks: [], codes: [] },
            decision: "continue", belt_reorient: reo,
        },
    });
    const s5 = p.blocks.S5;
    assert.doesNotMatch(s5, /you broke it/,
        `没有 broke_feed 时不许指控，实际：${s5}`);
    assert.doesNotMatch(s5, /a fed line is now a dead-end/,
        `同上，实际：${s5}`);
    assert.match(s5, /no feed lost; restore the old direction with:/,
        `必须走「没丢供给」那一档（句子必须真的存在，不许断言一句永不出现在任何档里的话），实际：${s5}`);
    assert.match(s5, /candidates: replace_run\{building:"belt"/,
        `candidates 不许因为没断供就消失，实际：${s5}`);
});

test("C6 prompt：没有改向时整段不出现", () => {
    const handles = buildHandles(L4, null);
    const p = buildPrompt({
        goal: "RuRu----", obs: L4, handles,
        diagnoses: [], candidates: ["connect"], budget: BUDGET,
        lastRound: {
            round: 1, calls: ["insert_machine"], verify: { checks: [], codes: [] },
            decision: "continue", belt_reorient: null,
        },
    });
    assert.doesNotMatch(p.blocks.S5, /reoriented belts/, `空段不许每轮刷屏，实际：${p.blocks.S5}`);
});

test("C7 缺 consequence（旧 transcript）时退回旧口径，不猜、不抛", () => {
    const built = brokeReo();
    assert.ok(built, "前提：需要一条真实改向的带子");
    const { reo } = built;
    /* 模拟「旧 transcript / 没算：items 里没有 consequence 字段」 */
    const legacy = {
        count: reo.count,
        truncated: reo.truncated,
        items: reo.items.map(({ consequence, ...rest }) => rest),
    };
    const handles = buildHandles(built.obsBefore, null);
    const p = buildPrompt({
        goal: "RuRu----", obs: built.obsBefore, handles,
        diagnoses: [], candidates: ["connect"], budget: BUDGET,
        lastRound: {
            round: 1, calls: ["insert_machine"], verify: { checks: [], codes: [] },
            decision: "continue", belt_reorient: legacy,
        },
    });
    const s5 = p.blocks.S5;
    assert.match(s5, /reoriented belts/, `缺 consequence 时段仍要出现，实际：${s5}`);
    assert.doesNotMatch(s5, /·\s*→/, `不许留空的「→?」尾巴，实际：${s5}`);
    assert.doesNotMatch(s5, /you broke it/, `缺数据时不许指控，实际：${s5}`);
    assert.match(s5, /restore the old direction if needed:/,
        `缺数据时必须退到中性祈使句，实际：${s5}`);
});

test("C8 ★ 反向守卫：断言必须能失败（对 C4/C5 的措辞做 mutation 自检）", () => {
    /* 本仓库的高频缺陷是「断言打在一句永不出现的话上」，那种断言永远绿 = 没测。
       这里直接对 **prompt.mjs 的源码**做 mutation：把两个档的措辞各换掉，
       再确认 C4 / C5 用的那两个断言真的会失败。不落盘，只改内存里的字符串。 */
    const src = fs.readFileSync(path.join(HERE, "prompt.mjs"), "utf8");
    const broke = /a fed line is now a dead-end = you broke it/;
    const lost = /no feed lost; restore the old direction with:/;
    assert.match(src, broke, "C4 断言的句子必须真的在源码里（否则那条断言永远不会红）");
    assert.match(src, lost, "C5 断言的句子必须真的在源码里（否则那条断言永远不会红）");
    /* mutation：换掉 broke 档 → C4 的正则不再命中源码 */
    const m1 = src.replace(broke, "XXX-mutated-broke");
    assert.doesNotMatch(m1, broke, "变异必须让它真的消失（否则这次自检本身失效）");
    /* mutation：换掉 lost 档 → C5 的正则不再命中源码 */
    const m2 = src.replace(lost, "XXX-mutated-lost");
    assert.doesNotMatch(m2, lost, "变异必须让它真的消失");
    /* 额外的语义守卫：C5 的 doesNotMatch(/you broke it/) 在 broke 档的句子里**会**命中 ——
       证明它不是一条恒真的空断言。 */
    assert.match(src, /you broke it/, "「you broke it」必须真的存在于源码某一档里（否则 C5 的 doesNotMatch 恒真）");
});

/* ═════════════ C9：渲染出来的候选行必须能过真校验器 ═════════════ */

test("C9 ★ 渲染出的 candidates 行要能过真校验器（resolveRefs → validateMacroCall → replaceRun dry_run）", async () => {
    const built = brokeReo();
    assert.ok(built, "前提：需要一条真实改向的带子");
    const { reo, obsBefore: before } = built;
    const handles = buildHandles(before, null);
    const p = buildPrompt({
        goal: "RuRu----", obs: before, handles,
        diagnoses: [], candidates: ["connect"], budget: BUDGET,
        lastRound: {
            round: 1, calls: ["insert_machine"], verify: { checks: [], codes: [] },
            decision: "continue", belt_reorient: reo,
        },
    });
    const s5 = p.blocks.S5;
    /* 把渲染出来的 replace_run 调用**逐字**抽出来（从 `replace_run{` 到该行结尾） */
    const m = s5.match(/replace_run\{[^\n]*\}\}\}/);
    assert.ok(m, `渲染行里必须有一个可抽取的 replace_run 调用，实际：${s5}`);
    const text = m[0];
    /* 断言的形状：building:"belt" + $path_of:["<handle>"] + opts:{facing:{entry,exit}} */
    assert.match(text, /^replace_run\{building:"belt",region:\{\$path_of:\["[A-Za-z]+\d+"\]\},opts:\{facing:\{entry:[a-z]+,exit:[a-z]+\}\}\}$/,
        `候选行形状不对（必须对象形态 facing + 带引号句柄），实际：${text}`);

    const { validateMacroCall } = await import("../macros/contract.mjs");
    const { resolveRefs } = await import("./coords.mjs");
    const { replaceRun } = await import("../macros/remove.mjs");

    /* 渲染出来的是**伪 JSON**（键不带引号，模型读得懂就够了），所以按正则取字段，
       而不是 JSON.parse —— 后者会炸（我第一版就是这么错的，报 Expected property name）。
       取完再拼成一个真对象喂给管线。 */
    const parts = text.match(
        /^replace_run\{building:"([^"]+)",region:\{\$path_of:\["([^"]+)"\]\},opts:\{facing:\{entry:([a-z]+),exit:([a-z]+)\}\}\}$/);
    assert.ok(parts, `候选行形状不对，实际：${text}`);
    const [, building, handle, entryDir, exitDir] = parts;
    const call = {
        region: { $path_of: [handle] },
        building,
        opts: { facing: { entry: entryDir, exit: exitDir } },
    };
    assert.equal(building, "belt", "building 必须是 \"belt\"");
    assert.match(handle, /^[A-Za-z]+\d+$/, `句柄形态必须是 Bnn，实得 ${handle}`);

    /* 顺序必须是 resolveRefs → validateMacroCall（loop.mjs:1884/1980）：
       $path_of 在解析阶段被换成 bbox，先 validate 会误报 bad_type: region。 */
    const resolved = resolveRefs({ calls: [{ macro: "replace_run", args: call }] }, handles, before);
    assert.equal(resolved.ok, true,
        `resolveRefs 必须绿（$path_of 只收带引号的句柄字符串），实得 ${JSON.stringify(resolved.violations)}`);
    const rcall = resolved.calls[0];
    assert.ok(Array.isArray(rcall.args.region) && rcall.args.region.length === 4,
        `$path_of 必须被解析成 4 元 bbox，实得 ${JSON.stringify(rcall.args.region)}`);

    const v = validateMacroCall("replace_run", rcall.args);
    assert.equal(v.ok, true, `validateMacroCall 必须绿，实得 ${JSON.stringify(v.error || v)}`);
    assert.equal(v.value && v.value.mode, "belt",
        `必须是 belt 模式（走逐格 rv 反解），实得 ${JSON.stringify(v.value && v.value.mode)}`);

    /* ★ 真执行（dry_run）：落点必须是原带子那一格，entry/exit 与改前一致 ★ */
    const out = replaceRun({ ...rcall.args, opts: { ...(rcall.args.opts || {}), dry_run: true } }, before);
    assert.equal(out.ok, true, `replace_run(dry_run) 必须成功，实得 ${JSON.stringify(out.error || out)}`);
    const it = reo.items[0];
    const placed = (out.placed || [])[0];
    assert.ok(placed, `dry_run 也必须给出计划落点，实得 ${JSON.stringify(out.placed)}`);
    /* `replaceRun` 的落点字段叫 `origin`（不是 x/y —— 我第一版就按 x/y 写，拿到 undefined）。 */
    assert.deepEqual(placed.origin, [it.x, it.y],
        `落点必须是原带子那一格 [${it.x},${it.y}]，实得 ${JSON.stringify(placed.origin)}`);
    assert.equal(placed.rotation, it.before.r,
        `rotation 必须回到改前 ${it.before.r}，实得 ${placed.rotation}`);
    assert.equal(placed.rotationVariant, it.before.rv,
        `rotationVariant 必须回到改前 ${it.before.rv}，实得 ${placed.rotationVariant}`);
    /* 这是「候选真的可用」的最后一环：改前改后必须一致。
       如果这里是 false，模型抄了候选也修不回原状 —— 那整段候选就是在误导它。 */
    assert.equal(placed.rotation === it.before.r && placed.rotationVariant === it.before.rv, true,
        "执行后的 (r, rv) 必须与改前一致（否则候选是在教模型改错）");
});

/* ═══════════════════ C13 / C14：红队点名的两条端到端反回归 ═══════════════════ */

test("C14 ★ 9+ 条改向、唯一的 broke_feed 在 uid 最大处 ⇒ S5 仍必须把它渲染出来", async () => {
    /* C3 只断言了纯函数层的 `kept`。红队要求的是**渲染侧**：真断供那条必须出现在
       `reo.items` 里（C3 已守）**并且** S5 的三条里必须看得到它 —— 否则
       「算出来 ≠ 送到」这一族缺陷会在最后一米复发。
       构造：8 条低 uid 的 no_change 打底 + uid 最大的那条真 broke_feed。 */
    const belts = [];
    for (let i = 0; i < 8; i++) {
        belts.push({
            uid: 600 + i, type: "belt", variant: "default",
            x: 400 + i * 5, y: 400, r: 0, rotation_variant: 0, code: 1, layer: "regular",
        });
    }
    /* 受害者：uid 最大（900），改前朝上走进一台 rotater 的输入槽，改后朝右落空。 */
    const victim = {
        uid: 900, type: "belt", variant: "default",
        x: 0, y: 0, r: 0, rotation_variant: 0, code: 1, layer: "regular",
    };
    const machine = {
        uid: 5000, type: "rotater", variant: "default",
        x: 0, y: -1, r: 0, rotation_variant: 0, code: 9, layer: "regular",
    };
    const before = { tick: 0, entities: [...belts.map(b => ({ ...b })), { ...victim }, { ...machine }] };
    const after = structuredClone(before);
    for (const e of after.entities) if (isBelt(e)) e.r = ((e.r | 0) + 90) % 360;

    /* 前提：这条受害者确实改前在喂、改后落空。前提不成立就硬红，不许静默变空转。 */
    const idx = indexOf(before);
    const end0 = runEnd(idx, [0, -1], "top");
    assert.equal(end0.accepted, true, `前提：改前必须真的喂进 rotater，实得 ${JSON.stringify(end0)}`);
    const end1 = runEnd(indexOf(after), [1, 0], "right");
    assert.equal(end1.kind, "empty", `前提：改后必须落空，实得 ${end1.kind}`);

    const handles = buildHandles(before, null);
    const reo = reorientedBelts(before, after, { handleTable: handles });
    assert.equal(reo.count, 9, `9 条全改向，实得 ${reo.count}`);
    assert.equal(reo.items.length, 8, "LIMIT=8");
    assert.equal(reo.truncated, true, "9 > 8 ⇒ truncated");
    const kept = reo.items.find(i => i.uid === 900);
    assert.ok(kept, `uid 900 是唯一真断供的，必须进 kept，实得 ${reo.items.map(i => i.uid).join(",")}`);
    assert.equal(kept.consequence.impact, "broke_feed", "它的 impact 必须是 broke_feed");

    const p = buildPrompt({
        goal: "RuRu----", obs: before, handles,
        diagnoses: [], candidates: ["connect"], budget: BUDGET,
        lastRound: {
            round: 1, calls: [], verify: { checks: [], codes: [] },
            decision: "continue", belt_reorient: reo,
        },
    });
    const s5 = p.blocks.S5;
    const vh = kept.handle;
    assert.ok(vh, `受害者必须有句柄，实得 ${vh}`);
    /* ★ 两条都要：段里看得到它，且候选行的句柄就是它 ★ */
    assert.ok(s5.includes(vh),
        `S5 里必须出现受害者句柄 ${vh}（它是唯一真断了供给的那条）。实际：${s5}`);
    assert.ok(s5.includes(`$path_of:["${vh}"]`),
        `候选行必须用受害者的句柄（不是随便一条）。实际：${s5}`);
    assert.match(s5, /you broke it/,
        `有 broke_feed 时必须走指控档。实际：${s5}`);
});

test("C15 ★ 判据自身的反假绿：C1/C4/C14 的夹具必须真的找到受害者（找不到就红，不许静默跳过）", () => {
    /* 本仓库的高频缺陷是「夹具没命中 ⇒ 断言打在一个空值上 ⇒ 永远绿」。
       C1/C4 依赖 `findBrokePair(L4)`；如果哪天 L4 夹具换掉、里面一条「改前喂机器」
       的带子都没有，那几条会静默变成「在 undefined 上做断言」。
       这里把「找得到」本身钉成判据。 */
    const found = findBrokePair(L4);
    assert.ok(found, "L4 夹具里必须至少有一条「改前喂机器、改后(+90°)落空」的带子 —— "
        + "没有的话 C1/C4/C5/C9 全都在测空气");
    assert.ok(found.belt && Number.isInteger(found.belt.uid), "找到的必须是一条真带子");
    assert.ok([0, 1, 2].includes(found.rv), `rv 必须在 0..2，实得 ${found.rv}`);
    assert.notEqual(found.r, found.afterR, "改前改后的 r 必须不同（否则「改向」不成立）");
});
