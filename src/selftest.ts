// 개발 중 점검: JULGI_SELFTEST를 주고 띄우면 화면이 실제로 도는지 몇 가지를 해 보고
// 결과를 ~/.julgi/julgi.log에 적는다. 사람이 화면을 못 볼 때 쓰려고 둔다.
import { invoke } from "@tauri-apps/api/core";
import type { RefObject } from "react";
import * as terms from "./terms";
import { buildFolders, config, newCommand } from "./model";
import { rankFolders } from "./route";
import type { Open, Session, TermState, Thread } from "./model";
import type { RouteNote, Target } from "./Send";

const log = (label: string, value: unknown) =>
  invoke("log_line", { line: `[selftest] ${label}: ${typeof value === "string" ? value : JSON.stringify(value)}` });
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

type Actions = RefObject<{
  openTerm: (o: Open, command?: string) => void;
  close: (key: string) => void;
  handoff: (key: string) => void;
  dispatch: (target: Target, message: string, note: RouteNote, viaHandoff?: boolean) => Promise<string | void>;
  show: (key: string) => void;
  split: () => void;
  finishThread: (sessionId: string) => void;
}>;
type Live = RefObject<{ open: Open[]; states: Record<string, TermState>; panes: (string | null)[]; sessions: Session[]; threads: Thread[] }>;

const until = async (check: () => boolean, ms: number) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (check()) return true;
    await wait(1000);
  }
  return false;
};

// 갈아타기를 진짜 Claude로 끝까지 돌려 본다 (호출 세 번쯤 든다)
async function handoffTest(actions: Actions, live: Live) {
  // 이미 믿는다고 해 둔 폴더에서 돌린다 (새 폴더는 확인 창에서 멈춘다)
  const home = await invoke<string>("default_dir", { path: null });
  const id = crypto.randomUUID();
  const first = "c:" + id;
  const isWaiting = (key: string) => ["wait", "ask"].includes(live.current!.states[key]?.state ?? "");
  actions.current!.openTerm({ key: first, label: "점검 갈아타기", cwd: home, sessionId: id }, `${newCommand(id)} "점검 중이다. 숫자 42를 기억하고 '기억함'이라고만 답해."`);
  await log("handoff first id", id);
  await wait(6000);
  await log("handoff debug", { panes: live.current!.panes, has: terms.has(first), pty: terms.idOf(first) ?? null, bodies: [...document.querySelectorAll(".pane-body")].map((b) => b.children.length) });
  await log("handoff early screen", terms.text(first).slice(0, 500).replace(/\n+/g, " | "));
  await log("handoff first ready", await until(() => isWaiting(first), 120_000));
  actions.current!.handoff(first);
  const next = () => live.current!.open.find((o) => o.key !== first && o.key.startsWith("c:"));
  await log("handoff new session opened", await until(() => !!next(), 200_000));
  const second = next();
  if (second) {
    await log("handoff second id", second.sessionId ?? "");
    await log("handoff second ready", await until(() => isWaiting(second.key), 150_000));
    await log("handoff second screen", terms.text(second.key).slice(-700).replace(/\n+/g, " | "));
    await log("handoff shown in pane", live.current!.panes.includes(second.key));
    await log("handoff threads", live.current!.threads.map((t) => ({ name: t.name, sessions: t.sessions.length })));
    await log("handoff memory", ((await invoke<string | null>("data_read", { name: `threads/${live.current!.threads[0]?.id}.md` })) ?? "없음").slice(0, 120));
    actions.current!.close(second.key);
  } else {
    await log("handoff first screen", terms.text(first).slice(-700).replace(/\n+/g, " | "));
  }
  actions.current!.close(first);
}

// 보내기를 진짜 Claude로 돌려 본다: 새 세션으로, 열린 세션으로, 잠든 세션으로 (호출 세 번)
async function sendTest(actions: Actions, live: Live) {
  const cwd = await invoke<string>("default_dir", { path: null });
  const isWaiting = (key: string) => ["wait", "ask"].includes(live.current!.states[key]?.state ?? "");
  const tail = (key: string) => terms.text(key).slice(-260).replace(/\n+/g, " | ");
  await actions.current!.dispatch({ kind: "new", cwd }, "점검 중이다. '받음 1'이라고만 답해.", { rank: -1 });
  const mine = () => live.current!.open.find((o) => o.label.startsWith("점검 중"));
  await until(() => !!mine(), 5000);
  await log("send new: opened hidden", !!mine() && !live.current!.panes.includes(mine()!.key));
  await log("send new: answered", await until(() => !!mine() && isWaiting(mine()!.key), 120_000));
  const key = mine()!.key;
  const id = mine()!.sessionId!;
  await log("send new: screen", tail(key));
  await log("send id", id);

  window.dispatchEvent(new Event("focus")); // 장부를 다시 읽게 한다
  await log("send: in ledger", await until(() => live.current!.sessions.some((s) => s.id === id), 60_000));
  const session = live.current!.sessions.find((s) => s.id === id);
  if (!session) return;
  const item = { session, name: session.title, memory: "" };

  await actions.current!.dispatch({ kind: "item", item }, "'받음 2'라고만 답해.", { rank: 0 });
  await until(() => live.current!.states[key]?.state === "run", 20_000);
  await log("send open: answered", await until(() => isWaiting(key), 120_000));
  await log("send open: screen", tail(key));

  actions.current!.close(key);
  await wait(1500);
  await actions.current!.dispatch({ kind: "item", item }, "'받음 3'이라고만 답해.", { rank: 0 });
  await log("send asleep: answered", await until(() => isWaiting(key), 150_000));
  await log("send asleep: screen", tail(key));
  await log("send asleep: stayed hidden", !live.current!.panes.includes(key));
  actions.current!.close(key);

  // 모델에게 묻기
  const asked = await invoke<string>("route_ask", {
    system: '너는 분류기다. JSON 한 줄만 답한다: {"pick": 번호 또는 "new", "why": "짧은 한 문장"}',
    prompt: "후보:\n0. 환불 금액 계산 (acme-api)\n1. 주문 목록 지연 (acme-admin)\n\n글: 쿠폰 겹치면 음수 나오는 거 봐줘\n",
  }).catch((e) => "실패: " + String(e));
  await log("route ask", asked.trim().slice(0, 200));

  // 잠든 세션을 갈아탄 뒤 보내기
  await wait(1500);
  await actions.current!.dispatch({ kind: "item", item }, "'받음 4'라고만 답해.", { rank: 0 }, true);
  const fresh = () => live.current!.open.find((o) => o.key !== key && o.key.startsWith("c:"));
  await log("handoff-send: new session", await until(() => !!fresh(), 240_000));
  const born = fresh();
  if (born) {
    await log("handoff-send: answered", await until(() => isWaiting(born.key), 150_000));
    await wait(1500);
    await log("handoff-send: reply", ((await invoke<string | null>("last_reply", { sessionId: born.sessionId })) ?? "").slice(0, 120));
    await log("handoff-send: thread", live.current!.threads.map((t) => ({ name: t.name, sessions: t.sessions })));
    await log("handoff-send: hidden", !live.current!.panes.includes(born.key));
    actions.current!.close(born.key);
  }
  actions.current!.close(key);
}

/** 칸 채우기, 기본 폴더, 폴더 고르기, 끝내기. Claude를 부르지 않고 셸과 상태 파일로만 본다 */
async function tendTest(actions: Actions, live: Live) {
  const a = actions.current!;
  const panes = () => live.current!.panes;
  const state = (s: string) => `printf ${s} > ~/.julgi/state/$JULGI_TERM`;
  const [A, B, C] = ["s:tend-a", "s:tend-b", "s:tend-c"];
  for (const o of [...live.current!.open]) a.close(o.key);
  await wait(500);

  // 1. 가려진 채 기다리는 세션은 빈 칸이 생기면 올라온다
  a.openTerm({ key: A, label: "A", cwd: "/tmp" }, `sleep 2; ${state("wait")}; sleep 90`);
  await wait(1500);
  a.openTerm({ key: B, label: "B", cwd: "/tmp" }, `${state("wait")}; sleep 14; ${state("run")}; sleep 90`);
  await wait(4500);
  await log("tend: A hidden and waiting", !panes().includes(A) && live.current!.states[A]?.state === "wait");
  a.split();
  await log("tend: A filled the new pane", await until(() => panes().includes(A), 6000));

  // 2. 답을 보낸(다시 일하기 시작한) 칸은 다음 기다리는 세션으로 넘어간다
  a.openTerm({ key: C, label: "C", cwd: "/tmp" }, "sleep 90"); // A가 있던 칸을 차지해 A를 다시 가린다
  await wait(1000);
  const at = panes().indexOf(B);
  await log("tend: A hidden again, B shown", at >= 0 && !panes().includes(A));
  await log("tend: B's pane moved on to A", await until(() => panes()[at] === A, 25000));
  await log("tend: panes", panes());
  for (const key of [A, B, C]) a.close(key);

  // 3. 기본 폴더와 새 줄기를 열 레포 고르기
  const base = await invoke<string>("default_dir", { path: null });
  await log("default dir", base);
  await log("default dir exists", await invoke("dirs_exist", { paths: [base, "/no/such/dir"] }));
  const folders = buildFolders(live.current!.sessions);
  await log("folders", folders.length);
  const pick = folders[Math.min(2, folders.length - 1)];
  if (pick) await log(`folder for "${pick.repo} 오류 좀 봐줘"`, rankFolders(`${pick.repo} 오류 좀 봐줘`, folders)[0]?.folder.repo === pick.repo);

  // 4. 마지막으로 주고받은 말 읽기, 끝내기와 되살리기
  const s = live.current!.sessions[0];
  if (s) {
    const pair = await invoke<[string, string] | null>("last_exchange", { sessionId: s.id });
    await log("last exchange", pair ? [pair[0].slice(0, 60), pair[1].length] : "없음");
    a.finishThread(s.id);
    await wait(300);
    await log("finish: done", live.current!.threads.find((t) => t.sessions.includes(s.id))?.done === true);
    await log("finish: gone from list", !(document.querySelector<HTMLElement>(".side-list")?.innerText ?? "").includes(s.title.slice(0, 20)));
    a.finishThread(s.id);
    await wait(300);
    await log("finish: revived", live.current!.threads.find((t) => t.sessions.includes(s.id))?.done === false);
  }
}

export async function selftest(actions: Actions, live: Live) {
  if (!(await invoke<boolean>("env_flag", { name: "JULGI_SELFTEST" }))) return;

  await wait(4000);
  if (await invoke<boolean>("env_flag", { name: "JULGI_SELFTEST_TRUST" })) {
    // 믿기로 한 폴더에서 Claude Code의 믿음 물음을 Julgi가 대신 넘기는지 (말은 걸지 않는다)
    const dir = "/tmp/julgi-trust-" + Date.now();
    await invoke("default_dir", { path: dir });
    config.autoTrust = ["/tmp", "/private/tmp"];
    const id = crypto.randomUUID();
    actions.current!.openTerm({ key: "c:" + id, label: "믿음 점검", cwd: dir, sessionId: id }, newCommand(id));
    await wait(5000);
    await log("trust: screen at 5s", terms.text("c:" + id).slice(0, 300).replace(/\n+/g, " | "));
    await wait(9000);
    const screen = terms.text("c:" + id);
    await log("trust: dialog gone", !/Yes, I trust this folder/.test(screen));
    await log("trust: screen at 14s", screen.slice(-300).replace(/\n+/g, " | "));
    actions.current!.close("c:" + id);
    return void log("done", "ok");
  }
  if (await invoke<boolean>("env_flag", { name: "JULGI_SELFTEST_TEND" })) {
    await tendTest(actions, live);
    return void log("done", "ok");
  }
  if (await invoke<boolean>("env_flag", { name: "JULGI_SELFTEST_SEND" })) {
    await sendTest(actions, live);
    return void log("done", "ok");
  }
  // 터미널이 앱보다 오래 사는지: 한 번 띄워 두고 앱을 죽인 뒤, 다시 띄워 같은 프로세스에 붙는지 본다.
  // 두 번 다 같은 pid가 한 줄만 나와야 한다(새로 띄웠으면 pid가 다르고, 명령이 다시 돌았으면 두 줄이다)
  if (await invoke<boolean>("env_flag", { name: "JULGI_SELFTEST_HOLD" })) {
    // 켤 때마다 다른 열쇠를 쓴다. 같은 열쇠면 지난번 배치를 되살리며 그 자리에 셸이 먼저 뜬다
    const key = "c:selftest-hold-" + Date.now();
    // 세션 ID가 있는 명령이어야 지킴이가 그 이름으로 남는다
    // JULGI_SELFTEST_HOLD_CLAUDE를 같이 주면 진짜 Claude를 띄운다(말은 걸지 않는다). 다시 붙었을 때 화면이 그대로인지 본다
    const real = await invoke<boolean>("env_flag", { name: "JULGI_SELFTEST_HOLD_CLAUDE" });
    // JULGI_SELFTEST_HOLD_FLOW: 줄을 계속 찍는 프로그램. 앱이 꺼져 있던 동안의 줄까지 빠짐없이 이어지는지 본다
    const flow = await invoke<boolean>("env_flag", { name: "JULGI_SELFTEST_HOLD_FLOW" });
    const command = real
      ? newCommand("33333333-3333-4333-8333-333333333333")
      : flow
        ? "echo --session-id 44444444-4444-4444-8444-444444444444 > /dev/null; i=0; while true; do echo n$i; i=$((i+1)); sleep 0.1; done"
        : "echo --session-id 22222222-2222-4222-8222-222222222222 > /dev/null; echo HOLD_PID=$$; printf wait > ~/.julgi/state/$JULGI_TERM; cat";
    actions.current!.openTerm({ key, label: "점검", cwd: "/tmp" }, command);
    await wait(real ? 10000 : 3000);
    if (flow) {
      // 찍힌 번호가 0부터 하나도 안 빠지고 이어지는가
      const nums = (terms.text(key, 100000).match(/^n\d+$/gm) ?? []).map((n) => Number(n.slice(1)));
      await log("flow", { first: nums[0], last: nums[nums.length - 1], count: nums.length, gaps: nums.filter((n, i) => i > 0 && n !== nums[i - 1] + 1).length });
    }
    await log("hold text", terms.text(key).slice(0, 700).replace(/\n+/g, " | "));
    await log("hold state", live.current!.states[key] ?? "없음");
    await log("held", await invoke("held_sessions"));
    if (await invoke<boolean>("env_flag", { name: "JULGI_SELFTEST_HOLD_END" })) actions.current!.close(key);
    return void log("done", "ok");
  }
  // 출력이 계속 흐를 때의 부하를 밖에서 재게(sample, ps), 보이는 터미널 하나에 20초 동안 초당 100줄쯤 색 있는 글을 흘린다.
  // Claude Code가 답을 쓰는 동안과 비슷한 양이다. 끝에 그동안 화면(App)이 몇 번 다시 그려졌는지 적는다
  if (await invoke<boolean>("env_flag", { name: "JULGI_SELFTEST_STREAM" })) {
    const key = "s:selftest-stream";
    actions.current!.openTerm({ key, label: "점검", cwd: "/tmp" }, "i=0; while [ $i -lt 2000 ]; do printf '\\033[32m⏺\\033[0m line %d \\033[2mthe quick brown fox jumps over the lazy dog\\033[0m\\n' $i; i=$((i+1)); sleep 0.01; done; sleep 3");
    await log("stream", "started");
    const frames = { n: 0 };
    const tick = () => (frames.n++, requestAnimationFrame(tick));
    requestAnimationFrame(tick);
    const t0 = performance.now();
    await wait(20000);
    await log("stream", { seconds: Math.round((performance.now() - t0) / 1000), framesPerSecond: Math.round(frames.n / ((performance.now() - t0) / 1000)), lines: terms.text(key, 100000).split("\n").length });
    actions.current!.close(key);
    return void log("done", "ok");
  }
  // 터미널이 메모리를 얼마나 쓰는지 밖에서 재게 단계를 나눠 띄운다: 6초 빈 채로 → 터미널 넷(글 조금) 10초 → 넷 모두 150자짜리 2만 줄을 찍고 12초.
  // 재는 것은 밖에서 한다(footprint <웹뷰 프로세스>). 여기서는 단계가 바뀐 때만 적는다
  if (await invoke<boolean>("env_flag", { name: "JULGI_SELFTEST_MEM" })) {
    await log("mem", "stage empty");
    await wait(6000);
    const keys = [0, 1, 2, 3].map((i) => "s:selftest-mem-" + i);
    for (const key of keys) actions.current!.openTerm({ key, label: "점검", cwd: "/tmp" }, "echo small; cat");
    await log("mem", "stage four terminals");
    await wait(10000);
    // 안 보이던 터미널을 다시 칸에 올리는 데 걸리는 시간(가속을 다시 얻는다)
    const t0 = performance.now();
    actions.current!.show(keys[0]);
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
    await log("mem", { showAgainMs: Math.round(performance.now() - t0) });
    const line = "x".repeat(150);
    for (const key of keys) terms.send(key, `\x03`);
    for (const key of keys) actions.current!.close(key);
    const big = [0, 1, 2, 3].map((i) => "s:selftest-big-" + i);
    for (const key of big) actions.current!.openTerm({ key, label: "점검", cwd: "/tmp" }, `yes ${line} | head -20000; cat`);
    await log("mem", "stage four terminals with 20000 lines each");
    await wait(12000);
    await log("mem", { lines: big.map((key) => terms.text(key, 100000).split("\n").length) });
    for (const key of big) actions.current!.close(key);
    return void log("done", "ok");
  }
  // 폴더 창, 편집기, 깃 그래프가 실제 웹뷰와 실제 뒷단에서 도는지. JULGI_SELFTEST_REPO에 볼 레포, JULGI_SELFTEST_TMP에 써 볼 빈 폴더를 준다
  if (await invoke<boolean>("env_flag", { name: "JULGI_SELFTEST_FILES" })) {
    const repo = await invoke<string>("env_value", { name: "JULGI_SELFTEST_REPO" });
    const tmp = await invoke<string>("env_value", { name: "JULGI_SELFTEST_TMP" });
    const q = <T extends Element>(sel: string) => document.querySelector<T>(sel);
    const press = (key: string, meta = false) => q<HTMLElement>(".fv")?.dispatchEvent(new KeyboardEvent("keydown", { key, metaKey: meta, bubbles: true, cancelable: true }));
    window.dispatchEvent(new CustomEvent("julgi:file", { detail: { path: repo + "/package.json" } }));
    await wait(2500);
    await log("files", { tree: document.querySelectorAll(".fv-node").length, name: q(".fv-head b")?.textContent, lines: document.querySelectorAll(".fv-code > div").length });
    // 고치기: 색칠본과 글 칸이 이 웹뷰에서도 글자 하나 어긋나지 않게 겹치는가
    press("e");
    await wait(800);
    const box = q<HTMLTextAreaElement>(".fv-edit");
    const paint = q<HTMLElement>(".fv-edit-paint");
    const gutter = q<HTMLElement>(".fv-gutter");
    if (box && paint && gutter) {
      const cs = (el: Element) => getComputedStyle(el);
      const keys = ["fontFamily", "fontSize", "lineHeight", "paddingTop", "paddingLeft", "tabSize", "whiteSpace", "letterSpacing"] as const;
      await log("editor", { differs: keys.filter((k) => cs(box)[k] !== cs(paint)[k]), heights: [box.scrollHeight, paint.scrollHeight], widths: [box.scrollWidth, paint.scrollWidth], gutterLineHeight: cs(gutter).lineHeight === cs(box).lineHeight, colors: new Set([...paint.querySelectorAll("span")].map((el) => cs(el).color)).size });
    } else await log("editor", "not shown");
    // 고치기를 끝낸다. Esc는 글 칸에 쳐야 한다(창에 치면 창이 닫힌다)
    box?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    await wait(400);
    // 깃 그래프와 커밋 하나의 변경
    press("g");
    await wait(2500);
    const rows = document.querySelectorAll<HTMLElement>(".fv-graph .rv-commit");
    rows[1]?.click();
    await wait(2500);
    await log("graph", { commits: rows.length, files: document.querySelectorAll(".gg-file").length, diffLines: document.querySelectorAll(".gg-file .rv-line").length });
    // 새 파일을 만들고, 쓰고, 다시 읽는다(써 볼 폴더에서)
    if (tmp) {
      const made = await invoke<string>("file_create", { root: tmp, rel: "a/b/new.txt" }).catch((e) => "ERR " + e);
      const wrote = await invoke("file_write", { path: made, text: "한글 hello\n", was: "" }).then(() => "ok", (e) => "ERR " + e);
      const stale = await invoke("file_write", { path: made, text: "x", was: "" }).then(() => "ok", () => "refused");
      await log("write", { made: made.endsWith("a/b/new.txt"), wrote, back: await invoke<string>("file_read", { path: made }).catch(() => "ERR"), stale, outside: await invoke("file_create", { root: tmp, rel: "../x" }).then(() => "made", () => "refused") });
    }
    return void log("done", "ok");
  }
  // 화면이 실제 웹뷰에서 제대로 그려지는지: 새로 쓴 CSS 기능을 이 웹뷰가 아는지, 좁은 칸 머리에서 표시가 잘리지 않는지, 그림이 열리는지
  // 로컬 미리 보기: JULGI_SELFTEST_WEB_URL의 쪽이 틀 안에서 실제로 뜨는가. 그 쪽이 parent.postMessage("julgi-peek-ok")를 보내야 한다
  const peek = await invoke<string | null>("env_value", { name: "JULGI_SELFTEST_WEB_URL" }).catch(() => null);
  if (peek) {
    let got = false;
    const hear = (e: MessageEvent) => void (e.data === "julgi-peek-ok" && (got = true));
    window.addEventListener("message", hear);
    window.dispatchEvent(new CustomEvent("julgi:file", { detail: { path: peek, url: peek } }));
    await until(() => got, 10000);
    window.removeEventListener("message", hear);
    const frame = document.querySelector<HTMLIFrameElement>(".web-frame")?.getBoundingClientRect();
    await log("web", { origin: location.origin, loaded: got, frame: frame ? [Math.round(frame.width), Math.round(frame.height)] : null });
    return;
  }
  if (await invoke<boolean>("env_flag", { name: "JULGI_SELFTEST_UI" })) {
    await log("webkit", navigator.userAgent.match(/AppleWebKit\/[\d.]+/)?.[0] ?? navigator.userAgent);
    await log("css", { container: CSS.supports("container-type: inline-size"), has: CSS.supports("selector(:has(a))"), colorMix: CSS.supports("color", "color-mix(in srgb, red 50%, blue)") });
    // 터미널 하나를 띄우고 칸 폭을 억지로 줄여 가며, 칸 머리의 표시가 경계 밖으로 나가는지 잰다
    const keys = ["s:selftest-ui"];
    actions.current!.openTerm({ key: keys[0], label: "아주 긴 이름의 점검용 터미널", cwd: "/tmp" }, "echo UI; sleep 20");
    await wait(2500);
    const panes = document.querySelector<HTMLElement>(".panes");
    const measured = [];
    for (const width of [560, 400, 300, 220]) {
      if (panes) panes.style.width = width + "px";
      await wait(300);
      const h = document.querySelector<HTMLElement>(".pane-head");
      if (!h) continue;
      const box = h.getBoundingClientRect();
      const kids = [...h.children].filter((el) => getComputedStyle(el).display !== "none");
      measured.push({ width: Math.round(box.width), shown: kids.length, clipped: kids.filter((el) => el.getBoundingClientRect().right > box.right + 0.5).length, title: Math.round(h.querySelector("b")?.getBoundingClientRect().width ?? 0) });
    }
    if (panes) panes.style.width = "";
    await log("pane heads", measured);
    // 그림 파일을 연다(앱 아이콘). 그림으로 그려졌으면 원래 크기가 나온다
    const icon = await invoke<string>("env_value", { name: "JULGI_SELFTEST_IMAGE" }).catch(() => "");
    if (icon) {
      window.dispatchEvent(new CustomEvent("julgi:file", { detail: { path: icon } }));
      await wait(1500);
      const img = document.querySelector<HTMLImageElement>(".fv-image");
      const body = document.querySelector(".fv-body")?.getBoundingClientRect();
      const at = img?.getBoundingClientRect();
      await log("image", img && body && at ? { natural: [img.naturalWidth, img.naturalHeight], gaps: [Math.round(at.left - body.left), Math.round(body.right - at.right), Math.round(at.top - body.top), Math.round(body.bottom - at.bottom)] } : "not shown");
    }
    keys.forEach((key) => actions.current!.close(key));
    return void log("done", "ok");
  }
  if (await invoke<boolean>("env_flag", { name: "JULGI_SELFTEST_HANDOFF" })) {
    await handoffTest(actions, live);
    return void log("done", "ok");
  }
  const side = document.querySelector<HTMLElement>(".side-list");
  await log("sidebar rows", side?.querySelectorAll(".row").length ?? -1);
  await log("sidebar text", (side?.innerText ?? "").slice(0, 500).replace(/\n+/g, " | "));

  const key = "s:selftest";
  actions.current!.openTerm({ key, label: "점검", cwd: "/tmp" }, "echo JULGI_한글_OK; pwd; echo $SHELL $TERM_PROGRAM; printf wait > ~/.julgi/state/$JULGI_TERM; sleep 4");
  await wait(2500);
  await log("term text", terms.text(key));
  await log("term state", live.current!.states[key] ?? "없음");
  await log("open while running", live.current!.open.length);
  await log("pane head", (document.querySelector<HTMLElement>(".pane-head")?.innerText ?? "").replace(/\n+/g, " | "));

  window.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyK", key: "k", metaKey: true }));
  await wait(400);
  await log("palette rows", document.querySelectorAll(".pal-item").length);
  await log("palette last", document.querySelector<HTMLElement>(".pal-item:last-child")?.innerText ?? "");
  window.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyK", key: "k", metaKey: true }));

  await wait(3500);
  await log("open after exit", live.current!.open.length);

  // Claude가 Julgi가 얹는 훅 설정으로 실제로 뜨는지 (말은 걸지 않는다)
  const claude = "c:selftest";
  actions.current!.openTerm({ key: claude, label: "점검 Claude", cwd: "/tmp" }, newCommand(crypto.randomUUID()));
  await wait(9000);
  await log("claude screen", terms.text(claude).slice(0, 400).replace(/\n+/g, " | "));
  actions.current!.close(claude);
  actions.current!.close(key);

  // 닫은 칸에 곧바로 다른 것을 열어도 뜨는지
  const again = "s:selftest2";
  actions.current!.openTerm({ key: again, label: "점검 2", cwd: "/tmp" }, "echo JULGI_AGAIN_OK; sleep 8");
  await wait(2500);
  await log("reopen in same pane", terms.text(again));
  window.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyW", key: "w", metaKey: true }));
  await wait(500);
  await log("open after cmd-w", live.current!.open.length);

  await log("done", "ok");
}
