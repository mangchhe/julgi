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
  const { todoFor, envsOf } = await import("../src/sqlbook.ts");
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

// 도구로 바로 돌린 SQL 줍기: DB 클라이언트로 실행한 쓰기 SQL만, 접속 정보 없이. 파일은 같은 차례에 쓴 기록에서 찾는다
{
  const { ranSql } = await import("../src/sqlbook.ts");
  const bash = (command) => ["Bash", { command }];
  // heredoc으로 psql에 넘긴 UPDATE → 담김
  assert.deepEqual(ranSql([bash("PGPASSWORD=s3cret psql -h db.local -U app app <<'SQL'\nUPDATE member SET score = 1 WHERE id = 7;\nSQL")]), [{ sql: "UPDATE member SET score = 1 WHERE id = 7;" }]);
  // psql -c "select ..." → 안 담김. \copy ... to 도
  assert.deepEqual(ranSql([bash('psql "$DB_URL" -c "select count(*) from member"'), bash("psql -c \"\\copy member to 'm.csv' csv\"")]), []);
  // psql -f 파일 + 같은 차례에 그 파일을 쓴 기록 → 파일 내용
  assert.deepEqual(ranSql([["Write", { file_path: "/tmp/s/fix.sql", content: "DELETE FROM coupon WHERE id = 3;\n" }], bash("psql -h db -f /tmp/s/fix.sql")]), [{ sql: "DELETE FROM coupon WHERE id = 3;", file: "/tmp/s/fix.sql" }]);
  assert.deepEqual(ranSql([bash("cat > fix.sql <<'EOF'\nALTER TABLE t ADD c INT;\nEOF\nmysql -uroot app < fix.sql")]), [{ sql: "ALTER TABLE t ADD c INT;", file: "fix.sql" }]);
  // psql -f 파일 + 쓴 기록 없음 → 내용 없이 감지만
  assert.deepEqual(ranSql([bash("psql -h db -f ./scratch/fix.sql")]), [{ sql: "", file: "./scratch/fix.sql" }]);
  // 프록시 경유 → 담김
  assert.deepEqual(ranSql([bash('echo "update orders set state = \'done\' where id = 9" | tsh db connect --db-user=app --db-name=shop shop-db')]), [{ sql: "update orders set state = 'done' where id = 9" }]);
  // 접속 문자열에 비밀번호 → SQL만, 비밀번호 없음
  const withPw = ranSql([bash("psql 'postgres://app:hunter2@db:5432/app' -c \"insert into flag (k) values ('x')\" <<'SQL'\n\\c postgres://app:hunter2@db/other\nupdate flag set v = 1 where k = 'x';\nSQL")]);
  assert.ok(withPw.length === 2 && !JSON.stringify(withPw).includes("hunter2"), JSON.stringify(withPw));
  // 같은 차례에 julgi sql add로 이미 담음 → 줍지 않음
  assert.deepEqual(ranSql([bash("~/.julgi/bin/julgi sql add --after \"보정\" <<'SQL'\nUPDATE member SET score = 1 WHERE id = 7;\nSQL"), bash("psql app <<'SQL'\nUPDATE member SET score = 1 WHERE id = 7;\nSQL")]), []);
  // DB 클라이언트가 없는 명령, mysql -f(--force), 같은 SQL 두 번 → 하나
  assert.deepEqual(ranSql([bash('grep -n "update member set" src/a.ts'), bash('mysql -f -uroot -e "drop table tmp_x" app'), bash('mysql -uroot -e "drop table tmp_x" app')]), [{ sql: "drop table tmp_x" }]);
  console.log("sql ran ok");
}
