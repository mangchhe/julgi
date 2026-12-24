// node scripts/check-rest.mjs — 어떤 세션을 재우고(canRest) 왼쪽 목록에서 접는지(isDormant) 본다
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
registerHooks({
  resolve(spec, ctx, next) {
    try {
      return next(spec, ctx);
    } catch (e) {
      if (spec.startsWith(".") && !/\.[a-z]+$/.test(spec)) return next(spec + ".ts", ctx);
      throw e;
    }
  },
});
const { canRest, isDormant, rankBy } = await import("../src/model.ts");
const H = 3_600_000, now = 1_000 * H;
const rest = (x) => canRest({ now, limit: 3 * H, usedAt: now - 4 * H, ...x });
for (const state of [undefined, "wait", "told"]) assert.equal(rest({ state, doing: "idle" }), true, String(state));
// 일하는 중, 허락을 묻는 중, 멈춘 것, 일감을 기다리거나 마친 것은 두고, 답이 끝났어도 뒤에서 명령이 돌면 둔다
for (const state of ["run", "ask", "stuck", "hold", "idle"]) assert.equal(rest({ state }), false, state);
for (const doing of ["shell", "busy"]) assert.equal(rest({ state: "wait", doing }), false, doing);
assert.equal(rest({ usedAt: now - 2 * H }), false);

const old = (x) => isDormant({ now, usedAt: now - 25 * H, calls: false, ...x });
assert.equal(old({ state: "wait" }), true); // 읽은 답
assert.equal(old({ state: "wait", calls: true }), false); // 안 읽은 답은 내 차례다
assert.equal(old({ state: "run" }), false);
assert.equal(old({ usedAt: now - 23 * H }), false);
assert.equal(old({ usedAt: 0 }), false); // 언제 썼는지 모르면 접지 않는다
assert.deepEqual(rankBy({ a: { state: "wait", since: 1 } }, {}, [], {}, () => true)("a"), [2, 1]);
console.log("rest ok");
