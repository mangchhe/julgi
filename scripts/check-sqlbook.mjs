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

// 되돌리기와 환경별 묶음 순서: 배포 전 → 시점 없음 → 배포 후, 같은 시점은 담은 순서. 확인 전·버린 것·이미 돌린 것은 뺀다
{
  const { todoFor, bundleFor, envsOf } = await import("../src/sqlbook.ts");
  const xs = fold([
    { op: "add", at: 1, id: "late", sql: "UPDATE a", note: "", phase: "after" },
    { op: "add", at: 2, id: "b1", sql: "ALTER b1", note: "첫째", phase: "before" },
    { op: "add", at: 3, id: "mid", sql: "ALTER m", note: "", phase: "" },
    { op: "add", at: 4, id: "b2", sql: "ALTER b2;", note: "", phase: "before" },
    { op: "add", at: 5, id: "dr", sql: "ALTER d", note: "", phase: "before", draft: true },
    { op: "add", at: 6, id: "gone", sql: "ALTER g", note: "", phase: "before" },
    { op: "drop", at: 7, id: "gone" },
    { op: "mark", at: 8, id: "b2", env: "stage" },
    { op: "mark", at: 9, id: "b1", env: "stage" },
    { op: "unmark", at: 10, id: "b1", env: "stage" },
  ]);
  assert.deepEqual(todoFor(xs, "stage").map((i) => i.id), ["b1", "mid", "late"]);
  assert.deepEqual(todoFor(xs, "prod").map((i) => i.id), ["b1", "b2", "mid", "late"]);
  assert.ok(bundleFor(xs, "stage").startsWith("-- b1 · 첫째 (before) [next]\nALTER b1;"));
  assert.deepEqual(envsOf(xs, "int, stage, prod", ["dev"]), ["int", "stage", "prod", "dev"]);
  console.log("sql bundle ok");
}

// 문장 풀이: 표와 무엇을, 그리고 되돌리기 어려운 것
{
  const { explain } = await import("../src/sqlbook.ts");
  const acts = explain(`-- 환불
ALTER TABLE refund ADD COLUMN rounded_amount DECIMAL(12, 0) NOT NULL DEFAULT 0, DROP COLUMN old_amount;
CREATE UNIQUE INDEX idx_refund_order ON refund (order_id);
UPDATE refund SET rounded_amount = ROUND(amount) WHERE rounded_amount = 0;
DELETE FROM coupon_log;
INSERT INTO coupon (id, name) VALUES (1, 'a'), (2, 'b');
CREATE TABLE coupon_rule (id BIGINT, name VARCHAR(20), PRIMARY KEY (id));`);
  assert.deepEqual(acts.map((a) => [a.kind, a.table]), [["danger", "refund"], ["schema", "refund"], ["data", "refund"], ["danger", "coupon_log"], ["data", "coupon"], ["schema", "coupon_rule"]]);
  assert.equal(acts[0].what, "+ rounded_amount decimal(12, 0), − old_amount");
  assert.equal(acts[1].what, "+ 유일 색인 (order_id)");
  assert.equal(acts[4].what, "행 2개 추가");
  console.log("sql explain ok");
}

// 요청용 복사: 제목, 그다음 배포 전 → 배포 후 차례. 이미 어느 환경에 돌렸어도 넣고, 확인 전·버린 것은 뺀다
{
  const { requestText } = await import("../src/sqlbook.ts");
  const xs = fold([
    { op: "add", at: 1, id: "a", sql: "UPDATE t SET x = 1 WHERE id = 2", note: "보정", phase: "after" },
    { op: "add", at: 2, id: "b", sql: "ALTER TABLE t ADD y INT;", note: "", phase: "before" },
    { op: "mark", at: 3, id: "b", env: "int" },
    { op: "add", at: 4, id: "c", sql: "DELETE FROM t", note: "", phase: "", draft: true },
  ]);
  assert.equal(requestText("acme · ABC-1", xs), "-- acme · ABC-1\n\n-- b (before)\nALTER TABLE t ADD y INT;\n\n-- a · 보정 (after)\nUPDATE t SET x = 1 WHERE id = 2;");
  console.log("sql request ok");
}
