// اختبار قاعدة السحب الموحّدة (المسابقة السنوية وديوان الحفاظ):
// 1) لا يُعطى موضع سبق لطالب من نفس المستوى والجنس ما دام في الجزء موضع آخر.
// 2) نفس المركز له الأولوية القصوى في التجنّب.
// 3) الجزء لا يُستبدل إلا إذا كانت كل مواضعه مأخوذة لنفس المستوى والجنس.
// 4) طالب من مستوى آخر أو جنس آخر لا يمنع الموضع (أقل أولوية فقط).
// 5) عدد المواضع صحيح، ومن أجزاء الطالب، وبلا تكرار جزء.
// شغّله: node tests/smart-draw-rule.test.js
"use strict";
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const assert = require("assert");

const src = fs.readFileSync(path.join(__dirname, "..", "app.js"), "utf8");
function extract(name) {
  const start = src.search(new RegExp(`function ${name}\\(`));
  if (start < 0) throw new Error(`function ${name} not found in app.js`);
  let depth = 0, i = src.indexOf("{", start);
  for (; i < src.length; i++) { if (src[i] === "{") depth++; else if (src[i] === "}" && --depth === 0) break; }
  return src.slice(start, i + 1);
}
const constLine = src.match(/const DRAW_SAME_LEVEL_GENDER_COST=\d+;/)[0];
let seed = 7;
const sandbox = {
  Math,
  randomIndex: n => { seed = (seed * 16807) % 2147483647; return seed % n },
  secureShuffle: list => { const copy = [...list]; for (let i = copy.length - 1; i > 0; i--) { seed = (seed * 16807) % 2147483647; const j = seed % (i + 1); [copy[i], copy[j]] = [copy[j], copy[i]] } return copy },
};
vm.createContext(sandbox);
vm.runInContext([constLine, ...["drawUsageWeight", "positionUsageCost", "leastUsedPosition", "drawSmartPositions"].map(extract)].join("\n") + "\nthis.api={drawSmartPositions,leastUsedPosition,positionUsageCost};", sandbox);
const { drawSmartPositions, leastUsedPosition, positionUsageCost } = sandbox.api;

const juzPool = juz => Array.from({ length: 4 }, (_, k) => ({ id: `${juz}-${k}`, juz }));
const me = { levelKey: "L7A", gender: "أنثى", center: "مركز أ" };

// 1+4: الموضع 30-0..30-2 أُعطيت لنفس المستوى والجنس، 30-3 أُعطي لمستوى آخر ولجنس آخر → يجب اختيار 30-3
{
  const usage = [
    { levelKey: "L7A", gender: "أنثى", center: "مركز ب", positionIds: ["30-0", "30-1", "30-2"] },
    { levelKey: "L5", gender: "أنثى", center: "مركز أ", positionIds: ["30-3"] },
    { levelKey: "L7A", gender: "ذكر", center: "مركز أ", positionIds: ["30-3"] },
  ];
  for (let t = 0; t < 30; t++) {
    const [pos] = drawSmartPositions([30], 1, me, usage, juzPool);
    assert.strictEqual(pos.id, "30-3", "must avoid positions already given to the same level and gender");
  }
}
// 2: نفس المركز أسوأ من نفس المستوى والجنس من مركز آخر
{
  const usage = [
    { levelKey: "L7A", gender: "أنثى", center: "مركز أ", positionIds: ["1-0", "1-1", "1-2"] },
    { levelKey: "L7A", gender: "أنثى", center: "مركز ب", positionIds: ["1-3"] },
  ];
  const cost = positionUsageCost(usage, me);
  assert.ok(cost.get("1-0") > cost.get("1-3"), "same center must weigh more than same level from another center");
  assert.strictEqual(leastUsedPosition(juzPool(1), cost).id, "1-3");
}
// 3: جزء مستنفد لنفس المستوى والجنس يُستبدل بجزء آخر من أجزاء الطالب، والجزء غير المستنفد يبقى
{
  const usage = [{ levelKey: "L7A", gender: "أنثى", center: "مركز ب", positionIds: ["30-0", "30-1", "30-2", "30-3"] }];
  for (let t = 0; t < 30; t++) {
    const positions = drawSmartPositions([30, 29], 1, me, usage, juzPool);
    assert.strictEqual(positions[0].juz, 29, "an exhausted juz must give way to another juz of the student");
  }
  // إذا كل الأجزاء غير مستنفدة: الجزء يبقى عشوائياً (يظهر الجزءان)
  const juzSeen = new Set();
  for (let t = 0; t < 60; t++) juzSeen.add(drawSmartPositions([30, 29], 1, me, [], juzPool)[0].juz);
  assert.deepStrictEqual([...juzSeen].sort(), [29, 30], "with nothing used, the juz stays random");
}
// 5: عدد المواضع، من أجزاء الطالب، بلا تكرار جزء؛ ونقص المواضع يعيد null
{
  const parts = [1, 2, 3, 4, 5];
  const positions = drawSmartPositions(parts, 3, me, [], juzPool);
  assert.strictEqual(positions.length, 3);
  assert.ok(positions.every(p => parts.includes(p.juz)));
  assert.strictEqual(new Set(positions.map(p => p.juz)).size, 3);
  assert.strictEqual(JSON.stringify(positions.map(p => p.juz)), JSON.stringify([...positions.map(p => p.juz)].sort((a, b) => a - b)), "positions sorted by juz");
  assert.strictEqual(drawSmartPositions([1, 2], 3, me, [], juzPool), null);
}
// محاكاة: 60 طالبة من نفس المستوى والجنس بجزء واحد فيه 4 مواضع ← التكرار يتوزع بالتساوي تقريباً (نحو 15 لكل موضع)
{
  const usage = [], counts = new Map();
  for (let i = 0; i < 60; i++) {
    const [pos] = drawSmartPositions([30], 1, { ...me, center: `مركز ${i % 6}` }, usage, juzPool);
    usage.push({ ...me, center: `مركز ${i % 6}`, positionIds: [pos.id] });
    counts.set(pos.id, (counts.get(pos.id) || 0) + 1);
  }
  const values = [...counts.values()];
  assert.strictEqual(values.length, 4, "all four positions must be used");
  assert.ok(Math.max(...values) - Math.min(...values) <= 2, `repetition must be spread almost evenly, got ${values}`);
}
console.log("smart-draw-rule.test.js: نجح — السحب يتجنّب تكرار المواضع لنفس المستوى والجنس والمركز، ويبقى الجزء عشوائياً");
