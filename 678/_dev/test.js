const fs = require("fs"), vm = require("vm");
const html = fs.readFileSync(require("path").join(__dirname, "..", "index.html"), "utf8");
const words = JSON.parse(html.match(/const WORDS = (\[[\s\S]*?\]);/)[1]);
const logic = html.split("/* LOGIC-START */")[1].split("/* LOGIC-END */")[0];
const ctx = vm.createContext({ console });
vm.runInContext(logic, ctx);
const { buildQuestion, cleanPrompt, answerMatches, tooSimilarCN, normWord, pickDistractors } = ctx;

let fail = 0;
const bad = (m) => { fail++; if (fail < 12) console.log("FAIL:", m); };

// 1. 数据
if (words.length !== 331) bad("count " + words.length);
const byU = { 6: 0, 7: 0, 8: 0 }, ph = { 6: 0, 7: 0, 8: 0 };
words.forEach(w => { byU[w.u]++; if (w.ph) ph[w.u]++; });
if (byU[6] !== 109 || byU[7] !== 119 || byU[8] !== 103) bad("unit counts");
console.log("data: 331 ok, units", byU, "phrases", ph);

// 2. 题干不泄露英文
let leaked = 0;
words.filter(w => !w.ph).forEach(w => {
  const p = cleanPrompt(w.cn);
  if (!p) bad("empty prompt for " + w.w);
  if (/[A-Za-z]/.test(p)) { leaked++; if (leaked < 4) console.log("LEAK:", w.w, "->", p); }
});
if (leaked) bad("leaked prompts: " + leaked);

// 3. 选项生成
const NONE = "以上四个都不对";
let noneCnt = 0, total = 0;
function rngFactory(seed) { return function () { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; }; }
const rng = rngFactory(20251205);
const sample = words.slice(); // 全量跑 12 轮
for (let round = 0; round < 12; round++) {
  for (const w of sample) {
    const q = buildQuestion(w, words, rng, 0.22);
    total++;
    if (q.type === "none") noneCnt++;
    if (q.options.length !== 5) bad("opt len " + w.w);
    if (q.options[4] !== NONE) bad("last opt " + w.w);
    if (new Set(q.options).size !== 5) bad("dup opts " + w.w + " " + JSON.stringify(q.options));
    if (q.options[q.correctIndex] === undefined) bad("idx range " + w.w);
    if (q.type === "normal") {
      if (q.options[q.correctIndex] !== w.cn) { bad("correct idx " + w.w); }
      if (q.options.filter(x => x === w.cn).length !== 1) bad("answer dup " + w.w);
      for (let i = 0; i < 4; i++) {
        if (i === q.correctIndex) continue;
        if (tooSimilarCN(q.options[i], w.cn)) bad("too similar distractor " + w.w + " | " + q.options[i]);
      }
    } else {
      if (q.correctIndex !== 4) bad("none idx " + w.w);
      for (let i = 0; i < 4; i++) {
        if (q.options[i] === w.cn) bad("none contains answer " + w.w);
        if (tooSimilarCN(q.options[i], w.cn)) bad("none too similar " + w.w + " | " + q.options[i]);
      }
    }
  }
}
console.log("questions:", total, "none-type:", noneCnt, "(" + (100 * noneCnt / total).toFixed(1) + "%)");

// 4. 拼写判定
const cases = [
  ["numerous", "numerous", true], ["numerous", "NUMEROUS", true], ["numerous", "  numerous ", true],
  ["numerous", "numrous", false], ["co-worker", "coworker", true], ["co-worker", "co worker", true],
  ["look sb. in the eye", "look sb in the eye", true], ["decrease", "decreas", false], ["myth", "mith", false]
];
cases.forEach(([w, v, exp]) => { if (answerMatches(w, v) !== exp) bad("match " + w + "/" + v); });

// 5. 短语数（汉译英应排除）
console.log("words available for cn mode:", words.filter(w => !w.ph).length);
console.log(fail ? "FAILED: " + fail : "ALL TESTS PASSED");
process.exit(fail ? 1 : 0);


