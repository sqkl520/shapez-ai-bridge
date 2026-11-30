/**
 * loop/handles.mjs — 把 `obs` 变成**一张没有坐标系的图**：句柄表 + 短语。
 *
 * 这是阶段 2 唯一的「坐标系防火墙」（v2 §0 保留的第 2 条）：
 *   LLM 永远看不到 x / y / r / code / uid；它看到的只有 `B7 belt 上游=无 下游=C1.left 货=0 段=3`。
 *   「没人算坐标」由此从口号变成**结构性事实** —— 不是靠提示词要求它别算。
 *
 * ## 为什么句柄必须确定性编号
 *
 * 同一份 obs 跑两次，同一台机器必须拿到同一个句柄。否则：
 *   · 上一轮的诊断 `subject.handle=C1` 在下一轮指向另一台机器（诊断会指错对象）；
 *   · transcript 不可复现，`transcript_sha` 失去意义（验收判据 4 要求 5 次独立 run 可比）。
 *
 * 编号规则：**按 uid 升序，再按类型前缀分类，同类内从 1 递增**。
 *
 * ⚠️ 原来这里写的是「先按 (y,x) 排序」，并声称「新实体只在排序位置更靠前时才改变
 * 既有编号 —— 这是可接受的」。**那个判断是错的，代价极大：**
 *
 *   `buildHandles` 每轮都重建（`loop.mjs:3237`），而世界每轮都在变。
 *   (y,x) 排序下，放一台新机器就会让**所有序号整体平移**。
 *   实测（25 个 run 的 diagnose）：`B107` 指向过 **46 个**不同 uid，
 *   `B106` 指向过 **28 个**。模型上一轮记住「B106 朝向错」，下一轮 B106 已是
 *   另一条带子 —— 它继续修 B106，修的是别的东西。
 *
 *   uid 由游戏分配、**永不复用、不随世界变化**，按它排序才能保证「旧句柄仍指旧对象」。
 *   这才是「跨轮连续工作」真正需要的不变量。
 *
 * ## 依赖
 *   · `op-templates` 的 `footprint` —— `$bbox_of` 的并集必须含 2×1 机器的第二格
 *     （`coldstart_l4.test.mjs` 的反例：只用 origin 时 bbox 漏 (5,-13)，cutter 放不下）。
 *   · `verify_runtime.slotsOf` —— 槽位世界几何的**唯一**实现。本文件不复制它，
 *     否则「槽位」会有两份真值（这个项目已因两份真值出过 3 次事故）。
 *
 * 零依赖（只用 node 内置 + 仓库内的只读模块），无 IO。
 */
import crypto from "node:crypto";
import { templateByBuildingVariant } from "../../ai/op-templates.mjs";
import { DIRV, OPP, beltEntry, beltExit } from "../../ai/belt-rules.mjs";
import { slotsOf, beltRvOf } from "../verify_runtime.mjs";

/* ══════════════════════════════════════════════════════════════════════════
 * 1. 编号
 * ══════════════════════════════════════════════════════════════════════════ */

/** 类型 → 句柄前缀。顺序即同一 (y,x) 下的 tie-break 之外的第二关键字。 */
export const HANDLE_PREFIX = Object.freeze({
    hub: "H",
    cutter: "C",
    painter: "C",
    mixer: "C",
    stacker: "C",
    rotater: "C",
    miner: "M",
    belt: "B",
    underground_belt: "B",
    trash: "T",
    balancer: "L",
});
const FALLBACK_PREFIX = "X";

/** obs 对象 → 命名上下文。让「同一轮的同一份 obs」无论从哪里重建表
 *  （loop 轮首 / coords 复核 / verify）都拿到同一套编号。 */
const NAMING_OF_OBS = new WeakMap();

/** 把命名上下文绑定到这份 obs 上（loop 每轮轮首调用一次）。 */
export function bindNaming(obs, ctx) {
    if (obs && typeof obs === "object" && ctx && typeof ctx === "object") {
        NAMING_OF_OBS.set(obs, ctx);
        /* ★ 必须同时清掉 describeEntity 的表缓存 ★
         * `cachedTable` 按 obs 缓存 `buildHandles(obs, items)` 的结果。若它在
         * `bindNaming` **之前**被调用过（某个直接 `describeWorld(obs)` 的路径），
         * 它会先缓存一张**名次表**；之后同一个 obs 再问就拿到旧表 ——
         * 同一份 obs 出现两张句柄表，正是「跨轮指错对象」换了个入口。
         * 一行删除比「记得按绑定分桶」可靠。 */
        TABLE_CACHE.delete(obs);
    }
    return ctx;
}

/** @param {string} type */
export function prefixOf(type) {
    return HANDLE_PREFIX[type] || FALLBACK_PREFIX;
}

const KEY = c => `${c[0]},${c[1]}`;

/** 实体在排序里的比较器：先 (y,x)，再 type（保证同为 (y,x) 时也稳定），最后 uid。 */
/**
 * 实体排序：**按 uid**，不是按 (y,x)。
 *
 * ★★ 这不是风格问题，是一个已经造成几十次「无逻辑改动」的缺陷 ★★
 *
 * 原来是 `先 (y,x)，再 type，最后 uid`。而 `buildHandles` **每轮都重建**
 * （`loop.mjs:3237`），于是：**只要世界里有任何实体被增删，排序就变，所有序号整体平移。**
 *
 * 实测（2026-11-19，25 个 run 的 diagnose 事件）：
 *
 *   handle `B107` 在不同轮次指向过 **46 个不同的 uid**
 *   handle `B106` 指向过 **28 个**
 *
 * 也就是说：模型上一轮记住「B106 那条带子朝向错」，下一轮 `B106` 已经是
 * 另一条带子，而它继续「修 B106」—— 改的是完全不同的对象。
 * 这解释了为什么 `C1` 被点名 875 次、`B41` 575 次、`B106` 471 次却毫无进展：
 * **那些次数分散在几十个不同实体上。**
 *
 * 模型的判断没错，是这一层把它的意图映射到了错误的对象。
 *
 * 为什么改成 uid：uid 由游戏分配、**永不复用**、不随位置或数量变化。
 * 按它排序，同一台机器在任何一轮都拿到同一个序号 —— 这正是
 * 「同一份 obs 得到同一张表」之外真正需要的性质：**世界变了，旧句柄也不变**。
 *
 * 代价：编号不再与空间顺序对应，人读日志时看不出 B1 在哪。
 * 但 `desc` 里已经描述了上下游（`上游=C1.left`），定位靠它而不是靠序号。
 * 稳定性比可读性重要得多 —— 前者决定模型能不能连续工作。
 */
function cmpEntity(a, b) {
    return a.uid - b.uid;
}

/* ══════════════════════════════════════════════════════════════════════════
 * 2. footprint / 版本
 * ══════════════════════════════════════════════════════════════════════════ */

/**
 * 一个实体的世界占地格（origin + footprint 展开）。
 *
 * ⚠️ 非方形 footprint 在 rotation 90/270 时，上游会位移 origin（op-templates 的
 * `rotateCell` 对此直接抛「未实机验证」）。本函数**不猜**位移，只按 origin 展开，
 * 并在返回值里标 `assumed:true`。当前两张夹具里所有机器 r=0，所以这条不影响今天的判据；
 * 一旦遇到旋转的非方形机器，调用方应把它当成「bbox 可能偏一格」而不是权威。
 *
 * @param {{type:string, variant?:string, x:number, y:number, r?:number}} e
 * @returns {{cells:Array<[number,number]>, w:number, h:number, assumed:boolean}}
 */
export function footprintCells(e) {
    const tpl = templateByBuildingVariant(e.type, e.variant || "default");
    const [w, h] = tpl && Array.isArray(tpl.footprint) ? tpl.footprint : [1, 1];
    const cells = [];
    for (let dy = 0; dy < h; dy++) for (let dx = 0; dx < w; dx++) cells.push([e.x + dx, e.y + dy]);
    const rot = (((Math.round((Number(e.r) || 0) / 90) * 90) % 360) + 360) % 360;
    return { cells, w, h, assumed: rot % 180 !== 0 && w !== h };
}

/**
 * obs 的内容哈希（稳定序）。用途：
 *   · `version = tick|obs_hash` —— `OBS_STALE` 的判据（handle 表与当前世界是否同一份）；
 *   · transcript 里记 `world_hash`，但 hash **不足以**定位「谁消失了」——
 *     `UNDECLARED_DESTRUCTION` 必须由 loop 存 before/after 的 uid 集合（v2 §2.4）。
 *
 * 口径：只取**身份与几何**字段（uid/type/variant/x/y/r/rv/code），按 uid 升序拼接。
 * 不含 tick、不含 items、不含 region —— 那些不是世界内容。
 */
export function obsHash(obs) {
    const ents = (obs && obs.entities) || [];
    const rows = ents
        .map(e => [e.uid, e.type, e.variant || "default", e.x, e.y, e.r | 0,
            e.rotation_variant === undefined ? (e.code - 1) | 0 : e.rotation_variant | 0, e.code === undefined ? -1 : e.code])
        .sort((a, b) => a[0] - b[0])
        .map(r => r.join(","));
    return crypto.createHash("sha256").update(rows.join("\n")).digest("hex").slice(0, 16);
}

/* ══════════════════════════════════════════════════════════════════════════
 * 3. buildHandles
 * ══════════════════════════════════════════════════════════════════════════ */

/**
 * @typedef {object} HandleEntry
 * @property {string} handle  "B7" / "C1" / "H1" / ...
 * @property {number} uid
 * @property {string} type
 * @property {number} x
 * @property {number} y
 * @property {number} r
 * @property {number} rv        rotation_variant（缺失时由 code-1 推，仅 belt 有意义）
 * @property {number|null} code
 * @property {Array<[number,number]>} cells  footprint 展开格（确定序：先 y 再 x）
 * @property {string} desc      给 LLM 的短语（= describeEntity 的输出，**不含坐标**）
 */

/**
 * 建句柄表。**确定性**：同一份 obs 永远得到同一张表。
 *
 * @param {object} obs  obs 的 result（需 entities[]；tick 可缺）
 * @param {object|null} [items]  debug_items 的 result（只影响 `desc` 里的货量与段长，不影响编号）
 * @returns {{byHandle:Map<string,HandleEntry>, byUid:Map<number,string>, version:string,
 *            hubHandle:string|null, obsHash:string, tick:number|null, cellOf:Map<string,string>}}
 */
export function buildHandles(obs, items = null, naming) {
    const ents = ((obs && obs.entities) || []).slice().sort(cmpEntity);
    const byHandle = new Map();
    const byUid = new Map();
    const cellOf = new Map();        // "x,y" → handle（footprint 内任何一格都能查到本实体）
    const counts = Object.create(null);
    /* ★ 跨轮稳定编号（可选）★
     *
     * naming === undefined ⇒ 查该 obs 的绑定；没有绑定 ⇒ 名次编号（旧行为）。
     * 名次编号下「同一份 obs ⇒ 同一张表」成立（单测与失败指纹依赖它的确定性），
     * **但删除一个实体会让它后面所有同前缀实体的名次 −1** —— 句柄整体平移。
     * 实测（删 3 条低 uid 带子）：178 个存活实体里 159 个（89.3%）改了名。
     *
     * 给了命名上下文 ⇒ 存活实体沿用已分配的句柄，新实体拿 next[p]++。
     * 于是名字由「第一次见到它时分配」钉住，不随增删漂移。
     * 名字仍然短（B164 而非 B10003）：分配器按前缀连续发号，与名次编号同长。 */
    const bound = (naming === undefined && obs && typeof obs === "object") ? NAMING_OF_OBS.get(obs) : undefined;
    const ctx = (naming && typeof naming === "object") ? naming
        : (bound && typeof bound === "object" ? bound : null);
    if (ctx) {
        if (!(ctx.byUid instanceof Map)) ctx.byUid = new Map();
        if (!ctx.next || typeof ctx.next !== "object") ctx.next = Object.create(null);
    }
    let hubHandle = null;

    for (const e of ents) {
        const p = prefixOf(e.type);
        let handle;
        if (ctx) {
            const prev = ctx.byUid.get(e.uid);
            if (typeof prev === "string" && prev[0] === p) handle = prev;
            else {
                ctx.next[p] = (ctx.next[p] || 0) + 1;
                handle = `${p}${ctx.next[p]}`;
                ctx.byUid.set(e.uid, handle);
            }
        } else {
            counts[p] = (counts[p] || 0) + 1;
            handle = `${p}${counts[p]}`;
        }
        const fp = footprintCells(e);
        const rv = typeof e.rotation_variant === "number"
            ? e.rotation_variant
            : (typeof e.code === "number" && e.type === "belt" ? e.code - 1 : 0);
        const entry = {
            handle, uid: e.uid, type: e.type, variant: e.variant || "default",
            x: e.x, y: e.y, r: e.r | 0, rv,
            code: typeof e.code === "number" ? e.code : null,
            cells: fp.cells,
        };
        byHandle.set(handle, entry);
        byUid.set(e.uid, handle);
        for (const c of fp.cells) if (!cellOf.has(KEY(c))) cellOf.set(KEY(c), handle);
        if (e.type === "hub" && hubHandle === null) hubHandle = handle;
    }

    const hash = obsHash(obs);
    const tick = obs && typeof obs.tick === "number" ? obs.tick : null;
    const table = {
        byHandle, byUid, cellOf, hubHandle, obsHash: hash, tick,
        version: `${tick === null ? "tick?" : tick}|${hash}`,
    };

    /* 免费补上 `desc`：prompt.mjs（S3 段）只读 `handle/type/variant/desc` 四个字段，
       没有 desc 就只剩「B7 belt」，LLM 看不出上下游。这里在**建表时**填好，
       而不是让 prompt 自己去推导（那会让 prompt 也需要 slotsOf 与路径索引 = 第二份几何真值）。
       注意 desc 与 describeEntity 是**同一份输出**（同一函数，不是两套实现）。 */
    for (const e of ents) {
        const h = byUid.get(e.uid);
        if (h) byHandle.get(h).desc = describeEntity(e, obs, items, table);
    }
    return table;
}

/* ══════════════════════════════════════════════════════════════════════════
 * 4. resolveHandle / bboxOf
 * ══════════════════════════════════════════════════════════════════════════ */

/** 句柄形态：1–2 个大写字母 + 1–3 位数字（与 v1 §3.1 的 HANDLE 文法一致）。 */
export const HANDLE_RE = /^[A-Z]{1,2}[0-9]{1,3}$/;

/**
 * 句柄 → 实体（`HandleEntry`）。不存在或形态不对返回 null —— **不抛**，
 * 因为「LLM 幻觉了一个句柄」是**数据问题**（要转成 `OBS_STALE`），不是程序错误。
 *
 * @param {ReturnType<typeof buildHandles>} table
 * @param {string} h
 * @returns {HandleEntry|null}
 */
export function resolveHandle(table, h) {
    if (!table || typeof h !== "string" || !HANDLE_RE.test(h)) return null;
    return table.byHandle.get(h) || null;
}

/**
 * `$bbox_of(handles)` → 闭区间 bbox `[x0,y0,x1,y1]`。
 *
 * 按 **origin + footprint 并集**算，不是只看 origin 点：
 * 一台 2×1 的 cutter 占地含 (x+1,y)，只看 origin 会让 region 少一格，
 * `replace_run` 报「region 太小，放不下 2×1」（`coldstart_l4.test.mjs` 的反例即此）。
 *
 * @param {Array<number|string>} uids  实体 uid（也接受句柄，需给第三参）
 * @param {object} obs
 * @param {object|null} [table]  给句柄形态时必须提供
 * @returns {[number,number,number,number]}
 * @throws uid 不在世界（这是**程序错误**：调用方应先用 resolveHandle 判过）
 */
export function bboxOf(uids, obs, table = null) {
    const list = Array.isArray(uids) ? uids : [uids];
    if (!list.length) throw new Error("$bbox_of: 空列表 —— 空集没有包围盒（不要返回 [0,0,0,0] 那种假值）");
    /* obs 必须是 obs（带 entities），不是 entities 数组：传数组时 entry.uid 取不到，
       会得到「uid X 不在世界」这种把人引向错误方向的报错。 */
    const ents = obs && Array.isArray(obs.entities) ? obs.entities
        : (Array.isArray(obs) ? (() => { throw new Error("$bbox_of: 第二个参数是 obs（{entities:[…]}），不是 entities 数组"); })()
            : []);
    const byUid = new Map(ents.map(e => [e.uid, e]));
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const u of list) {
        let e = null;
        if (typeof u === "number") e = byUid.get(u) || null;
        else if (table) {
            const h = resolveHandle(table, u);
            e = h ? byUid.get(h.uid) || null : null;
        }
        if (!e) throw new Error(`$bbox_of: ${typeof u === "number" ? `uid ${u}` : `句柄 ${u}`} 不在世界`);
        const fp = footprintCells(e);
        x0 = Math.min(x0, e.x); y0 = Math.min(y0, e.y);
        x1 = Math.max(x1, e.x + fp.w - 1); y1 = Math.max(y1, e.y + fp.h - 1);
    }
    return [x0, y0, x1, y1];
}

/**
 * `$path_of(handles)` → **这些句柄所指实体的精确格集**，外加它能不能投影成矩形。
 *
 * 为什么需要它（第三轮真 LLM 实验的直接产物，`EXPERIMENT-COLDSTART.md` §15）：
 *   `$bbox_of` 给的是**最小外接矩形**，而 `replace_run.region` 要的是**恰好那几格**。
 *   当链拐弯（L 形）或两条链并行时，矩形会顺带框进没被指名的格子 ——
 *   实测 5 次里 #1 `occupied`、#3 `not_a_run`、#5 `precondition_failed` 全是这个来源。
 *
 * 语义（精确，不含近似）：
 *   · `cells`      = 按**输入顺序**展开每个实体的 footprint 格（不是 bbox，不补洞）；
 *   · `region`     = 覆盖这组格的**最小**闭区间矩形；
 *   · `contiguous` = 这组格**恰好填满**那个矩形（无空洞、无重复）。
 *   三者一起给，但**调用方不该把整个对象交给宏**：宏的 region 只吃 4 元 bbox。
 *   投影规则在 `coords.mjs`（region ← 只有 contiguous 才允许；cells ← 永远精确）。
 *
 * ⚠️ 诚实边界：`contiguous` 只判「格集是否填满自己的外接矩形」，**不判拓扑**。
 *    两条互不相邻但在矩形里恰好铺满的带子（例如并排 2×2）会被判 contiguous —
 *    这对 `replace_run` 是正确的（它要的就是一块地），但「这是不是同一条链」
 *    不在本算子的职责里（那要 `debug_items.paths`，本算子零 IO）。
 *
 * ⚠️ 另一个必须写出来的边界（第三轮实验 #5 的真实复盘）：
 *    `$path_of` 修的是**「矩形比点名的格多」**这一类失败（#1 occupied / #3 not_a_run /
 *    #5 的部分成因）。它**不**修「region 只有 1 格宽、2×1 机器放不下」——那种情况下
 *    `$path_of` 与 `$bbox_of` 给出**完全相同**的 region（实测 #5 的 7 格直线链就是
 *    contiguous:true、与 bbox 逐位相等）。所以「#5 会被 $path_of 救活」是**错的**：
 *    它救的是同一段链的拐弯/并排形态，不是窄 region 本身。
 *
 * @param {Array<number|string>} uids 实体 uid（也接受句柄，需给第三参）
 * @param {object} obs
 * @param {object|null} [table]
 * @returns {{cells:Array<[number,number]>, region:[number,number,number,number],
 *            contiguous:boolean, area:number, holes:Array<[number,number]>, unique:number}}
 * @throws 空列表 / uid 不在世界（程序错误：调用方应先用 resolveHandle 判过）
 */
export function pathOf(uids, obs, table = null) {
    const list = Array.isArray(uids) ? uids : [uids];
    if (!list.length) throw new Error("$path_of: 空列表 —— 空集没有格集（不要返回空数组假装成功）");
    const ents = obs && Array.isArray(obs.entities) ? obs.entities
        : (Array.isArray(obs) ? (() => { throw new Error("$path_of: 第二个参数是 obs（{entities:[…]}），不是 entities 数组"); })()
            : []);
    const byUid = new Map(ents.map(e => [e.uid, e]));
    const cells = [];
    for (const u of list) {
        let e = null;
        if (typeof u === "number") e = byUid.get(u) || null;
        else if (table) {
            const h = resolveHandle(table, u);
            e = h ? byUid.get(h.uid) || null : null;
        }
        if (!e) throw new Error(`$path_of: ${typeof u === "number" ? `uid ${u}` : `句柄 ${u}`} 不在世界`);
        for (const c of footprintCells(e).cells) cells.push(c);
    }
    const xs = cells.map(c => c[0]), ys = cells.map(c => c[1]);
    const region = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
    const area = (region[2] - region[0] + 1) * (region[3] - region[1] + 1);

    const seen = new Set();
    const dupes = [];
    for (const c of cells) {
        const k = KEY(c);
        if (seen.has(k)) dupes.push(c);
        seen.add(k);
    }
    /* 空洞：矩形内没被覆盖的格（只取前 8 个，用于报错；不改变判据） */
    const holes = [];
    for (let y = region[1]; y <= region[3] && holes.length < 8; y++) {
        for (let x = region[0]; x <= region[2] && holes.length < 8; x++) {
            if (!seen.has(KEY([x, y]))) holes.push([x, y]);
        }
    }
    /* contiguous 的判据同时管住两种「不能投影成矩形」的形态：
       ① 矩形里有洞（L 形链、跨链选集）；② 重复格（同一实体被点名两次，格数 > 面积）。 */
    const contiguous = dupes.length === 0 && cells.length === area;
    return { cells, region, contiguous, area, holes, unique: seen.size };
}

/* ══════════════════════════════════════════════════════════════════════════
 * 5. describeEntity —— 给 LLM 看的短语（**绝不含坐标**）
 * ══════════════════════════════════════════════════════════════════════════ */

/** 句柄表缓存：obs 对象 → 表。同一份 obs 被描述 181 次时不重建表（描述是 O(n) 的，表是 O(n log n)）。
 *
 *  ⚠️ 缓存键只含 obs —— 因为**编号不看 items**（见 buildHandles）。若将来编号开始依赖 items，
 *  这个缓存必须同时按 items 分桶，否则同一份 obs + 不同 items 会拿到旧表。 */
const TABLE_CACHE = new WeakMap();
function cachedTable(obs, items) {
    if (obs && typeof obs === "object") {
        let t = TABLE_CACHE.get(obs);
        if (!t) { t = buildHandles(obs, items); TABLE_CACHE.set(obs, t); }
        return t;
    }
    return buildHandles(obs, items);
}

/** 路径索引缓存：items 对象 → index。同一个 items 被描述 181 次时不重建（建一次是 O(总格数)）。 */
const PATH_INDEX_CACHE = new WeakMap();

/** 路径索引：cell → {path, indexInPath, pathId}（同一格只记第一条路径，与 checkFlow 同口径）。 */
function pathIndex(items) {
    if (items && typeof items === "object") {
        const hit = PATH_INDEX_CACHE.get(items);
        if (hit) return hit;
        const made = buildPathIndex(items);
        PATH_INDEX_CACHE.set(items, made);
        return made;
    }
    return buildPathIndex(items);
}

function buildPathIndex(items) {
    const idx = new Map();
    const paths = (items && Array.isArray(items.paths)) ? items.paths : [];
    paths.forEach((p, i) => {
        const cells = p.cells || [];
        cells.forEach((c, j) => {
            const k = KEY(c);
            if (!idx.has(k)) idx.set(k, { path: p, i, pathId: i, indexInPath: j, len: cells.length });
        });
    });
    return idx;
}

/** 某格上的实体句柄（用 footprint 索引，机器第二格也能查到）。 */
function handleAt(table, cell) {
    return table.cellOf.get(KEY(cell)) || null;
}

/** 机器参考写法：`C1` / `C1.left`（role 给出时带 role）。 */
function ref(handle, role) {
    if (!handle) return "无";
    return role ? `${handle}.${role}` : handle;
}

/**
 * 人话方位：`hub 东北 47 格`。
 *
 * ## 为什么这件事必须由**世界**提供，而不是让人自己看图
 *
 * 用户两次贴截图说「左上角那些残留物要清掉」，而模型手里只有 `M13` / `C7` 这样的句柄 ——
 * 人和模型之间**没有任何共同的指代物**。截图上的位置、句柄、世界坐标三者对不上，
 * 于是每一轮都要人肉翻译一遍。
 *
 * 方位是那个缺失的共同指代物：人看图说「东北角那片」，模型看到 `hub 东北 47 格 · mixer C1`
 * 就能对上同一台机器。它比世界坐标更接近人的说法，又比句柄更接近世界的真相。
 *
 * ## 为什么不是坐标
 *
 * 契约 §Q3.2 禁止 prompt 里出现 `x,y` 形态的数字 —— 那会让模型开始自己算几何。
 * 曼哈顿距离是**一个**数字，不匹配坐标正则，也不会被它拿去当坐标用；
 * 它只是排序和「远不远」的粗粒度信号（孤儿机器诊断正是按「离 hub 超过 40 格」分档的）。
 *
 * @param {number} x
 * @param {number} y
 * @param {{x:number,y:number}|null} hub
 * @param {{minDistance?:number}} [opts] `minDistance`：曼哈顿距离小于它就返回空串
 *        （贴近 hub 的实体用句柄就够，方位只是噪声）
 * @returns {string} `hub 东北 47 格` / `hub 本身` / 空串（没有 hub、或太近）
 */
export function bearingOf(x, y, hub, opts = {}) {
    if (!hub || !Number.isInteger(hub.x) || !Number.isInteger(hub.y)) return "";
    if (!Number.isInteger(x) || !Number.isInteger(y)) return "";
    const dx = x - hub.x, dy = y - hub.y;
    if (dx === 0 && dy === 0) return "hub 本身";
    const dist = Math.abs(dx) + Math.abs(dy);
    const min = Number.isFinite(opts.minDistance) ? opts.minDistance : 0;
    if (dist < min) return "";
    const ns = dy < 0 ? "北" : dy > 0 ? "南" : "";
    const ew = dx < 0 ? "西" : dx > 0 ? "东" : "";
    return `hub ${(ns && ew) ? ew + ns : (ns || ew)} ${dist} 格`;
}

/** 句柄表里的 hub（世界只有一个；没有就 null）。 */
function hubOf(table) {
    if (!table || !table.byHandle) return null;
    for (const e of table.byHandle.values()) if (e.type === "hub") return e;
    return null;
}

/**
 * 一个实体在**当前世界**里的短语。输出形如：
 *   `B7 belt 上游=无 下游=C1.left 货=0 段=3`
 *   `C1 cutter 输入=bottom(←B12) 输出=top:left(→无)/top:right(→B9)`
 *
 * **绝对不含数字坐标**。允许出现的数字只有计数（货量、段长、槽位序），
 * 这不是约定而是被测试钉住的：对 L5 全部 181 实体跑一遍，输出不得匹配坐标正则。
 *
 * @param {object} e      obs.entities[] 的一项
 * @param {object} obs
 * @param {object|null} items  debug_items 的 result
 * @param {object|null} table  已建好的句柄表（buildHandles 内部调用时传入，避免递归重建）
 * @returns {string}
 */
export function describeEntity(e, obs, items = null, table = null) {
    const tbl = table || cachedTable(obs, items);
    const self = tbl.byUid.get(e.uid);
    const h = self || "?";
    const idx = pathIndex(items);
    const type = e.type;
    /* 人话方位（`hub 东北 47 格`）。挂在哪、为什么不挂在哪：
     *
     *   · **带子不挂** —— 它数量最多（L9 实测 636 条），位置由上下游决定，
     *     挂上去只是 12 个名额里重复消耗预算。人对「某条带子在哪」的问法一定是
     *     「谁到谁之间」，那条信息 `上游=/下游=` 已经给了。
     *   · **hub 不挂** —— 它就是原点，`hub 本身` 是废话。
     *   · **机器挂** —— 那正是人指着截图说「左上角那片残留物」时指的东西，
     *     而模型手里只有 `M13`。方位是这两者之间唯一能对上的指代物。
     *
     * 只在这台机器**确实散在外面**时才挂：方位是给「人指着截图说那片」用的，
     * 而一整个紧凑厂区（L4 夹具：17 台机器全在 7~34 格内）每台都挂一遍，
     * 换来的只是 109 字符的预算，挤掉的却是带子名额。
     *
     * 阈值 40 与孤儿机器诊断同口径（`ORPHAN_MACHINES` 的 `far_from_hub` 就是 >40）——
     * 那个数来自真实需求的形状：要清理的正是散在远处、早已没人管的那些。
     * 两处共用同一个数不是巧合，是「该定位的东西」和「该清理的东西」本来就是同一批。 */
    const bear = (type === "belt" || type === "underground_belt" || type === "hub")
        ? "" : bearingOf(e.x, e.y, hubOf(tbl), { minDistance: 40 });

    /* ── 带子 / 隧道：上下游 + 货量 + 段长 ── */
    if (type === "belt" || type === "underground_belt") {
        const rv = typeof e.rotation_variant === "number" ? e.rotation_variant : Math.max(0, (e.code | 0) - 1);
        const inDir = beltEntry(rv, e.r | 0);
        const outDir = beltExit(rv, e.r | 0);
        const upCell = [e.x + DIRV[inDir][0], e.y + DIRV[inDir][1]];
        const dnCell = [e.x + DIRV[outDir][0], e.y + DIRV[outDir][1]];

        const upH = handleAt(tbl, upCell);
        const upRole = slotRoleAt(tbl, obs, upCell, OPP[inDir], "out");
        const dnH = handleAt(tbl, dnCell);
        const dnRole = slotRoleAt(tbl, obs, dnCell, OPP[outDir], "in");

        const pi = idx.get(KEY([e.x, e.y]));
        const goods = pi ? (pi.path.itemsOnPath | 0) : 0;
        const seg = pi ? pi.len : 1;

        /* 隧道：入口/出口的方位语义与普带相同（code 22/23 的 sender/receiver），
           但「上游/下游」这个词对它不成立（另一端在别处），所以用 入口/出口。
         *
         * ⚠️ **必须标出 sender / receiver 与「不可作为端点」**。
         *
         * `rotation_variant` 对隧道是 **sender(0) / receiver(1) 标志位**，
         * 不是转弯形态（`underground_belt.js:30-37` 的 `overlayMatrices` 顺序即
         * 「Sender / Receiver」，`EXPERIENCE-SOURCE-FACTS.md` §8.2 有出处）。
         *
         * 实测（`EXECUTION-RATE-BOTTLENECK.md`）：模型把 `B85` 当输出源去 `connect`，
         * 宏报 `endpoint_not_a_port: from 指向的实体没有 ejector`。3/58 条栽在这上面。
         *
         * 而 `connect.mjs:194-199` 明写「隧道的连接语义还需要处理成对 portal ——
         * 那是独立特性，不在本修复范围」。**所以隧道端点在 connect 里一律不可用**
         * —— desc 必须直说，让模型改用配对端或干脆绕开。 */
        if (type === "underground_belt") {
            const rv = typeof e.rotation_variant === "number" ? e.rotation_variant : Math.max(0, (e.code | 0) - 1);
            const role = rv === 0 ? "sender(源)" : "receiver(汇)";
            return `${h} underground_belt ${role} 入口=${inDir}(←${ref(upH, upRole)}) 出口=${outDir}(→${ref(dnH, dnRole)}) 货=${goods}`
                + ` [隧道端点不能当 connect 的 from/to，用配对端]`;
        }
        return `${h} belt 上游=${ref(upH, upRole)} 下游=${ref(dnH, dnRole)} 货=${goods} 段=${seg}`;
    }

    /* ── hub：16 个入口全列会把 S3 预算吃光，且 LLM 对它只有「接进/接出」两件事。
       所以压成「入口数 + 已接哪几个」。 ── */
    if (type === "hub") {
        const s = slotsOf(type, e.variant || "default", e.x, e.y, e.r | 0, beltRvOf(e));
        const total = s ? s.inputs.length : 0;
        const fed = (s ? s.inputs : [])
            .map(sl => handleAt(tbl, sl.cell))
            .filter(Boolean);
        return `${h} hub 入口=${total} 已接=${fed.length}${fed.length ? "(" + fed.join("/").replace(/([A-Z]+\d+)/g, "←$1") + ")" : ""}`;
    }

    /* ── 机器：槽位逐条列出（slot 的世界方位 + 对端句柄） ── */
    const s = slotsOf(type, e.variant || "default", e.x, e.y, e.r | 0, beltRvOf(e));
    if (!s) {
        /* constant_signal 这类没有模板的实体：只说类型，不猜几何 */
        return `${h} ${type}`;
    }
    const inParts = s.inputs.map(sl => {
        const other = handleAt(tbl, sl.cell);
        /* ⚠️ 输入槽也要标 role，理由与下面输出槽那段完全一样。
         *
         * 原来这里渲染 `输入=bottom(←B100)` —— 只给了方位，没给 role。
         * 实测（`AB-REAL-SAVE-RESULT.md`，30 条真实存档样本）：
         * 模型照着写 `{"to":{"$ref":"C1","port":"bottom"}}`，
         * 而宏的 port 只认角色名：`to.port="bottom" 不是合法角色`（候选是 `primary`）。
         * 这是 `connect` 失败的主因之一（30 条里 4 次 `bad_type`）。
         *
         * 注意 cutter 的**输入** role 是 `primary`、**输出** role 才是 `left|right` ——
         * 两边同名不同义，所以必须分开标，不能只标一边。 */
        /* ★ 格式从 `dir:role` 改成 `role@dir`（2026-11-21，A/B 实测）★
         *
         * 旧格式是 `right:color(←无)` —— 方位在前、角色在后，冒号分隔。
         * 而 `port` 参数要的是**角色**。模型读到这串，取了冒号**前**的那个词。
         *
         * 实测（`tools/exp-feed-sources.mjs`，n=10/组）：**20 个样本里 9 个**
         * 把 `to.port` 写成 `"right"`（方位）而不是 `"color"`（角色）。
         * 它们全都指向同一个槽 —— painter 的 color 槽，那个槽恰好长在右侧。
         *
         * 更糟的是 `right` 对**别的**机器是合法角色（cutter 的输出就是
         * `left|right`），所以这不是一眼可见的错值，而是**格式歧义**。
         *
         * `role@dir` 让角色落在最前面、且用 `@` 明确「这是方位标注不是取值」。
         * 输出槽同理。 */
        return `${sl.role}@${sl.dir}(${other ? "←" + other : "←无"})`;
    });
    const outParts = s.outputs.map(sl => {
        const other = handleAt(tbl, sl.cell);
        return `${sl.role}@${sl.dir}(→${other || "无"})`;
    });
    const bits = [bear ? `${h} ${type} · ${bear}` : `${h} ${type}`];
    if (inParts.length) bits.push(`输入=${inParts.join("/")}`);
    /* ⚠️ 输出槽的写法必须点明「port 参数该填什么」。
     *
     * 原来这里只渲染 `输出=top:primary(→B22)/top:secondary(→无)`。
     * 实测（`EXPERIENCE-AB-RESULT.md`）：模型照着这个写
     * `{"outlet":{"$ref":"L1","port":"top:secondary"}}`，而宏的 `port`
     * 只接受 `primary|secondary|left|right|quad0..3|auto`（`contract.mjs:1373`），
     * **`top:` 前缀会让它报 `bad_type`**。
     *
     * 45 条样本里出现 9 次这个写法（A2 6 次 / B2 3 次 / B2+C 0 次），
     * 全部在宏层被拒。这不是玩法错误，是**描述格式与参数格式不一致**。
     *
     * 修法：方位保留（它对规划有用），但把 role 单独标成 `port=...`，
     * 让「哪个是方位、哪个是要填的值」不再混淆。 */
    if (outParts.length) {
        bits.push(`输出=${outParts.join("/")}`);
        bits.push(`port=${s.outputs.map(sl => sl.role).join("|")}`);
    }
    /* 输入角色的合法值单独给一份。`port=` 这个名字在两边都出现，
       但**角色集合不同**（cutter 输入只有 primary，输出是 left|right），
       所以不能合并成一行，否则模型会拿输出角色去填输入端口。 */
    if (inParts.length && s.inputs.some(sl => sl.role)) {
        bits.push(`in.port=${[...new Set(s.inputs.map(sl => sl.role).filter(Boolean))].join("|")}`);
    }
    if (!inParts.length && !outParts.length) bits.push("无槽位");
    return bits.join(" ");
}

/**
 * 某格上的实体，是不是「朝 facingDir 这个方向」的某个槽（in/out），返回该槽 role。
 * 用于把「下游=B9」细化成「下游=C1.left」。
 *
 * ★ 必须按**格子**消歧，不能只比方向（2026-11-23，真调 LLM 三臂实验抓到）★
 *
 * 旧实现是 `list.find(sl => sl.dir === facingDir)` —— 只看方向、取**第一个**匹配。
 *
 * 而 stacker 的两个输入槽 `dir` **都是 `"bottom"`**：
 *
 *     stacker#14684  inputs = [
 *       { role:"lower", dir:"bottom", cell:[-2,6] },
 *       { role:"upper", dir:"bottom", cell:[-1,6] },
 *     ]
 *
 * 于是任何从下方进料的带子都被标成 `下游=C4.lower`。实测（L12 真机快照）：
 *
 *     B90  belt 上游=B89.out 下游=C4.lower 货=259   ← 实际接的是 **upper**
 *     B133 belt 上游=B132.out 下游=C4.lower 货=0    ← 这个才真是 lower
 *
 * 后果不是渲染难看，是**模型据此推错方向**。同轮 prompt 里：
 *
 *   · `MACHINE_STARVED` 说「stacker#14684 缺 [-2,6]」（那是 lower 的 approach 格）
 *   · BELTS 段说 B90 与 B133 **都**是 `下游=C4.lower`
 *
 * 模型读到「lower 已有两个来路」⇒「缺的必然是另一路」⇒ 去 `connect` 到 `upper`
 * ⇒ 撞 `target_already_fed`。
 *
 * 真调 LLM 实测（`.findings/VERIFY-WORLD-FROZEN-2026-11-23.md`）：
 * A/C 两臂合计 14 个 `connect`，**13 个目标是 `C4.upper`**，全部落空。
 *
 * 修法：方向相同（多个槽共用一个面）时，用**槽的格子与来料格的拓扑关系**消歧 ——
 * 每个槽的 `cell` 就是它自己的 approach 格，直接与 `cell` 参数比对即可。
 * 方向不同的老路径完全不变（先按 dir 过滤，再在其中按 cell 命中）。
 */
function slotRoleAt(table, obs, cell, facingDir, side) {
    const h = handleAt(table, cell);
    if (!h) return null;
    const ent = table.byHandle.get(h);
    if (!ent) return null;
    const s = slotsOf(ent.type, ent.variant, ent.x, ent.y, ent.r, beltRvOf(ent));
    if (!s) return null;
    const list = side === "in" ? s.inputs : s.outputs;
    /* 槽的 dir 是「机器 → 外侧」；带子从外面看进来时方向相反，已由调用方取 OPP */
    const sameDir = list.filter(sl => sl.dir === facingDir);
    if (!sameDir.length) return null;
    if (sameDir.length === 1) return sameDir[0].role;
    /* 多个槽共用同一个面 ⇒ 只能靠格子认。
     *
     * `sl.cell` 是那个槽**自己的 approach 格**（机器外侧那一格）。
     * 而调用方传进来的 `cell` 有两种形态：
     *   · 带子的进料侧 —— 传的是带子自己那一格（在机器外侧，与 `sl.cell` 相同）
     *   · 带子的出料侧 —— 传的是**下一格**，那格可能正好是机器的本体格
     *     （`slot`），而不是 approach 格（`cell`）
     *
     * 所以下面同时比 `sl.cell` 与 `sl.slot`，并且用**曼哈顿距离**兜底：
     * 两个槽面同向时，离得最近的那个就是它。
     * 宁可给对角色，也不能因为几何差一格就退化成「无角色」——
     * 退化本身就是在把模型推向 `target_already_fed`。 */
    const eq = (a, b) => Array.isArray(a) && Array.isArray(b) && a[0] === b[0] && a[1] === b[1];
    const hit = sameDir.find(sl => eq(sl.cell, cell) || eq(sl.slot, cell));
    /* 兜底：离 `cell` 最近的槽（同向槽数极少，通常就是 2） */
    let picked = hit || null;
    if (!picked) {
        let bestD = Infinity;
        for (const sl of sameDir) {
            const ref = Array.isArray(sl.cell) ? sl.cell : sl.slot;
            if (!Array.isArray(ref)) continue;
            const d = Math.abs(ref[0] - cell[0]) + Math.abs(ref[1] - cell[1]);
            if (d < bestD) { bestD = d; picked = sl; }
        }
    }
    if (!picked) return null;
    /* ★ `role` 在同一个面上也可能重名 ⇒ 必须带索引（2026-11-23）★
     *
     * hub 的 16 个入口**全部**叫 `primary`，其中 `primary@top` 就有 4 个。
     * 光渲染成 `下游=H1.primary` 会让 5 条不同的带子看起来都接同一个口。
     *
     * 这与 `role@dir` 那次改动（`handles.mjs` 里带子/机器描写的注释）是同一条纪律：
     * 名字不唯一时，模型必须能指名到**具体哪一个**，否则它写的 `port` 参数
     * 在宏里会命中 `ambiguous_port`。
     *
     * 只在**确实重名**时才加后缀 —— 单槽的情形保持原样，不动已冻结的渲染文本。 */
    const dupRole = list.filter(sl => sl.role === picked.role).length > 1;
    if (!dupRole) return picked.role;
    /* ★ 重名时必须带索引，但**形态必须能被宏接受**（2026-11-24，回归审计 B1）★
     *
     * 上一版渲染成 `primary[12]`。信息是对的（12 与宏的 `port.index` 同一空间），
     * **但形态是错的**：
     *
     *   `contract.mjs` 里 `validatePort` 对字符串的判据是
     *   `/^[a-z][a-z0-9_]{0,31}$/` —— `primary[12]` 含方括号，**必被拒**。
     *
     * 回归审计实测（fixture 里全部 47 处 `[N]` 下游引用）：
     *
     *     原样抄成字符串 "role[N]"  ⇒ bad_type: 47/47
     *     改写成 {role,index}       ⇒ 形态正确（本例撞 port_already_bound，说明解析过了）
     *
     * 也就是说：**模型照 desc 抄一次端口，就白掉一轮。**
     * 这正是本项目第八次「格式与参数格式不一致」，也是「错误的指路比不给更贵」
     * 的又一次复发 —— 我上一版只解决了「读得懂」，没解决「写得出」。
     *
     * 现在直接渲染成**宏的字面量形态** `{role:"primary", index:12}`：
     * 模型要 `to.port` 时把它整个抄过去就是合法的 `{role,index}` 对象，
     * 不需要任何转写。代价是这一段的字符数变多，但它只在**重名**时出现
     * （单槽机器仍渲染成裸 `primary`，已冻结的文本不动）。
     *
     * ⚠️ 不要改回 `role[N]`。它看起来更短，但那是**模型必被拒**的形态。
     *
     * ## 一个沉睡的不一致（写在这里防止下一个人以为两套编号同源）
     *
     * `list.indexOf(picked)` 是**整个 list 的全局下标**；而宏的 `port.index`
     * 按「同一角色内编号」（`connect.mjs` 的 `seen` map）。
     *
     * 实测（回归审计 `probe-all-templates.mjs`，49 个 building/variant）：
     *
     *   mixer/default  inputs color:   handles [0,1]    宏 [0,1]       一致
     *   hub/default    inputs primary: handles [0..15]  宏 [0..15]     一致
     *   painter/quad   inputs color:   handles [1,2,3,4] 宏 [0,1,2,3]  **偏 1**
     *
     * `painter/quad` 不在 v1 支持矩阵内（`place.mjs` 的 `SUPPORTED_BUILDINGS`
     * 只有 `painter: [default, mirrored, double]`），历史 570 个 run 的实体里
     * **0 台 painter/quad**，所以今天不咬人。
     * **一旦 quad painter 进 v1，这里必须改成「同角色内编号」。** */
    const sameRole = list.filter(sl => sl.role === picked.role);
    const idx = sameRole.indexOf(picked);
    return `{role:"${picked.role}", index:${idx >= 0 ? idx : 0}}`;
}

/* ══════════════════════════════════════════════════════════════════════════
 * 6. 给 prompt 用的批量描述（S3 段）
 * ══════════════════════════════════════════════════════════════════════════ */

/**
 * 生成 prompt 的 S3「世界状态」段：机器全列 + **最多 N 条**带子（v2 §3.4 的预算规则：
 * 超预算只允许截断带子列表，goal/hub/diagnosis 永不截断）。
 *
 * @param {object} obs
 * @param {object|null} items
 * @param {{beltsMax?:number, focus?:string[]}} [opts] focus = 必须包含的句柄（诊断相关的带子）
 * @returns {{lines:string[], truncated:boolean, listed:number, total:number}}
 */
export function describeWorld(obs, items = null, opts = {}) {
    const max = Number.isInteger(opts.beltsMax) ? opts.beltsMax : 12;
    const table = cachedTable(obs, items);
    const all = ((obs && obs.entities) || []).slice().sort(cmpEntity);
    const hOf = e => table.byUid.get(e.uid) || "?";

    const machines = all.filter(e => e.type !== "belt" && e.type !== "underground_belt");
    const belts = all.filter(e => e.type === "belt" || e.type === "underground_belt");

    /* focus 优先：诊断点名的带子必须在场，否则 LLM 看不到要改的东西。 */
    const focus = new Set(opts.focus || []);
    const focused = belts.filter(e => focus.has(hOf(e)));
    const rest = belts.filter(e => !focus.has(hOf(e)));
    const picked = [...focused, ...rest].slice(0, Math.max(max, focused.length));

    const lines = [];
    for (const e of [...machines, ...picked]) lines.push(describeEntity(e, obs, items));

    /* 隧道与带子混排会破坏「机器表 + 带子表」的可读性，但保持同一集合更省字符：
       这里按「机器的显示序 + 带子的显示序」输出，与句柄编号序一致（都按 y,x 排过）。 */
    return {
        lines,
        truncated: belts.length > picked.length,
        listed: picked.length,
        total: belts.length,
    };
}
