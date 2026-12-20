// 열린 세션의 묶음과 번호: 묶음은 처음 연 레포 순, 묶음 안은 칸 자리(왼쪽부터) → 칸 밖은 연 순서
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
const { openGroups, numIn, rankBy, sentDone, config, swapPane } = await import("../src/model.ts");

// 칸이 좁아 바꿔 끼울 칸: 빈 칸 → 초점·고정이 아닌 가장 오래 안 본 칸(같으면 오른쪽) → 없으면 지금 칸
assert.equal(swapPane(["a", "b", "c"], 0, [], { b: 5, c: 9 }), 1);
assert.equal(swapPane(["a", "b", "c"], 0, ["b"], { b: 5, c: 9 }), 2);
assert.equal(swapPane(["a", "b", "c"], 1, [], {}), 2);
assert.equal(swapPane(["a", "b", null], 0, [], {}), 2);
assert.equal(swapPane(["a", "b"], 0, ["b"], {}), 0);
assert.equal(swapPane(["a"], 0, [], {}), 0);
// 일하는 중인 칸은 바꾸지 않는다. 바꿀 것이 없으면 -1(옆에 낸다)
const busy = (k) => k !== "c";
assert.equal(swapPane(["a", "b", "c"], 0, [], { c: 99 }, busy), 2);
assert.equal(swapPane(["a", "b"], 0, [], {}, busy), -1);
assert.equal(swapPane(["c", "b"], 0, [], {}, busy), 0);

const o = (key, repo) => ({ key, label: key, cwd: "/" + repo, sessionId: key });
const open = [o("a1", "api"), o("b1", "app"), o("a2", "api"), o("a3", "api"), o("a4", "api")];
const repoOf = (x) => x.cwd.slice(1);
// 칸에 a3, a1이 이 차례로 떠 있으면 a3이 1, a1이 2, 칸 밖의 a2, a4가 3, 4
const groups = openGroups(open, [], repoOf, ["a3", "a1"]);
assert.deepEqual(groups.map((g) => g.repo), ["api", "app"]);
assert.deepEqual(groups[0].keys, ["a3", "a1", "a2", "a4"]);
assert.deepEqual(["a3", "a1", "a2", "a4", "b1"].map((k) => numIn(groups, k)), [1, 2, 3, 4, 1]);
// 일감을 맡은 세션은 번호가 없다
const tasks = [{ session: "a2", lead: "a1" }];
assert.equal(numIn(openGroups(open, tasks, repoOf, []), "a2"), 0);
// 칸 밖은 내 차례(오래 기다린 것이 위) → 일하는 중 → 쉬는 것. 같은 등급은 연 순서(방금 보낸 것은 일하는 것들 끝) 칸에 뜬 것은 상태와 상관없이 맨 앞
const more = [...open, o("a5", "api"), o("a6", "api")];
const states = { a2: { state: "idle", since: 1 }, a4: { state: "wait", since: 20 }, a5: { state: "run", since: 5 }, a6: { state: "ask", since: 10 }, a1: { state: "wait", since: 1 } };
const rank = rankBy(states, {}, []);
assert.deepEqual(openGroups(more, [], repoOf, ["a3"], rank)[0].keys, ["a3", "a1", "a6", "a4", "a5", "a2"]);
// PR에 일이 생긴 쉬는 세션은 내 차례로 본다
assert.deepEqual(rankBy(states, { a2: "x" }, [])("a2")[0], 0);
// 방금 보낸 세션은 아직 상태가 없어도 쉬는 것보다 앞이다
assert.deepEqual(rankBy({}, {}, [], { x9: {} })("c:x9")[0], 1);
// 설정으로 연 순서로 되돌린다
config.listByOpen = true;
assert.deepEqual(openGroups(more, [], repoOf, ["a3"], rank)[0].keys, ["a3", "a1", "a2", "a4", "a5", "a6"]);
config.listByOpen = false;
// 맡긴 일의 결과: 맡긴 뒤에 바뀐 상태만 친다. 맡기는 순간 남아 있던 지난 답은 결과가 아니다
const gave = { at: 100, text: "", new: false };
assert.equal(sentDone(gave, { state: "wait", since: 50 }), false);
assert.equal(sentDone(gave, { state: "run", since: 150 }), false);
assert.equal(sentDone(gave, { state: "wait", since: 200 }), true);
assert.equal(sentDone(gave, undefined), false);
console.log("open groups ok");
