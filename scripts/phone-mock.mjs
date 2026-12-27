// 폰 화면(src-tauri/assets/remote.html)을 맥의 Julgi 없이 띄워 본다. 가짜 상태를 돌려주는 작은 서버.
//   node scripts/phone-mock.mjs [port]   →  http://localhost:1431/?t=x  (브라우저를 폰 폭으로 줄여서 본다)
//   /frame?dark 는 어두운 화면. ?empty 를 붙이면 세션이 하나도 없는 처음 상태. ?down 을 붙이면 맥에 닿지 않는 상태. /hang.js 는 끝내 답하지 않는다. 터미널(/api/term)은 흉내 내지 않는다.
import { createHash } from "node:crypto";
import http from "node:http";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const page = fileURLToPath(new URL("../src-tauri/assets/remote.html", import.meta.url));
const asset = (name) => fileURLToPath(new URL(`../src-tauri/assets/${name}`, import.meta.url));
const port = Number(process.argv[2]) || 1431;
const min = 60_000;
const LONG = "원인은 `RefundCalculator.kt:88` 에서 쿠폰별로 따로 반올림하기 때문입니다.\n\n## 고친 것\n\n- 합계를 먼저 구한 뒤 한 번만 반올림\n- `RefundCalculatorTest` 에 쿠폰 두 개 겹치는 경우 추가\n\n```kotlin\nval total = coupons.sumOf { it.amount }\nreturn total.setScale(0, RoundingMode.HALF_UP)\n```\n\n| 경우 | 전 | 후 |\n|---|---|---|\n| 쿠폰 2개 | 1,001원 | 1,000원 |\n\nPR을 올릴까요?";

const state = (empty) => {
  const now = Date.now();
  const s = (key, name, repo, st, label, ago, more = {}) => ({ key, id: "id-" + key, pty: 1, now: "", name, repo, said: now - ago * min - min, state: st, label, since: now - ago * min, seen: false, unsure: false, why: "", changed: "", dir: "/tmp/" + repo, model: "Opus 5.5", choices: [], chain: [], ...more });
  const sessions = empty ? [] : [
    s("a", "쿠폰 중복 환불 수정", "acme-api", "wait", "내 차례", 42, { changed: "파일 3 +41 −12", why: "PR을 올릴지 묻는다", pr: { number: 1852, url: "https://example.com/pr/1852" }, progress: { goal: "쿠폰이 겹칠 때 환불 금액이 1원 어긋나는 문제 고치기", done: "원인을 찾고 테스트를 추가했다", left: "PR 올리기", blocked: "" } }),
    s("b", "JDK 21 교체", "acme-infra", "ask", "확인이 필요함", 5, { choices: [{ n: 1, label: "Yes" }, { n: 2, label: "Yes, and don't ask again for gradle commands" }, { n: 3, label: "No, and tell Claude what to do differently" }], why: "./gradlew build 실행 허락" }),
    s("c", "알림 스펙 정리", "acme-admin", "run", "일하는 중", 1, { now: "⏺ Read(src/notify/spec.md)\n  ⎿ 214 lines\n⏺ 알림 종류를 표로 정리하는 중입니다…" }),
    s("d", "아주 긴 제목의 세션은 한 줄에서 어떻게 잘리는지 보는 용도로 넣어 둔 것", "acme-shop-with-a-long-name", "wait", "내 차례", 190, { seen: true, why: "한도에 걸림 · 15:00에 이어 감" }),
    s("e", "검색 색인 재구성", "acme-shop", "", "열려 있음", 600),
  ];
  return {
    at: now, recent: 4, spaces: [], sessions,
    sleeping: empty ? [] : ["로그인 실패 로그 조사", "배포 스크립트 정리", "README 번역"].map((name, i) => ({ id: "z" + i, name, repo: i ? "acme-api" : "acme-shop", at: now - (i + 1) * 86400e3 })),
    folders: [{ repo: "기본 폴더 · prj", cwd: "/tmp" }, { repo: "acme-api", cwd: "/tmp/acme-api" }, { repo: "acme-admin", cwd: "/tmp/acme-admin" }, { repo: "acme-shop", cwd: "/tmp/acme-shop" }],
    sql: empty ? [] : [{ repo: "acme-api", pending: 2, before: 1, drafts: 1 }],
    acts: empty ? [] : [["대신 답함", "「계속할까요?」에 계속하라고 답했다"], ["재움", "검색 색인 재구성을 재웠다"], ["깨움", "PR에 리뷰가 달려 쿠폰 중복 환불 수정을 깨웠다"]].map(([kind, text], i) => ({ at: now - (i * 37 + 3) * min, kind, text })),
    usage: [{ name: "5h", used: 62 }, { name: "week", used: 43 }], ruleRuns: empty ? 0 : 2,
  };
};
const turns = (n) => Array.from({ length: n }, (_, i) => ({ said: i % 2 ? "테스트도 추가해 줘" : "쿠폰 두 개 겹칠 때 재현해봐", text: i === n - 1 ? LONG : `${i + 1}번째 답입니다. 재현했고 원인을 좁혔습니다.`, at: Date.now() - (n - i) * 9 * min }));

let polls = 0, terms = 0, starts = 0, started = false;
const handle = (req, res) => {
  const url = new URL(req.url, "http://x");
  const empty = (req.headers.referer || "").includes("empty");
  // 실제 서버처럼 답마다 표를 달고, 폰이 같은 표를 보내면 본문 없이 304로 답한다
  const json = (body) => {
    const text = JSON.stringify(body), tag = `"${createHash("md5").update(text).digest("hex")}"`;
    if (req.headers["if-none-match"] === tag) { res.writeHead(304, { ETag: tag }); return res.end(); }
    res.writeHead(200, { "Content-Type": "application/json", ETag: tag }); res.end(text);
  };
  // ?open=…: 손으로 누를 수 없는 곳(아이폰 시뮬레이터)에서 화면 하나를 바로 펴 놓고 본다
  const opens = {
    village: 'show("all"); replies = "village"; paint();',
    replies: 'show("all"); replies = "replies"; paint();',
    acts: 'show("acts");',
    term: 'show("one", "a"); startLive(state.sessions[0]); paint();',
    answer: 'show("one", "a"); setTimeout(() => $("answer-text").focus(), 1500);',
    run: 'show("one", "c");',
    ask: 'show("one", "b");',
    diff: 'show("one", "a"); openDiff(state.sessions[0]); setTimeout(() => document.querySelector("#diff-body summary").click(), 1000);',
    diffside: 'show("one", "a"); openDiff(state.sessions[0]); setTimeout(() => { document.querySelector("#diff-body summary").click(); setTimeout(() => (document.querySelector("#diff-body pre").scrollLeft = 999), 500); }, 1000);',
    asleep: 'show("one", "a"); const get = window.fetch; window.fetch = async (u, o) => { const r = await get(u, String(u).startsWith("/api/state") ? { ...o, headers: {} } : o); if (!String(u).startsWith("/api/state")) return r; const j = await r.json(); const a = j.sessions.shift(); j.sleeping.unshift({ id: a.id, name: a.name, repo: a.repo, at: Date.now() }); return new Response(JSON.stringify(j)); };',
    termoff: 'show("one", "a"); state.sessions[0].on = false; startLive(state.sessions[0]); paint();',
    toast: 'toast("쿠폰 중복 환불 수정: 내 차례", "a");',
  };
  if (url.pathname === "/" && opens[url.searchParams.get("open")]) {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    return res.end(readFileSync(page, "utf8").replace(/<\/script>\s*(?=<\/body>|<\/html>|$)/, `;setTimeout(() => { ${opens[url.searchParams.get("open")]} }, 1500);</script>`));
  }
  if (url.pathname === "/") { res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }); return res.end(url.searchParams.has("dark") ? readFileSync(page, "utf8").replaceAll("(prefers-color-scheme: dark)", "all") : readFileSync(page)); }
  // /frame: 넓은 브라우저에서 폰 폭 둘(390, 320)과 빈 상태를 나란히 본다
  if (url.pathname === "/frame") { res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }); return res.end(`<body style="margin:0;display:flex;gap:16px;padding:12px;background:#888">${[[390, ""], [320, ""], [390, "&empty"]].map(([w, q]) => `<iframe src="/?t=x${q}${url.searchParams.has("dark") ? "&dark" : ""}" style="width:${w}px;height:690px;border:0;border-radius:18px"></iframe>`).join("")}</body>`); }
  if (url.pathname === "/icon.png" || url.pathname === "/mascot.png") { res.writeHead(200, { "Content-Type": "image/png" }); return res.end(readFileSync(asset(url.pathname === "/icon.png" ? "remote-icon.png" : "remote-mascot.png"))); }
  // 터미널 보기: 실제 서버처럼 xterm을 내주고, 화면 글을 한 번 흘려보낸 뒤 연결을 열어 둔다
  const lib = { "/xterm.js": ["@xterm/xterm/lib/xterm.js", "text/javascript"], "/unicode11.js": ["@xterm/addon-unicode11/lib/addon-unicode11.js", "text/javascript"], "/xterm.css": ["@xterm/xterm/css/xterm.css", "text/css"] }[url.pathname];
  if (lib) { res.writeHead(200, { "Content-Type": lib[1] }); return res.end(readFileSync(fileURLToPath(new URL("../node_modules/" + lib[0], import.meta.url)))); }
  // ?off: 첫 세션의 터미널은 아직 안 켜져 있다. 켜 달라고 하면 2초 뒤에 켜진다
  if (url.pathname === "/api/start") { starts += 1; setTimeout(() => (started = true), 2000); return json({ ok: true }); }
  if (url.pathname === "/api/starts") return json({ starts });
  if (url.pathname === "/api/term" && (req.headers.referer || "").includes("off") && !started) { res.writeHead(404); return res.end('{"error":"no terminal"}'); }
  // ?reborn: 맥의 Julgi가 방금 다시 켜진 것처럼 처음 세 번은 터미널이 없다고 답한다
  if (url.pathname === "/api/term" && (req.headers.referer || "").includes("reborn") && ++terms <= 3) { res.writeHead(404); return res.end("{}"); }
  if (url.pathname === "/api/term") { res.writeHead(200, { "Content-Type": "application/octet-stream" }); res.flushHeaders(); /* 실제 맥처럼 붙은 뒤 0.3초쯤 지나 다시 그린다 */ return void setTimeout(() => { /* ?long: 밀어 볼 수 있게 지난 줄 200개 */ if ((req.headers.referer || "").includes("long")) res.write(Array.from({ length: 200 }, (_, i) => `지난 줄 ${i + 1}\r\n`).join("")); res.write("\x1b[2m$ claude --resume 7f3c…\x1b[0m\r\n\r\n\x1b[1m>\x1b[0m 쿠폰 두 개 겹칠 때 재현해봐\r\n\r\n⏺ RefundCalculator.kt:88 에서 쿠폰별로 따로 반올림합니다.\r\n  \x1b[2m테스트 추가: RefundCalculatorTest.kt\x1b[0m\r\n\r\n⏺ \x1b[32mBash\x1b[0m(./gradlew test --tests RefundCalculatorTest)\r\n  ⎿ BUILD SUCCESSFUL in 12s\r\n\r\n\x1b[1m>\x1b[0m "); }, 300); }
  // ?fail: 폰이 보낸 명령을 맥이 받지 못한다
  if (req.method === "POST" && (req.headers.referer || "").includes("fail")) { res.writeHead(500); return res.end("{}"); }
  // 답하지 않는 주소. 말없이 멈춘 망을 흉내 낼 때 쓴다
  if (url.pathname === "/hang.js") return;
  if (url.pathname === "/api/state" && (req.headers.referer || "").includes("down")) { res.writeHead(503); return res.end(); }
  // ?newer: 세 번째 받기부터 맥이 새 빌드가 된 것으로 친다
  if (url.pathname === "/api/state") {
    const now = state(empty);
    if ((req.headers.referer || "").includes("off") && now.sessions[0]) now.sessions[0].on = started;
    const body = JSON.stringify({ ...now, page: (req.headers.referer || "").includes("newer") && ++polls > 2 ? "b" : "a" });
    // 실제 서버처럼, 폰이 가진 것과 같으면 본문 없이 304로 답한다. 때를 적은 숫자는 부를 때마다 달라 빼고 견준다
    const tag = `"${createHash("md5").update(body.replace(/\d{13}/g, "")).digest("hex")}"`;
    if (req.headers["if-none-match"] === tag) { res.writeHead(304, { ETag: tag, "X-Age": "0" }); return res.end(); }
    res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", ETag: tag, "X-Age": "0" });
    return res.end(body);
  }
  if (url.pathname === "/api/upload") return json({ path: "/Users/me/.julgi/uploads/phone-1.jpg" });
  if (url.pathname === "/api/reply") return json({ text: LONG });
  if (url.pathname === "/api/now") return json({ now: "⏺ Bash(./gradlew test)\n  ⎿ Running… (" + (Math.floor(Date.now() / 3000) % 60) + "s)" });
  if (url.pathname === "/api/steps") return json({ steps: [["me", "알림 종류를 표로 정리해 줘"], ["mcp__claude-in-chrome__browser_batch", ""], ["mcp__plot-hub__get_ticket", "T-214"], ["Read", "src/notify/spec.md"], ["Grep", "NotificationType"], ["Read", "docs/notify.md"], ["say", "표로 옮기는 중입니다"], ["Edit", "docs/notify.md"], ["Bash", "npm test -- notify"]] });
  if (url.pathname === "/api/turns") return json({ turns: turns(6) });
  if (url.pathname === "/api/digest") return json({ turns: turns(5).map((t, i) => ({ ...t, id: "id-a", key: "a", name: "쿠폰 중복 환불 수정", repo: i % 2 ? "acme-api" : "acme-admin" })) });
  if (url.pathname === "/api/diff" || url.pathname === "/api/prdiff") return json({ cut: true, rest: ["83\t0\tdocs/research-journal.md", "-\t-\tassets/chart.png"], diff: "diff --git a/src/Refund.kt b/src/Refund.kt\n--- a/src/Refund.kt\n+++ b/src/Refund.kt\n@@ -86,5 +86,5 @@\n fun total(coupons: List<Coupon>): BigDecimal {\n-    return coupons.sumOf { it.amount.setScale(0, HALF_UP) }\n+    val total = coupons.sumOf { it.amount }\n+    return total.setScale(0, HALF_UP)\n }\n" });
  json({});
};
// ?slow: 느린 망. 맥에 묻는 것마다 1.5초 늦게 답한다
http.createServer((req, res) => ((req.headers.referer || "").includes("slow") && req.url.startsWith("/api/") ? setTimeout(() => handle(req, res), 1500) : handle(req, res))).listen(port, () => console.log(`http://localhost:${port}/?t=x`));
