// node scripts/check-sqlbook.mjs — SQL 장부(src/sqlbook.ts)가 답에서 SQL을 제대로 줍고, 사건을 제대로 접는지 본다
import assert from "node:assert";
import { extract, fold, pending, drafts, norm, render } from "../src/sqlbook.ts";

const reply = [
  "이렇게 바꿉니다.",
  "```sql",
  "ALTER TABLE member ADD COLUMN score INT NOT NULL DEFAULT 0;",
  "```",
  "확인용:",
  "```sql",
  "SELECT count(*) FROM member;",
  "```",
  "```bash",
  "UPDATE는 셸에서 하지 않는다",
  "```",
  "```",
  "-- 데이터 보정",
  "UPDATE member SET score = 10 WHERE grade = 'A';",
  "```",
].join("\n");
assert.deepEqual(extract(reply).map((s) => s.split("\n").pop()), ["ALTER TABLE member ADD COLUMN score INT NOT NULL DEFAULT 0;", "UPDATE member SET score = 10 WHERE grade = 'A';"]);
assert.equal(norm("ALTER  TABLE x -- c\n ADD y;"), norm("alter table x add y;"));

const items = fold([
  { op: "add", at: 1, id: "a", sql: "ALTER 1", note: "점수 열", phase: "before" },
  { op: "add", at: 2, id: "b", sql: "UPDATE 2", note: "", phase: "after", draft: true },
  { op: "add", at: 2, id: "a", sql: "dup", note: "", phase: "" },
  { op: "mark", at: 3, id: "a", env: "dev" },
  { op: "cut", at: 4, ver: "v1.2.0" },
  { op: "add", at: 5, id: "c", sql: "CREATE 3", note: "", phase: "" },
  { op: "drop", at: 6, id: "c" },
]);
assert.equal(items.length, 3);
assert.deepEqual(items.map((i) => i.ver), ["v1.2.0", "v1.2.0", "next"]);
assert.deepEqual(pending(items).map((i) => i.id), ["a"]);
assert.deepEqual(drafts(items).map((i) => i.id), ["b"]);
const done = fold([{ op: "add", at: 1, id: "a", sql: "x", note: "", phase: "" }, { op: "mark", at: 2, id: "a", env: "prod" }]);
assert.equal(pending(done).length, 0);
assert.match(render("repo", items, ["dev", "prod"], true), /운영 미적용 1건 \(배포 전에 돌릴 것 1건\) · 확인 전 1건/);
console.log("sqlbook ok");
