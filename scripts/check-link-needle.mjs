// 붙여 넣은 링크에서 기록을 찾을 조각을 제대로 뽑는지 본다
import { registerHooks } from "node:module";
import assert from "node:assert/strict";
registerHooks({ resolve: (s, c, next) => next(/^\.\.?\/[^.]*$/.test(s) ? s + ".ts" : s, c) });
const src = (await import("node:fs")).readFileSync(new URL("../src/Palette.tsx", import.meta.url), "utf8");
const body = src.match(/export const linkNeedle = (\(query: string\) => \{[\s\S]*?\n\});/)[1].replace("(query: string)", "(query)");
const linkNeedle = eval(body);
assert.equal(linkNeedle("https://claude.ai/artifact/3F2A1B4C-1111-2222-3333-444455556666?x=1"), "3f2a1b4c-1111-2222-3333-444455556666");
assert.equal(linkNeedle("https://github.com/acme/api/pull/12/files#diff"), "github.com/acme/api/pull/12/files");
assert.equal(linkNeedle("https://notion.so/page/"), "notion.so/page");
assert.equal(linkNeedle("환불 아티팩트"), "");
assert.equal(linkNeedle("refund-flow"), "");
console.log("link needle ok");
