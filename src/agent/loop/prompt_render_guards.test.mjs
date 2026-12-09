/**
 * `prompt.mjs` 的渲染侧守卫（T1 的 BELTS 段 / T2 的 replace_run 卡片 / T4 的 blocked 分支）。
 *
 * ## 这个文件为什么存在
 *
 * 这三处改动的数据都由**别的文件**产出（`verify.mjs` 的 `reorderedBelts` 后果字段、
 * `semantic.mjs` 的 `feed_sources_blocked`、`contract.mjs` 的 belt 形态）。
 * 渲染侧是最后一站，所以它必须能独立验：
 *
 *   ① 措辞随数据变（不是恒定的日志腔）；
 *   ② 缺数据时退回旧口径 —— **不猜、不抛、不留空的「→?」**；
 *   ③ 不撒谎：任一方向都不能断言一个算不出来的事实；
 *   ④ 送出去的候选行**真能跑**（过 resolveRefs → validateMacroCall → replaceRun）。
 *
 * ## 反向守卫
 *
 * 本仓库的高频缺陷是「断言打在一句永不出现的话上」—— 那种断言永远绿等于没测。
 * 所以 P8 对三处关键措辞做 **mutation 自检**：把源码里的那句话换掉，断言必须变红。
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { buildPrompt, PROMPT_RULES } from "./prompt.mjs";
import { buildHandles } from "./handles.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "../../..");
const SRC = path.join(HERE, "prompt.mjs");
const L4 = JSON.parse(fs.readFileSync(path.join(REPO, "test/fixtures/saves/L4-obs.json"), "utf8")).result;
const HANDLES = buildHandles(L4, null);
const BUDGET = { in_chars_max: 16000, prompt_tokens_max: 4600 };

/* ═══════════════ 通用夹具 ═══════════════ */

/** 一条「被改向」的条目（形状与 `verify.mjs#reorientedBelts` 一致）。 */
const beltItem = ({ uid = 1, handle = "B1", consequence } = {}) => {
    const it = {
        uid, handle, x: 0, y: 0,
        before: { r: 0, rv: 0 }, after: { r: 90, rv: 0 },
        entry: { before: "top", after: "right" },
        exit: { before: "bottom", after: "left" },
    };
    if (consequence !== undefined) it.consequence = consequence;
    return it;
};
const cons = (kind, { handle = null, accepted = null } = {}) =>
    ({ kind, handle, uid: handle ? 1 : null, hops: 2, accepted });

const renderReo = (items, { count = items.length } = {}) => buildPrompt({
    goal: "RuRu----", obs: L4, handles: HANDLES,
    diagnoses: [], candidates: ["replace_run", "connect"], budget: BUDGET,
    lastRound: {
        round: 1, calls: ["insert_machine"], verify: { checks: [], codes: [] },
        decision: "continue",
        belt_reorient: { count, items, truncated: count > items.length },
    },
}).blocks.S5;

/** MACHINE_STARVED 一条诊断的夹具。 */
const starved = ev => ([{
    code: "MACHINE_STARVED", layer: "L2", severity: "warn",
    subject: { handle: "S1", type: "stacker" }, slot: { role: "lower", index: 0 },
    expected: { fed: true }, observed: { fed: false },
    candidates: ["connect"], evidence: ev,
}]);
const renderDiag = diags => buildPrompt({
    goal: "RuRu----", obs: L4, handles: HANDLES,
    diagnoses: diags, candidates: ["connect", "replace_run"], budget: BUDGET,
    lastRound: null,
}).blocks.S4;

const PIGMENT = {
    want: ["purple"], on_map: ["green", "red"], must_mix: ["purple"],
};
const SOURCES = [
    { handle: "C8", type: "mixer", d: 7, disconnect: 0, mustMix: true },
    { handle: "C2", type: "cutter", d: 6, disconnect: 3 },
];

/* ═══════════════════════════ A. BELTS 段（T1） ═══════════════════════════ */

test("P1 ★ 断了供给 ⇒ 指控语气 + 带真句柄/改前方位的 candidates", () => {
    const s5 = renderReo([beltItem({
        consequence: { before: cons("machine", { handle: "C4", accepted: true }), after: cons("empty"), impact: "broke_feed" },
    })]);
    assert.match(s5, /BEFORE YOU CHOOSE — reoriented belts/, `段头必须是祈使句，实际：${s5}`);
    assert.match(s5, /feeds C4 → dead-ends/, `后果短语必须渲染出来，实际：${s5}`);
    assert.match(s5, /a fed line is now a dead-end = you broke it\. Restore:/, `断了就必须说清是断了，实际：${s5}`);
    /* 候选必须是**真的那一条**、带引号句柄、对象形态 facing、方位取改前那一对。
       （方位是裸枚举、不带引号：这一行是**伪** JSON 骨架，与 `replace_run{` 本身一样
         只是给人读的模板；同仓 `reorient_consequence.test.mjs` 的 C4/C9 也按这个形状断言。） */
    assert.match(s5, /candidates: replace_run\{building:"belt",region:\{\$path_of:\["B1"\]\},opts:\{facing:\{entry:top,exit:bottom\}\}\}/,
        `候选行必须可执行（$path_of 带引号 + facing 对象形态 + 改前方位），实际：${s5}`);
});

test("P2 ★ 没有断供给时不指控（句式由 impact 决定，不是恒定）", () => {
    /* 三档「没断」：restored / no_change / 全无 consequence。都不许出现 broke 的话。 */
    const cases = [
        ["restored", { before: cons("empty"), after: cons("machine", { handle: "C4", accepted: true }), impact: "restored_feed" }],
        ["no_change", { before: cons("empty"), after: cons("empty"), impact: "no_change" }],
        ["no_change-noport", { before: cons("machine", { handle: "L1", accepted: false }), after: cons("empty"), impact: "no_change" }],
    ];
    for (const [label, c] of cases) {
        const s5 = renderReo([beltItem({ consequence: c })]);
        assert.doesNotMatch(s5, /you broke it/, `[${label}] 没有真的断供给就不许指控，实际：${s5}`);
        assert.doesNotMatch(s5, /a fed line is now a dead-end/, `[${label}] 不许说「变成死端」，实际：${s5}`);
        /* candidates 不因没断供而消失 —— 它同时是「恢复原方向」的动作 */
        assert.match(s5, /candidates: replace_run\{building:"belt"/, `[${label}] candidates 必须仍在，实际：${s5}`);
    }
    /* 至少有一档真的走了 `no feed lost;` 这句（否则上面三条 could 只是「都没说话」） */
    const okS5 = renderReo([beltItem({
        consequence: { before: cons("empty"), after: cons("empty"), impact: "no_change" },
    })]);
    assert.match(okS5, /no feed lost; restore the old direction with:/,
        `确认没丢供给时应当明说，实际：${okS5}`);
});

test("P3 ★ unknown 不许伪装成「没丢供给」（红队要求的第四档）", () => {
    /* verify 侧即使把 impact 写成 broke_feed，只要有一侧是 unknown，渲染层也必须降级 ——
       「走链被截断」不等于「你弄断了」，也不等于「没断」。 */
    const s5 = renderReo([beltItem({
        consequence: {
            before: cons("machine", { handle: "C4", accepted: true }),
            after: cons("unknown"),
            impact: "broke_feed",
        },
    })]);
    assert.doesNotMatch(s5, /you broke it/, `一侧算不出来时不许指控，实际：${s5}`);
    assert.doesNotMatch(s5, /no feed lost/, `一侧算不出来时也不许说「没丢」，实际：${s5}`);
    assert.match(s5, /could not be traced; check it before acting:/,
        `必须走「算不出来」那一档，实际：${s5}`);
});

test("P4 缺 consequence 时退回旧口径，不猜、不抛、不留空尾巴", () => {
    /* 旧 transcript：条目里根本没有 consequence 字段 */
    const bare = renderReo([beltItem()]);
    assert.match(bare, /BEFORE YOU CHOOSE — reoriented belts/, `段仍要出现，实际：${bare}`);
    assert.doesNotMatch(bare, /·\s*→/, `不许留一个空的「· →」，实际：${bare}`);
    assert.doesNotMatch(bare, /you broke it/, `没有数据就不许指控，实际：${bare}`);
    assert.match(bare, /restore the old direction if needed:/, `中性祈使句，实际：${bare}`);

    /* 两侧都 null（算了但两侧都算不出来）—— 与「缺字段」同一个待遇 */
    const nulls = renderReo([beltItem({ consequence: { before: null, after: null, impact: "unknown" } })]);
    assert.doesNotMatch(nulls, /·\s*\? →/, `两侧都缺时不许渲染「? → ?」，实际：${nulls}`);
    assert.match(nulls, /restore the old direction if needed:/, `仍是中性档，实际：${nulls}`);
});

test("P4b 算了但算不出来 ⇒ 说 `untraced`，不许退成 `?`（与「没测」是两件事）", () => {
    /* `kind:"unknown"` 是 verify 真的走了链没走通；`?` 与「没有 consequence 字段」
       长得一样。模型对这两种状态该做的事不同（前者去查，后者不用）。 */
    const s5 = renderReo([beltItem({
        consequence: { before: cons("unknown"), after: cons("unknown"), impact: "unknown" },
    })]);
    assert.match(s5, /· untraced → untraced/, `算不出来必须明写成 untraced，实际：${s5}`);
    assert.doesNotMatch(s5, /·\s*\?/, '不许出现裸的 "?" 后果，实际：' + s5);
});

test("P5 ★ 断了供给的那条必须排在前面（排序不能把真事故挤到第 4 位）", () => {
    const items = [
        beltItem({ uid: 1, handle: "B1", consequence: { before: cons("empty"), after: cons("empty"), impact: "no_change" } }),
        beltItem({ uid: 2, handle: "B2", consequence: { before: cons("empty"), after: cons("empty"), impact: "no_change" } }),
        beltItem({ uid: 3, handle: "B3", consequence: { before: cons("machine", { handle: "C9", accepted: true }), after: cons("empty"), impact: "broke_feed" } }),
        beltItem({ uid: 4, handle: "B4", consequence: { before: cons("empty"), after: cons("empty"), impact: "no_change" } }),
    ];
    const s5 = renderReo(items);
    const lines = s5.split("\n").filter(l => l.startsWith("  · B"));
    assert.equal(lines.length, 3, `只渲染 3 条，实际：${lines.length}`);
    assert.match(lines[0], /^  · B3/, `断了供给的必须排第 1，实际：${lines.join(" | ")}`);
    /* 被挤掉的必须如实计数 */
    assert.match(s5, /\(\+1 more\)/, `第 4 条之后要折成 (+N more)，实际：${s5}`);
});

test("P6 没有改向时整段不出现（空段不许每轮刷屏）", () => {
    const p = buildPrompt({
        goal: "RuRu----", obs: L4, handles: HANDLES,
        diagnoses: [], candidates: ["connect"], budget: BUDGET,
        lastRound: { round: 1, calls: ["insert_machine"], verify: { checks: [], codes: [] }, belt_reorient: null },
    });
    assert.doesNotMatch(p.blocks.S5, /reoriented belts/, `没有改向就不该出现这一段，实际：${p.blocks.S5}`);
});

/* ═══════════════════════════ B. 候选行必须真能跑 ═══════════════════════════ */

test("P7 ★ 渲染出来的候选行要过真管线（resolveRefs → validateMacroCall → replaceRun dry_run）", async () => {
    /* 用一条**真的**改向带子（借 L4 的 B15），这样 $path_of 解析出来是那可用的 bbox。 */
    const victim = L4.entities.find(e => e.type === "belt" && e.x === -6 && e.y === -3);
    assert.ok(victim, "前提：L4 里要有 (-6,-3) 那条带子（夹具换了就该红，不许静默绿）");
    const before = { tick: 0, entities: structuredClone(L4.entities) };
    const after = { tick: 0, entities: structuredClone(L4.entities) };
    const av = after.entities.find(e => e.uid === victim.uid);
    av.r = ((victim.r | 0) + 90) % 360;
    const handles = buildHandles(before, null);

    const { reorientedBelts } = await import("./verify.mjs");
    const reo = reorientedBelts(before, after, { handleTable: handles });
    assert.equal(reo.count, 1, `应当算出 1 条改向，实得 ${JSON.stringify(reo)}`);

    const s5 = buildPrompt({
        goal: "RuRu----", obs: before, handles,
        diagnoses: [], candidates: ["replace_run", "connect"], budget: BUDGET,
        lastRound: { round: 1, calls: ["insert_machine"], verify: { checks: [], codes: [] }, belt_reorient: reo },
    }).blocks.S5;

    const m = s5.match(/replace_run\{building:"belt",region:\{\$path_of:\["[A-Za-z]+\d+"\]\},opts:\{facing:\{entry:[a-z]+,exit:[a-z]+\}\}\}/);
    assert.ok(m, `候选行必须可被逐字抽取，实际：${s5}`);
    const text = m[0];

    /* 抽字段（渲染出来的是伪 JSON：键不带引号）。抽完拼成一个真对象喂管线。
       ⚠️ 不用 JSON.parse —— 那样会炸在 `region:{` 上（我第一版就这么错过）。 */
    const parts = text.match(
        /^replace_run\{building:"([^"]+)",region:\{\$path_of:\["([^"]+)"\]\},opts:\{facing:\{entry:([a-z]+),exit:([a-z]+)\}\}\}$/);
    assert.ok(parts, `候选行形状不对，实际：${text}`);
    const [, building, handle, entry, exit] = parts;
    assert.equal(building, "belt", 'building 必须是 "belt"（唯一的 rv 修复路径）');
    assert.match(handle, /^[A-Za-z]+\d+$/, `句柄形态必须是 Bnn，实得 ${handle}`);

    const { resolveRefs } = await import("./coords.mjs");
    const { validateMacroCall } = await import("../macros/contract.mjs");
    const { replaceRun } = await import("../macros/remove.mjs");

    const call = { region: { $path_of: [handle] }, building, opts: { facing: { entry, exit } } };
    /* 顺序必须是 resolveRefs → validateMacroCall（loop.mjs 的 1884/1980）：
       $path_of 在解析阶段换成 bbox，先 validate 会误报 bad_type: region。 */
    const resolved = resolveRefs({ calls: [{ macro: "replace_run", args: call }] }, handles, before);
    assert.equal(resolved.ok, true, `resolveRefs 必须绿（$path_of 只收带引号句柄），实得 ${JSON.stringify(resolved.violations)}`);
    const rcall = resolved.calls[0];
    assert.ok(Array.isArray(rcall.args.region) && rcall.args.region.length === 4,
        `$path_of 必须解析成 4 元 bbox，实得 ${JSON.stringify(rcall.args.region)}`);

    const v = validateMacroCall("replace_run", rcall.args);
    assert.equal(v.ok, true, `validateMacroCall 必须绿，实得 ${JSON.stringify(v.error || v)}`);
    assert.equal(v.value && v.value.mode, "belt", `必须判成 belt 模式，实得 ${v.value && v.value.mode}`);

    const out = replaceRun({ ...rcall.args, opts: { ...(rcall.args.opts || {}), dry_run: true } }, before);
    assert.equal(out.ok, true, `replace_run(dry_run) 必须成功，实得 ${JSON.stringify(out.error || out)}`);
    const placed = (out.placed || [])[0];
    assert.ok(placed, `dry_run 也必须给出计划落点，实得 ${JSON.stringify(out.placed)}`);
    /* ⚠️ 宏返回的是 `origin`（BeltPlacement 的形状），不是 `x`/`y` —— 这是本文件第一版
       写错的地方：`placed.x` 恒 undefined，断言会以「落点是 [null,null]」的形式红。 */
    assert.deepEqual(placed.origin, [reo.items[0].x, reo.items[0].y],
        `落点必须是原带子那一格 ${JSON.stringify([reo.items[0].x, reo.items[0].y])}，实得 ${JSON.stringify(placed.origin)}`);
    assert.equal(placed.rotation, reo.items[0].before.r, `rotation 必须回到改前，实得 ${placed.rotation}`);
    assert.equal(placed.rotationVariant, reo.items[0].before.rv, `rv 必须回到改前，实得 ${placed.rotationVariant}`);
});

/* ═══════════════════════════ C. replace_run 卡片（T2） ═══════════════════════════ */

const cardOf = (opts = {}) => buildPrompt({
    goal: "RuRu----", obs: L4, handles: HANDLES,
    diagnoses: [], candidates: ["replace_run"],
    budget: opts.budget || { in_chars_max: 16000, prompt_tokens_max: 5300 },
    lastRound: null,
});

test("P8 ★ replace_run 卡片不许再说「belts are not a building here」", () => {
    const s2 = cardOf().blocks.S2;
    assert.doesNotMatch(s2, /belts are not a building here/,
        `那句话与 contract.mjs 的 mode="belt" 直接冲突，实际：${s2}`);
});

test("P9 legal values 要说出 belt 的真约束（整值，不是数组元素）", () => {
    const s2 = cardOf().blocks.S2;
    const line = s2.split("\n").find(l => l.startsWith("legal values:"));
    assert.ok(line, `卡片里必须有 legal values 行，实际：${s2}`);
    assert.match(line, /belt/i, `legal values 必须提到 belt，实际：${line}`);
    assert.match(line, /only entry/, `必须说出「整值」这个真约束，实际：${line}`);
});

test("P10 ★ belt 形态的写法只在 summary/legal values 里（O1：第二条 when: 已删）", () => {
    /* 2026-12-08（O1）：replace_run 的第二条 `when:`（belt 形态示例）已删除 ——
     * 它 236 字符的固定增量把 HUB stored / CAPACITY / 带子推过截断悬崖，
     * 违反了「加一段新信息永远不许让已有信息变少」。
     * 本测试锁三件事：① 只剩一条 when:；② 不再有可执行的 belt 示例；
     * ③ belt 形态的**约束**仍然在（删示例不许连真话一起删 —— 那正是 O1 与
     * 「把整段 belt 教学删光」的区别）。 */
    const s2 = cardOf({ budget: { in_chars_max: 16000, prompt_tokens_max: 5300 } }).blocks.S2;
    const card = s2.slice(s2.indexOf("### replace_run"));
    const whenLines = (card.match(/^when: .*$/gm) || []);
    assert.equal(whenLines.length, 1, `O1 之后 replace_run 只剩一条 when:，实际 ${whenLines.length} 条：\n${card}`);
    /* 示例形态（`"building":"belt"` 带引号的 JSON 骨架）不许再出现。
       summary 里的 `building="belt"`（等号散文）是另一回事，由下面第三条正守。 */
    assert.doesNotMatch(card, /"building":"belt"/, `不许再出现 belt 形态的可执行示例（那正是被删掉的那条）：\n${card}`);
    /* belt 形态的**约束**必须还在别处 —— 删示例不许连真话一起删 */
    assert.match(card, /building="belt" 保持每格拓扑/, `summary 必须仍然说出 belt 的语义`);
    assert.match(card, /"belt" must be the only entry/, `legal values 必须仍然说出「整值」约束`);
});

test("P11 4600 档连 when: 行都没有（真门控是 5000，与 O1 无关）", () => {
    const s2 = cardOf({ budget: { in_chars_max: 16000, prompt_tokens_max: 4600 } }).blocks.S2;
    const card = s2.slice(s2.indexOf("### replace_run"));
    const whenLines = (card.match(/^when: .*$/gm) || []);
    /* ★ 这条原本断言「4600 档不该出现 belt 那条 when:」—— O1 删掉那条之后它恒真，
       变成摆设。改成守**真的**门控：预算 <5000 时整段 when: 都不渲染
       （`buildPrompt` 的 `whenLinesOn = tokensMax >= 5000`）。 */
    assert.equal(whenLines.length, 0, `4600 档不该有任何 when: 行，实际 ${whenLines.length} 条`);
    /* 但 legal values 的修正**仍然在**（那是无条件的真话修正，与预算无关） */
    assert.doesNotMatch(s2, /belts are not a building here/);
    assert.match(card, /"belt" must be the only entry/, `4600 档也必须说出「整值」约束`);
});

test("P12 ★ contract 的 whenToUse[1] 在渲染层已无消费者（防复活）", async () => {
    const { MACRO_SPECS } = await import("../macros/contract.mjs");
    const w = MACRO_SPECS.replace_run.whenToUse;
    assert.ok(Array.isArray(w) && w.length >= 2, "契约里仍保留第二条 whenToUse（供未来复用）");
    assert.match(w[1], /belt/i, `whenToUse[1] 必须讲 belt 形态，实际：${w[1]}`);
    const s2 = cardOf({ budget: { in_chars_max: 16000, prompt_tokens_max: 5300 } }).blocks.S2;
    /* 这条是**反向**守卫：O1 删掉渲染后，契约里那句不该再出现在 prompt 里。
       若将来有人重新渲染它，这条会红，逼他同时把 P10 改回去 ——
       而不是让两条测试互相当摆设。 */
    assert.ok(!s2.includes(w[1].slice(0, 20)),
        `渲染层不该再印 whenToUse[1]（前 20 字：${w[1].slice(0, 20)}）`);
});

/* ═══════════════════════════ C2. 截断瀑布的「刀尖」：冻结 eviction 窗口（O1 的结构性补课） ═══════════════════════════ */

test("P20 ★ 冻结夹具：S2 固定内容 +17 字符就把 HUB stored 推下悬崖（纪律的结构性缺口）", () => {
    /* ## 这条测试为什么存在（O1 的 must_fix：docs/方法论总结.md 第 5/6 条）
     *
     * 仓库纪律是「加一段新信息永远不许让已有信息变少」，但 HUB stored 排在截断
     * 瀑布的最末端（`prompt.mjs` 的 s3HubStored 块用 `s1+user+2+text <= targetChars`
     * 的剩余硬空间判定，位于带子/机器表/CAPACITY 之后）。在 L4 夹具上实测，
     * `in_chars_max` 的刀尖位置是：
     *
     *   X = 10099..10116  HUB in + CAPACITY in + 带子 12/12（chars=10099）
     *   X = 10082         等价于「S2 固定内容 +17 字符」（同一 targetChars 下）
     *                     ⇒ HUB stored 整段消失（dropped-for-budget），CAPACITY 仍在
     *
     * 也就是说 +17 个固定字符就足以推掉 HUB stored —— 而 O1 删掉的第二条 when:
     * 是 237 字符（573/573 快照上 S2 差值单值）。O1 只是把这笔税退回来，
     * **并没有修掉这个结构**：下一次「加段教学文案」还会再次推过悬崖。
     *
     * 这条测试**冻结的是当前行为（characterization），不是理想行为**：
     *   · 它把刀尖的精确位置钉住 —— 截断瀑布一旦被重构（例如做「渲染后回检，
     *     让新段落自己让位」），这里的数字会变，测试会红，逼改动者同时更新
     *     这条注释与 `prompt.mjs` 的纪律说明，而不是静默漂移；
     *   · 它同时是**反面的可证伪断言**：如果哪天有人真的修好了结构（HUB 在
     *     slack=0 的窗口里也不再被 +17 推掉），这条会红 —— 那时应当把它
     *     改写成正向断言（「追加固定字节后 s3_hub_stored 与 s3_capacity 不许消失」），
     *     也就是裁判 must_fix 里建议的最终形态。
     *
     * ⚠️ 为什么现在不直接写成那个正向断言：O1 的实施范围只是「删一行」，
     *   结构闸（渲染后回检 / 让新段让位）是另一个显式改动；写成正向断言
     *   会立刻红，而它测的缺陷不是本提交引入的，也不在本提交的修复范围内。 */
    const at = (inCharsMax) => buildPrompt({
        goal: "RuRu----", obs: L4, handles: HANDLES,
        diagnoses: [], candidates: ["replace_run", "connect"],
        budget: { in_chars_max: inCharsMax, prompt_tokens_max: 10000 },
        lastRound: null,
    }).blocks;

    /* 刀尖之上：三段（HUB stored / CAPACITY / 带子）同时在场，带子 12/12 */
    const base = at(10099);
    assert.ok(base.s3_hub_stored, `前提：X=10099 时 HUB stored 必须在场（实际 dropped=${base.hub_stored_dropped}）`);
    assert.ok(base.s3_capacity, `前提：X=10099 时 CAPACITY 必须在场（实际 ${base.capacity_unavailable}）`);
    assert.equal(base.belts_shown, 12, `前提：X=10099 时带子应满额 12，实际 ${base.belts_shown}`);
    assert.equal(base.chars, 10099, `前提：X=10099 时应恰好用满（chars=${base.chars}）`);

    /* 刀尖之下 17 字符：等价于「S2 固定内容 +17」—— HUB stored 被推掉，CAPACITY 幸存 */
    const tight = at(10099 - 17);
    assert.equal(tight.s3_hub_stored, null,
        `冻结行为：slack 只有 0..17 字符时，+17 固定字符必须把 HUB stored 推掉 —— `
        + `如果这条红了，说明截断瀑布被重构了：请按上面注释改写本测试（理想形态是正向断言）`);
    assert.equal(tight.hub_stored_dropped, "dropped-for-budget",
        `被推掉的原因必须如实记为 dropped-for-budget，实际 ${tight.hub_stored_dropped}`);
    assert.ok(tight.s3_capacity, `冻结行为：同一窗口里 CAPACITY 仍然在场（它不是第一个被推掉的）`);
    assert.equal(tight.belts_shown, 12, `冻结行为：带子名额不受影响（带子优先是结构性的）`);
});

/* ═══════════════════════════ D. feed_sources blocked 分支（T4） ═══════════════════════════ */

test("P13 ★ 候选全失败时说清断点、不再印 nearest sources，且 feed_color 不丢", () => {
    const s4 = renderDiag(starved({
        feed_sources: [],
        feed_color: PIGMENT,
        feed_sources_blocked: { reason: "slot_has_belt_no_cargo", rejected: 17, fail_codes: { target_already_fed: 14 } },
    }));
    assert.doesNotMatch(s4, /nearest sources with a free output/,
        `置空后不许再印那份注定失败的推荐，实际：${s4}`);
    assert.match(s4, /this slot's cell already holds a belt with no cargo/,
        `必须说清断点在哪，实际：${s4}`);
    /* ★ 颜色上下文必须保住 —— 不拆 suffix 就是新增一批「颜色静默消失」★ */
    assert.match(s4, /this slot needs a PIGMENT — the goal needs purple/, `颜色上下文不许跟着消失，实际：${s4}`);
    assert.match(s4, /purple has NO ore — it can only come from a mixer cascade/, `must_mix 那句也必须在，实际：${s4}`);
    /* ★ 不许再给一条必被拒的指令 ★：connect 在该端口上恒报 target_already_fed */
    assert.doesNotMatch(s4, /nearest sources/, `不许出现残留的 sources 列表，实际：${s4}`);
});

test("P14 ★ reason=all_sources_rejected 时不许断言「这格上有一条带子」", () => {
    /* 红队实测：两种情况渲染出逐字相同的句子，等于对空格说它有带子。 */
    const s4 = renderDiag(starved({
        feed_sources: [], feed_color: PIGMENT,
        feed_sources_blocked: { reason: "all_sources_rejected", rejected: 1, fail_codes: { ambiguous_port: 1 } },
    }));
    assert.doesNotMatch(s4, /already holds a belt with no cargo/,
        `空格槽上不许断言它有带子，实际：${s4}`);
    assert.match(s4, /every candidate source failed the preflight/, `必须走另一档措辞，实际：${s4}`);
    assert.match(s4, /purple has NO ore/, `颜色上下文仍然要在，实际：${s4}`);
});

test("P15 ★ reason 缺失 / 未知时也不许断言具体形状（安全的一档）", () => {
    for (const blocked of [{}, { reason: "banana" }, true]) {
        const s4 = renderDiag(starved({ feed_sources: [], feed_color: PIGMENT, feed_sources_blocked: blocked }));
        assert.doesNotMatch(s4, /already holds a belt with no cargo/,
            `[${JSON.stringify(blocked)}] 认不出 reason 就不许断言世界事实，实际：${s4}`);
        assert.match(s4, /every candidate source failed the preflight/,
            `[${JSON.stringify(blocked)}] 必须退到不假设形状的那一档，实际：${s4}`);
    }
});

test("P16 非 blocked 路径逐字节不变（这是回归护栏）", () => {
    /* 金样：与改动前的渲染**全等**。攥死整行字面量，挡的是「顺手把 closure 搬出 if」
       这类看起来更干净的改法 —— 那会让大量 run 的 prompt 每份涨 ~200 字符。 */
    const s4 = renderDiag(starved({ feed_sources: SOURCES, feed_color: PIGMENT }));
    const want = "; this slot needs a PIGMENT — the goal needs purple; ore on this map: green/red"
        + ". ⚠️ purple has NO ore — it can only come from a mixer cascade,"
        + " so a miner of any other colour feeds the WRONG colour"
        + "; nearest sources with a free output: C8(mixer, 7格, 安全, 造缺失色), C2(cutter, 6格, 会切断3处)";
    assert.ok(s4.includes(want), `非 blocked 分支必须逐字节不变，缺：\n${want}\n实际：\n${s4}`);
});

test("P17 feed_sources 非空但 feed_sources_blocked 也在 ⇒ 以「有候选」为准（不丢真数据）", () => {
    /* 语义层若哪天同时给了两者（部分失败），渲染侧必须优先印能落地的那份。 */
    const s4 = renderDiag(starved({
        feed_sources: SOURCES, feed_color: PIGMENT,
        feed_sources_blocked: { reason: "slot_has_belt_no_cargo", rejected: 2, fail_codes: {} },
    }));
    assert.match(s4, /nearest sources with a free output: C8\(mixer/, `有候选就必须印候选，实际：${s4}`);
    assert.doesNotMatch(s4, /already holds a belt with no cargo/, `有候选时不许说断点，实际：${s4}`);
});

test("P18 blocked 分支里不许出现坐标形态", () => {
    const s4 = renderDiag(starved({
        feed_sources: [], feed_color: PIGMENT,
        feed_sources_blocked: { reason: "slot_has_belt_no_cargo", rejected: 17, fail_codes: {} },
    }));
    assert.doesNotMatch(s4, /\b-?\d+\s*,\s*-?\d+\b/, `渲染行里不许出现坐标，实际：${s4}`);
});

/* ═══════════════════════════ E. 反向守卫：断言必须能失败 ═══════════════════════════ */

test("P19 ★ mutation 自检：三处关键措辞被换掉后，对应的断言必须变红", async () => {
    const src = fs.readFileSync(SRC, "utf8");
    const tmp = path.join(HERE, `.tmp-prompt-mut-${process.pid}.mjs`);
    const mutants = [
        {
            label: "broke_feed 那一档（P1 / P2 依赖它）",
            from: "a fed line is now a dead-end = you broke it. Restore:",
            to: "nothing unusual here:",
            probe: s5 => assert.doesNotMatch(s5, /you broke it/),
        },
        {
            label: "unknown 那一档（P3 依赖它）",
            from: "one of these feeds could not be traced; check it before acting:",
            to: "no feed lost; restore the old direction with:",
            probe: s5 => assert.doesNotMatch(s5, /could not be traced/),
        },
        {
            label: "blocked 的那句（P13 依赖它）",
            from: "this slot's cell already holds a belt with no cargo",
            to: "check the slot",
            probe: s4 => assert.doesNotMatch(s4, /already holds a belt with no cargo/),
        },
    ];
    try {
        for (const mu of mutants) {
            assert.ok(src.includes(mu.from), `变异源必须真的存在（否则这条自检是假的）：${mu.from}`);
            fs.writeFileSync(tmp, src.split(mu.from).join(mu.to));
            const mod = await import(pathToFileURL(tmp).href + `?v=${encodeURIComponent(mu.label)}`);
            const H = buildHandles(L4, null);
            let probeText;
            if (mu.label.startsWith("blocked")) {
                probeText = mod.buildPrompt({
                    goal: "RuRu----", obs: L4, handles: H, diagnoses: starved({
                        feed_sources: [], feed_color: PIGMENT,
                        feed_sources_blocked: { reason: "slot_has_belt_no_cargo", rejected: 17, fail_codes: {} },
                    }), candidates: ["connect"], budget: BUDGET, lastRound: null,
                }).blocks.S4;
            } else if (mu.label.startsWith("unknown")) {
                probeText = mod.buildPrompt({
                    goal: "RuRu----", obs: L4, handles: H, diagnoses: [], candidates: ["replace_run"], budget: BUDGET,
                    lastRound: {
                        round: 1, calls: ["x"], verify: { checks: [], codes: [] },
                        belt_reorient: {
                            count: 1, truncated: false,
                            items: [beltItem({
                                consequence: {
                                    before: cons("machine", { handle: "C4", accepted: true }),
                                    after: cons("unknown"), impact: "broke_feed",
                                },
                            })],
                        },
                    },
                }).blocks.S5;
            } else {
                probeText = mod.buildPrompt({
                    goal: "RuRu----", obs: L4, handles: H, diagnoses: [], candidates: ["replace_run"], budget: BUDGET,
                    lastRound: {
                        round: 1, calls: ["x"], verify: { checks: [], codes: [] },
                        belt_reorient: {
                            count: 1, truncated: false,
                            items: [beltItem({
                                consequence: {
                                    before: cons("machine", { handle: "C4", accepted: true }),
                                    after: cons("empty"), impact: "broke_feed",
                                },
                            })],
                        },
                    },
                }).blocks.S5;
            }
            /* 变异体上，原来的断言必须不再成立 */
            mu.probe(probeText);
        }
    } finally {
        try { fs.unlinkSync(tmp); } catch { /* 已删 */ }
    }
});