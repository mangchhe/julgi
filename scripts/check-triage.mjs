// node scripts/check-triage.mjs — 판정 답을 읽는 것(src/triageAsk.ts)을 본다. 못 읽은 답은 ok가 아니고, 그래도 내 차례로 둔다
import assert from "node:assert";
import { parseTriage } from "../src/triageAsk.ts";

assert.deepEqual(parseTriage('{"need": false, "bot": 0, "why": "끝냈다고 보고했다"}'), { ok: true, need: false, bot: 0, why: "끝냈다고 보고했다" });
assert.deepEqual(parseTriage('```json\n{"need": true, "bot": 2, "why": "골라야 한다"}\n```'), { ok: true, need: true, bot: 2, why: "골라야 한다" });
for (const raw of ["", "usage limit reached", "{}", '{"need": "모름"}']) {
  const got = parseTriage(raw);
  assert.equal(got.ok, false, raw);
  assert.equal(got.need, true, raw);
}
console.log("triage ok");
