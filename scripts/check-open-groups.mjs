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
const { openGroups, numIn } = await import("../src/model.ts");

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
console.log("open groups ok");
