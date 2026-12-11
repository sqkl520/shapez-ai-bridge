#!/usr/bin/env node
/**
 * test-baseline.mjs —— CI 基线闸：全量单测的失败集合必须与审计过的基线全等。
 *
 * 背景（.findings/RULES-LANDING-2026-12-10.md CI 节）：不上 lint；真实风险是
 * 「新失败混进已知 28 条既有失败里没人发现」。本闸只比**失败测试名集合**：
 *   · 多一条（新失败）→ exit 1，点名；
 *   · 少一条（修好了 / 改名了）→ exit 1，点名——需要人有意识地更新基线；
 *   · 全等 → exit 0。
 * 刻意**不**比较 pass/skip 计数：progress_ledger 3 个测试在 CI fresh clone 上
 * 会因缺 gitignored 的 run 数据变 SKIP，CI 与本机的 pass/skip 天然不等。
 *
 * 基线文件：tools/test-baseline.txt（TAP 转义形态的测试名，每行一条，# 开头为注释）。
 *   · 基线捕获命令（2026-12-12，node v26，两次全量运行失败名集合逐字节全等）：
 *       node --test --test-reporter=tap src/agent/ src/ai/compiler/ > .scratch/tap.txt
 *     提取：`^not ok \d+ - ` 行 → 剥 ` # SKIP/TODO/EXPECTED FAILURE` 指令尾巴
 *     → sort -u → tools/test-baseline.txt（转义形态原样，`\#` = 字面 `#`）。
 *   · 基线维护：只许「修好一条删一行」/「确认新既有缺陷经审计（记入 .findings）
 *     后加一行」/「改测试标题后删旧行加新行」。禁止整表重生成以外的批量改动。
 *
 * 用法：
 *   node tools/test-baseline.mjs                    生产模式：跑全量测试再比较
 *   node tools/test-baseline.mjs --baseline <file>  换基线文件（红路自测用）
 *   node tools/test-baseline.mjs --tap <file>       不跑测试，解析指定 TAP 文件
 *
 * 解析一律 fail-closed：TAP 不是预期形态（首行非 `TAP version 13`、plan 不是
 * 恰好一条、`# fail` 汇总与解析结果对不上、一行测试结果都没有）→ exit 1 并
 * 打印 TAP 尾部 30 行，提示先查格式变更/截断。
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, '..');
const defaultBaseline = new URL('./test-baseline.txt', import.meta.url);

/** package.json 的 scripts.test 必须逐字节等于这个串（防漂移）。 */
const EXPECTED_TEST_SCRIPT = 'node --test src/agent/ src/ai/compiler/';
/** 闸门自己跑测试时用的等价命令（多一个 reporter flag，F1：默认 reporter 在重定向下是 spec 格式）。 */
const TEST_ARGS = ['--test', '--test-reporter=tap', 'src/agent/', 'src/ai/compiler/'];
const TEST_TIMEOUT_MS = 10 * 60 * 1000;

// ── CLI ────────────────────────────────────────────────────────────────────

function usage(msg) {
  process.stderr.write(`用法: node tools/test-baseline.mjs [--baseline <file>] [--tap <file>]\n${msg ? `${msg}\n` : ''}`);
  process.exit(2);
}

const cli = { baseline: null, tap: null };
{
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--baseline') cli.baseline = argv[++i];
    else if (argv[i] === '--tap') cli.tap = argv[++i];
    else usage(`无法识别的参数: ${argv[i]}`);
  }
}

// ── 读取与预处理 ────────────────────────────────────────────────────────────

/** UTF-8 读入；strip BOM、strip 全部 \r（.gitattributes `* text=auto` 下换行漂移的保险）；按 \n 切行。 */
function readLines(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (err) {
    return { error: `读不了 ${file}: ${err.message}` };
  }
  return { lines: text.replace(/﻿/g, '').replace(/\r/g, '').split('\n') };
}

// ── TAP 解析 ────────────────────────────────────────────────────────────────

/**
 * 解析 TAP 输出，返回顶层失败测试名数组（已剥指令）。
 * 任何结构性异常都 throw，由调用方 fail-closed。
 *
 * 规则（全部钉死）：
 *   · header 门：第一个非空行必须 === 'TAP version 13'（同时杀掉误喂 spec 格式输出的事故）。
 *   · plan 门：/^1\.\.(\d+)$/ 恰好 1 条且数字 ≥ 1。
 *   · 只认第 0 列的 /^(not ok|ok) (\d+) - (.*)$/；缩进的（子测试 nesting≥1）忽略。
 *   · 名字保留转义形态原样（tapEscape 把 `#` 转成 `\#`，比较转义对转义，零变换）。
 *   · 再剥 / +# (SKIP|TODO|EXPECTED FAILURE)(\s.*)?$/ 指令尾巴：名字里的 `#`
 *     已被转义，裸 ` # ` 只可能是 reporter 附加的指令。带指令的行不进失败集合
 *     （skip/todo/expected-failure 不是红灯）。真机 TAP 指令前是**单个**空格
 *     （`not ok 1 - 名字 # SKIP 原因`），正则用 ` +#` 覆盖一或多空格。
 *   · 汇总交叉检查：/^# fail (\d+)$/ 必须存在且 === 剥指令后的 not-ok 行数。
 *     （刻意不检查 # pass / # skipped —— CI 与本机天然不等。）
 *   · 空跑门：ok + not-ok 总数为 0 → 异常。
 */
function parseTap(lines) {
  const trimmed = lines.filter((l) => l.trim().length > 0);
  if (trimmed.length === 0 || trimmed[0] !== 'TAP version 13') {
    throw new Error(`TAP header 门失败：首行应为 'TAP version 13'，实际是 ${JSON.stringify(trimmed[0] ?? '(空)')}。八成喂进来的是非 TAP 输出（spec 格式 / npm 横幅 / 空文件）。`);
  }

  const planLines = lines.filter((l) => /^1\.\.(\d+)$/.test(l));
  if (planLines.length !== 1) {
    throw new Error(`plan 门失败：/^1\\.\\.(\\d+)\$/ 应恰好命中 1 行，实际 ${planLines.length} 行。TAP 可能被截断或换格式。`);
  }
  const planN = Number(planLines[0].slice(3));
  if (!(planN >= 1)) throw new Error(`plan 门失败：plan 数字 ${planN} < 1。`);

  const testLineRe = /^(not ok|ok) (\d+) - (.*)$/;
  const failures = [];
  let testCount = 0;
  for (const line of lines) {
    const m = line.match(testLineRe);
    if (!m) continue; // 缩进的 ok/not-ok 行（nesting≥1）不匹配第 0 列锚点，自动忽略
    testCount++;
    if (m[1] !== 'not ok') continue;
    const name = m[3].replace(/ +# (SKIP|TODO|EXPECTED FAILURE)(\s.*)?$/, '');
    if (name !== m[3]) continue; // 带指令的 not-ok（skip/todo/expected failure）不算红灯
    failures.push(name);
  }

  if (testCount === 0) {
    throw new Error('空跑门失败：TAP 里没有任何顶层测试结果行（ok/not ok 均为 0）。');
  }

  const failSummary = lines.map((l) => l.match(/^# fail (\d+)$/)).filter(Boolean);
  if (failSummary.length !== 1) {
    throw new Error(`汇总交叉检查失败：/^# fail (\\d+)\$/ 应恰好命中 1 行，实际 ${failSummary.length} 行。`);
  }
  const failN = Number(failSummary[0][1]);
  if (failN !== failures.length) {
    throw new Error(`汇总交叉检查失败：TAP 尾部 # fail ${failN} ≠ 解析出的 not-ok 行数 ${failures.length}。TAP 可能被换格式或截断。`);
  }

  return failures;
}

/** fail-closed 报错：打印原因 + TAP 尾部 30 行，exit 1。 */
function failClosed(message, tapLines) {
  console.error(`FAIL ${message}`);
  if (Array.isArray(tapLines) && tapLines.length > 0) {
    console.error('—— TAP 最后 30 行（先看是不是被换格式 / 被截断）——');
    for (const l of tapLines.slice(-30)) console.error(l);
  }
  process.exit(1);
}

// ── 基线 ────────────────────────────────────────────────────────────────────

function readBaseline(file) {
  const { lines, error } = readLines(file);
  if (error) return { error };
  // 丢空行与 # 注释行；不去重不报错地装进 Set（重复行是录入瑕疵，Set 化等价于宽容）。
  const names = lines.filter((l) => l.length > 0 && !l.startsWith('#'));
  return { set: new Set(names), count: names.length };
}

// ── 主流程 ──────────────────────────────────────────────────────────────────

function checkScriptDrift() {
  const pkgPath = path.join(repoRoot, 'package.json');
  let scripts;
  try {
    scripts = JSON.parse(fs.readFileSync(pkgPath, 'utf8')).scripts ?? {};
  } catch (err) {
    failClosed(`读 package.json 失败：${err.message}`);
  }
  const actual = scripts.test;
  if (actual !== EXPECTED_TEST_SCRIPT) {
    console.error(`FAIL scripts.test 与基线闸的测试命令漂移了，先对齐再跑。`);
    console.error(`  基线闸期望（逐字节）: ${JSON.stringify(EXPECTED_TEST_SCRIPT)}`);
    console.error(`  package.json 实际   : ${JSON.stringify(actual ?? '(无 scripts.test)')}`);
    console.error(`  闸门跑的是显式命令（带 --test-reporter=tap）；npm test 改了目录而闸门不知道 = 测的是别的东西。`);
    process.exit(1);
  }
}

function runTests() {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, TEST_ARGS, {
      cwd: repoRoot,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const chunks = [];
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill();
      resolve({ timeout: true, output: Buffer.concat(chunks) });
    }, TEST_TIMEOUT_MS);
    child.stdout.on('data', (c) => chunks.push(c));
    child.stderr.on('data', (c) => chunks.push(c));
    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ spawnError: err.message });
    });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      // exit code 非零是预期的（基线里有既有失败），不算错误；算错误的是上面两种。
      resolve({ output: Buffer.concat(chunks) });
    });
  });
}

async function main() {
const tapLines = [];
if (cli.tap) {
  const { lines, error } = readLines(cli.tap);
  if (error) failClosed(error);
  tapLines.push(...lines);
} else {
  checkScriptDrift();
  const result = await runTests();
  if (result.timeout) {
    failClosed(`测试超时（${TEST_TIMEOUT_MS / 60000} 分钟），已 kill。`, Buffer.concat(result.output ?? []).toString('utf8').split('\n'));
  }
  if (result.spawnError) {
    failClosed(`无法启动测试子进程：${result.spawnError}`);
  }
  tapLines.push(...Buffer.from(result.output).toString('utf8').split('\n'));
}

// ── 解析与比较 ──────────────────────────────────────────────────────────────

let failures;
try {
  failures = parseTap(tapLines);
} catch (err) {
  failClosed(err.message, tapLines);
}

const baselineFile = cli.baseline ?? fileURLToPath(defaultBaseline);
if (!fs.existsSync(baselineFile)) {
  usage(`--baseline 指向的文件不存在: ${baselineFile}`);
}
const baseline = readBaseline(baselineFile);
if (baseline.error) failClosed(baseline.error);

const currentSet = new Set(failures);
const added = failures.filter((n) => !baseline.set.has(n)); // 新失败（Set 已去重，filter 保序去重）
const gone = [...baseline.set].filter((n) => !currentSet.has(n)); // 老失败消失

if (added.length === 0 && gone.length === 0) {
  console.log(`PASS 失败集合与基线全等（${baseline.set.size} 条）`);
  process.exit(0);
}

console.log('FAIL 失败集合与基线不一致');
if (added.length > 0) {
  console.log(`新增失败（不在基线里，${added.length} 条）：`);
  for (const n of [...new Set(added)].sort()) console.log(`  - ${JSON.stringify(n)}`);
  console.log('  → 先修测试；确认是新的既有缺陷且短期修不了时，走审计（记入 .findings）后把该行加进基线。');
}
if (gone.length > 0) {
  console.log(`从基线消失（这次过了或被改名，${gone.length} 条）：`);
  for (const n of gone.sort()) console.log(`  - ${JSON.stringify(n)}`);
  console.log('  → 修好了就把对应行从基线删掉；是改了测试标题就删旧行、审计后加新行。');
}
process.exit(1);
}

await main();
