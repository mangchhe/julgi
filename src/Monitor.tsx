import { memo, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { emitTo, listen } from "@tauri-apps/api/event";
import { ProgressLines } from "./Threads";
import { question } from "./Queue";
import { applyTheme } from "./themes";
import { Progress, hueOf } from "./model";
import type { Stage } from "./Board";
import { tr } from "./i18n";
import "./App.css";

/** 메인 창이 2초마다 보내 주는 지금 상태 */
export type MonitorCard = {
  key: string;
  id: string;
  name: string;
  repo: string;
  state: string;
  label: string;
  since: number;
  /** 일하는 중이면 화면의 마지막 몇 줄 */
  now: string;
  why: string;
  changed: string;
  model: string;
  choices: { n: number; label: string }[];
  calls: boolean;
  progress?: Progress;
  memory?: string;
  /** 상태가 바뀐 때들 (타임라인) */
  log: { s: string; at: number }[];
  /** 작업 보드와 같은 단계 */
  stage?: Stage;
  /** 일감을 맡긴 조율 세션의 id. 사무실에서 그 아래에 붙는다 */
  lead?: string;
};
export type MonitorState = {
  at: number;
  theme: string;
  sessions: MonitorCard[];
  usage: { name: string; used: number }[];
  /** ask: 누르면 이 말로 일을 던진다(울리는 Datadog 모니터 조사 같은) */
  news: { key?: string; kind: string; title: string; text: string; ask?: string }[];
  acts: { at: number; kind: string; text: string; key?: string }[];
  ruleRuns: number;
  today: Record<string, number>;
  started: number;
};
/** 관제 창이 메인 창에 시키는 것. 답하기·읽음·던지기는 메인 창이 늘 하던 길로 한다 */
export type MonitorDo = { kind: "show" | "answer" | "read" | "throw" | "press"; key?: string; text?: string };

const go = (d: MonitorDo) => void emitTo("main", "monitor-do", d);
const busy = (s: string) => s === "run" || s === "hold";
const hhmm = (at: number) => new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
/** 걸린 시간: 3분, 1시간 12분 */
const took = (ms: number) => {
  const m = Math.max(0, Math.floor(ms / 60_000));
  return m < 60 ? tr`${m}분` : tr`${Math.floor(m / 60)}시간 ${m % 60}분`;
};

/**
 * 관제 창 (⌘⇧M). 다른 모니터에 띄워 두고, 메인 창으로 가지 않고도 일을 던지고, 묻는 말에 답하고, 무엇이 돌아가는지 본다.
 * 왼쪽은 나를 기다리는 것, 가운데는 일하는 세션의 화면, 오른쪽은 오늘의 흐름과 소식이다.
 * 데이터는 메인 창이 보내 준 것만 쓴다. 모델을 부르지 않고, 내 차례 카드의 마지막 답 하나만 직접 읽는다
 */
export default function Monitor() {
  const [st, setSt] = useState<MonitorState | null>(null);
  const [text, setText] = useState("");
  const [sent, setSent] = useState<{ text: string; at: number } | null>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  // 사무실(직원 책상으로 보기)과 관제(세 칸)를 오간다. 고른 쪽은 이 창에만 기억한다
  const [view, setView] = useState<"office" | "board">(() => {
    try {
      return localStorage.getItem("julgi.monitor.view") === "board" ? "board" : "office";
    } catch {
      return "office";
    }
  });
  const pickView = (v: "office" | "board") => {
    setView(v);
    try {
      localStorage.setItem("julgi.monitor.view", v);
    } catch {
      /* 저장이 막혀도 이번에는 바뀐다 */
    }
  };
  useEffect(() => {
    const off = listen<MonitorState>("monitor-state", (e) => setSt(e.payload));
    void emitTo("main", "monitor-hello", null);
    const bye = () => void emitTo("main", "monitor-bye", null);
    window.addEventListener("beforeunload", bye);
    // 창을 보면 바로 칠 수 있게. 다른 칸에서 치는 중이면 두고, "/"는 어디서든 명령 칸으로
    const focus = () => !(document.activeElement instanceof HTMLTextAreaElement) && box.current?.focus();
    const slash = (e: KeyboardEvent) => e.key === "/" && !(document.activeElement instanceof HTMLTextAreaElement) && (e.preventDefault(), box.current?.focus());
    window.addEventListener("focus", focus);
    window.addEventListener("keydown", slash);
    return () => (void off.then((f) => f()), window.removeEventListener("beforeunload", bye), window.removeEventListener("focus", focus), window.removeEventListener("keydown", slash));
  }, []);
  useEffect(() => void (st?.theme && applyTheme(st.theme)), [st?.theme]);
  // 시계와 경과 시간이 흐르게
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  if (!st) return <div className="mo-wait">{tr`Julgi 메인 창을 기다리는 중`}</div>;
  const calls = st.sessions.filter((c) => c.calls).sort((a, b) => a.since - b.since);
  const working = st.sessions.filter((c) => !c.calls && busy(c.state)).sort((a, b) => a.since - b.since);
  const resting = st.sessions.filter((c) => !c.calls && !busy(c.state));
  const oldest = calls[0];
  // 세션마다 남은 일(요약이 적은 것). 나를 기다리는 카드에 이미 보이는 것은 뺀다
  const todo = st.sessions.filter((c) => c.progress?.left && !c.calls);
  // 지금 상황을 한 문장으로
  const say = [
    working.length ? tr`세션 ${working.length}개가 일하고 있다.` : tr`일하는 세션이 없다.`,
    calls.length ? tr`${calls.length}개가 나를 기다린다. 가장 오래 기다린 것은 "${oldest.name}" (${took(now - oldest.since)}).` : tr`나를 기다리는 것은 없다.`,
  ].join(" ");
  const throwIt = () => {
    const t = text.trim();
    if (!t) return;
    go({ kind: "throw", text: t });
    setSent({ text: t.split("\n")[0].slice(0, 80), at: Date.now() });
    setText("");
  };
  // 던진 뒤 Julgi가 어디로 보냈는지: 던진 뒤에 생긴 "보냄" 기록
  const routed = sent && st.acts.find((a) => a.at >= sent.at - 1000 && /^(보냄|Sent)$/.test(a.kind)); // i18n-ok
  return (
    <div className="mon">
      <header className="mon-hero">
        <div className="mon-big wait">
          <b>{calls.length}</b>
          <span>{tr`내 차례`}</span>
        </div>
        <div className="mon-big run">
          <b>{working.length}</b>
          <span>{tr`일하는 중`}</span>
        </div>
        <div className="mon-big">
          <b>{st.today["보냄"] ?? 0}</b> {/* i18n-ok */}
          <span>{tr`오늘 보낸 일`}</span>
        </div>
        <div className="mon-big">
          <b>{st.ruleRuns}</b>
          <span>{tr`대신 답함`}</span>
        </div>
        <div className="mon-say">
          <p>{say}</p>
          <div className="mon-uses">
            {st.usage.map((u) => (
              <span key={u.name} className={"mon-use" + (u.used >= 90 ? " high" : u.used >= 70 ? " mid" : "")}>
                {u.name}
                <i>
                  <u style={{ width: `${Math.min(100, u.used)}%` }} />
                </i>
                <b>{u.used.toFixed(0)}%</b>
              </span>
            ))}
          </div>
        </div>
        <div className="mon-clock">
          <div className="mon-views">
            <button type="button" className={view === "office" ? "on" : ""} onClick={() => pickView("office")}>
              {tr`함대`}
            </button>
            <button type="button" className={view === "board" ? "on" : ""} onClick={() => pickView("board")}>
              {tr`관제`}
            </button>
          </div>
          <b>{hhmm(now)}</b>
          <span>{new Date(now).toLocaleDateString([], { month: "long", day: "numeric", weekday: "short" })}</span>
        </div>
      </header>

      <div className="mon-cmd">
        <span className="mon-prompt">›</span>
        <textarea
          ref={box}
          rows={1}
          autoFocus
          value={text}
          placeholder={tr`무엇을 할까? Enter면 Julgi가 맞는 세션을 골라 보낸다 · ⇧Enter 줄바꿈 · / 로 여기 오기`}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) e.preventDefault(), throwIt();
          }}
        />
        {sent && (
          <small className="mon-sent">
            {routed ? routed.text : tr`보낼 곳을 정하는 중 · "${sent.text}"`}
          </small>
        )}
      </div>

      {view === "office" ? <Fleet st={st} now={now} /> : <main className="mon-grid">
        <section className="mon-col">
          <h2>
            {tr`나를 기다림`} <em>{calls.length}</em>
          </h2>
          <div className="mon-scroll">
            {calls.length === 0 && (
              <div className="mon-empty">
                <b>✓</b>
                <p>{tr`기다리는 것이 없다`}</p>
                <small>{working.length ? tr`세션이 묻거나 끝내면 여기로 온다` : tr`위에 일을 던지면 Julgi가 세션을 연다`}</small>
              </div>
            )}
            {calls.map((c) => (
              <Waiting key={c.key} c={c} now={now} />
            ))}
            {todo.length > 0 && (
              <>
                <h3>{tr`남은 일`}</h3>
                {todo.map((c) => (
                  <div key={c.key} className="mon-todo" onClick={() => go({ kind: "show", key: c.key })}>
                    <i className={"dot " + c.state} />
                    <b>{c.name}</b>
                    <span>{c.progress!.left}</span>
                  </div>
                ))}
              </>
            )}
          </div>
        </section>

        <section className="mon-col wide">
          <h2>
            {tr`일하는 중`} <em>{working.length}</em>
          </h2>
          <div className={"mon-scroll mon-works n" + Math.min(working.length, 3)}>
            {working.length === 0 && (
              <div className="mon-empty">
                <b>◌</b>
                <p>{tr`지금 일하는 세션이 없다`}</p>
              </div>
            )}
            {working.map((c) => (
              <div key={c.key} className="mon-work">
                <Head c={c} now={now} />
                <pre className="mon-term">{c.now || tr`화면을 기다리는 중`}</pre>
                {c.progress && <ProgressLines p={c.progress} />}
                {c.changed && <small className="mon-changed">{c.changed}</small>}
              </div>
            ))}
            {resting.length > 0 && (
              <div className="mon-rest">
                <h3>{tr`쉬는 중`}</h3>
                {resting.map((c) => (
                  <button key={c.key} type="button" className="mon-chip" onClick={() => go({ kind: "show", key: c.key })} title={c.progress?.left || c.memory || ""}>
                    <i className={"dot " + c.state} /> {c.name}
                    <small>{c.repo}</small>
                  </button>
                ))}
              </div>
            )}
          </div>
        </section>

        <section className="mon-col">
          <h2>{tr`오늘`}</h2>
          <div className="mon-scroll">
            <Timeline sessions={st.sessions} from={Math.max(st.started, now - 8 * 3_600_000)} now={now} />
            <div className="mon-today">
              <span>
                <b>{st.today["답함"] ?? 0}</b> {tr`답함`} {/* i18n-ok */}
              </span>
              <span>
                <b>{st.today["끝냄"] ?? 0}</b> {tr`끝낸 일`} {/* i18n-ok */}
              </span>
              <span>
                <b>{st.today["갈래"] ?? 0}</b> {tr`갈래`} {/* i18n-ok */}
              </span>
            </div>
            {st.news.length > 0 && <h3>{tr`소식`}</h3>}
            {st.news.map((n, i) => (
              <button
                key={i}
                type="button"
                className={"mon-news k-" + n.kind.toLowerCase()}
                title={n.ask ? tr`누르면 세션에 조사를 맡긴다` : undefined}
                onClick={() => (n.ask ? (go({ kind: "throw", text: n.ask }), setSent({ text: n.title.slice(0, 80), at: Date.now() })) : n.key && go({ kind: "show", key: n.key }))}
              >
                <em>{n.kind}</em>
                <b>{n.title}</b>
                <small>{n.text}</small>
              </button>
            ))}
            <h3>{tr`Julgi가 한 일`}</h3>
            {st.acts.map((a, i) => (
              <div key={i} className={"mon-act" + (a.key ? " link" : "")} onClick={() => a.key && go({ kind: "show", key: a.key })}>
                <small>{hhmm(a.at)}</small>
                <em>{a.kind}</em>
                <span>{a.text}</span>
              </div>
            ))}
          </div>
        </section>
      </main>}
    </div>
  );
}

/** 임무 단계: 작업 보드의 단계(분석 → 구현 → CI → 리뷰 → 배포 → 끝)를 항해에 빗댄 이름. 올리면 원래 이름이 보인다 */
const STEPS: [string, string][] = [
  [tr("탐사"), tr("분석")],
  [tr("건조"), tr("구현")],
  [tr("시운전"), "CI"],
  [tr("심사"), tr("리뷰")],
  [tr("발사"), tr("배포")],
  [tr("귀환"), tr("끝")],
];
const STEP_AT: Partial<Record<Stage, number>> = { analyze: 0, build: 1, ci: 2, cifail: 2, review: 3, changes: 3, merged: 4, deploy: 4, done: 5 };
/** 항해 일지에 남기는 것. 사람이 알 만한 일만(보냄·끝냄·답함…), 검토·주제 같은 속사정은 뺀다 */
const LOG_KINDS = /^(보냄|끝냄|답함|대신 답함|알람|읽음|Sent|Finished|Answered|Answered for you|Alert|Read)$/; // i18n-ok
const W = 1200;
const H = 800;
const cut = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + "…" : s);

/**
 * 함대: 프로젝트는 행성, 세션은 그 행성을 도는 함선이다. 일하는 함선은 엔진이 켜지고 궤도가 흐르며,
 * 나를 기다리는 함선은 주황 신호를 보내고, 쉬는 함선은 불을 끄고 떠 있다. 조율 세션이 맡긴 일감은 작은 위성으로 붙는다.
 * 함선을 고르면 오른쪽 지휘 패널에서 답하거나 임무를 본다. 터미널 글·모델·파일 같은 속사정은 보여 주지 않는다
 */
function Fleet({ st, now }: { st: MonitorState; now: number }) {
  const [picked, setPicked] = useState("");
  const [hover, setHover] = useState("");
  const mood = (c: MonitorCard) => (c.calls ? "calls" : busy(c.state) ? "run" : "rest");
  // 일하는 함선이 있을 때만 궤도를 돌린다(30fps 남짓). 쉬는 함선은 제자리
  const [t, setT] = useState(0);
  const moving = st.sessions.some((c) => mood(c) === "run");
  useEffect(() => {
    if (!moving) return;
    let raf = 0;
    let last = 0;
    const step = (ms: number) => {
      if (ms - last > 33) (last = ms), setT(ms / 1000);
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [moving]);
  const planets = [...new Set(st.sessions.map((c) => c.repo || "—"))];
  // 행성계는 바둑판에 놓는다. 마지막 줄이 덜 차면 가운데로 모은다
  const cols = Math.max(1, Math.ceil(Math.sqrt(planets.length)));
  const rows = Math.max(1, Math.ceil(planets.length / cols));
  const cw = W / cols;
  const ch = H / rows;
  const systems = planets.map((p, i) => {
    const ships = st.sessions.filter((c) => (c.repo || "—") === p);
    const row = Math.floor(i / cols);
    const inRow = row === rows - 1 ? planets.length - row * cols : cols;
    const r = Math.min(64, 36 + ships.length * 6);
    const top = Math.max(0, ch - (r + 70 + 46 + ships.length * 26)) / 2.4;
    return { p, ships, r, x: (W - inRow * cw) / 2 + ((i % cols) + 0.5) * cw, y: row * ch + top + r + 54 };
  });
  const sel = st.sessions.find((c) => c.key === picked) ?? st.sessions.filter((c) => c.calls).sort((a, b) => a.since - b.since)[0];
  const log = st.acts.filter((a) => LOG_KINDS.test(a.kind)).slice(0, 14);
  const stateText = (c: MonitorCard) => {
    const m = mood(c);
    return m === "calls" ? tr`신호 · ${took(now - c.since)}` : m === "run" ? tr`항해 · ${took(now - c.since)}` : tr`정박`;
  };
  return (
    <main className="of">
      <div className="of-space">
        <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="xMidYMid meet" role="img" aria-label={tr`함대 지도`}>
          <defs>
            <filter id="of-blur" x="-50%" y="-50%" width="200%" height="200%">
              <feGaussianBlur stdDeviation="4" />
            </filter>
            <filter id="of-soft" x="-50%" y="-50%" width="200%" height="200%">
              <feGaussianBlur stdDeviation="14" />
            </filter>
            <radialGradient id="of-shade" cx="70%" cy="72%" r="75%">
              <stop offset="0%" stopColor="#000" stopOpacity=".72" />
              <stop offset="55%" stopColor="#000" stopOpacity=".25" />
              <stop offset="100%" stopColor="#000" stopOpacity="0" />
            </radialGradient>
          </defs>
          <Stars />
          {systems.length === 0 && (
            <text className="of-empty" x={W / 2} y={H / 2} textAnchor="middle">
              {tr`출격한 함선이 없다. 위에 임무를 던지면 Julgi가 맞는 함선을 띄운다`}
            </text>
          )}
          {systems.map(({ p, ships, r, x, y }, si) => {
            const h = hueOf(p);
            const rx = r + 78;
            const ry = rx * 0.3;
            const tilt = -10;
            const cos = Math.cos((tilt * Math.PI) / 180);
            const sin = Math.sin((tilt * Math.PI) / 180);
            // 궤도 위 자리: 기울인 타원. 뒤쪽(위 반)은 행성 뒤로 숨는다
            const pos = (a: number) => {
              const ox = Math.cos(a) * rx;
              const oy = Math.sin(a) * ry;
              return { x: x + ox * cos - oy * sin, y: y + ox * sin + oy * cos, back: Math.sin(a) < 0 };
            };
            const placed = ships.map((c, i) => {
              const a0 = (i / ships.length) * Math.PI * 2 + 0.5 + si;
              const a = mood(c) === "run" ? a0 + t * 0.12 : a0;
              return { c, a, ...pos(a) };
            });
            const ship = ({ c, a, x: sx, y: sy, back }: (typeof placed)[number]) => {
              const m = mood(c);
              const small = !!c.lead && st.sessions.some((l) => l.id === c.lead);
              const on = sel?.key === c.key || hover === c.key;
              const k = (small ? 0.7 : 1) * (back ? 0.75 : 1);
              return (
                <g key={c.key} className={"of-ship " + m + (on ? " on" : "") + (back ? " back" : "")} onClick={() => setPicked(c.key)} onDoubleClick={() => go({ kind: "show", key: c.key })} onMouseEnter={() => setHover(c.key)} onMouseLeave={() => setHover("")}>
                  {m === "run" &&
                    [1, 2, 3, 4, 5, 6].map((j) => {
                      const q = pos(a - j * 0.07);
                      return <circle key={j} className="of-trail" cx={q.x} cy={q.y} r={2.6 * k * (1 - j / 7)} opacity={0.5 * (1 - j / 7)} />;
                    })}
                  {m === "calls" && <circle className="of-beacon" cx={sx} cy={sy} r={8} />}
                  {m !== "rest" && <circle className="of-glow" cx={sx} cy={sy} r={10 * k} filter="url(#of-blur)" />}
                  <circle className="of-core" cx={sx} cy={sy} r={3.4 * k} />
                  {on && <circle className="of-pick" cx={sx} cy={sy} r={9 * k} />}
                  <circle className="of-hit" cx={sx} cy={sy} r={16} />
                </g>
              );
            };
            const listY = y + Math.max(r, ry) + 40;
            return (
              <g key={p} style={{ "--h": h } as React.CSSProperties}>
                <ellipse className="of-orbit" cx={x} cy={y} rx={rx} ry={ry} transform={`rotate(${tilt} ${x} ${y})`} />
                {placed.filter((s) => s.back).map(ship)}
                {/* 행성: 대기 빛, 몸, 띠, 그림자, 고리(뒤 반은 행성에 가리고 앞 반은 위로) */}
                <circle cx={x} cy={y} r={r * 1.25} fill={`hsl(${h} 80% 60%)`} opacity=".28" filter="url(#of-soft)" />
                <radialGradient id={`of-p${si}`} cx="32%" cy="28%" r="80%">
                  <stop offset="0%" stopColor={`hsl(${h} 75% 78%)`} />
                  <stop offset="45%" stopColor={`hsl(${h} 55% 50%)`} />
                  <stop offset="100%" stopColor={`hsl(${h} 60% 18%)`} />
                </radialGradient>
                <clipPath id={`of-c${si}`}>
                  <circle cx={x} cy={y} r={r} />
                </clipPath>
                <g transform={`rotate(-18 ${x} ${y})`}>
                  <ellipse className="of-ring back" cx={x} cy={y} rx={r * 1.75} ry={r * 0.42} />
                </g>
                <circle cx={x} cy={y} r={r} fill={`url(#of-p${si})`} />
                <g clipPath={`url(#of-c${si})`} transform={`rotate(-18 ${x} ${y})`}>
                  {[-0.45, -0.1, 0.25, 0.55].map((b, j) => (
                    <ellipse key={j} cx={x} cy={y + b * r} rx={r * 1.2} ry={r * (0.07 + (j % 2) * 0.05)} fill="#fff" opacity={0.07 + (j % 2) * 0.04} />
                  ))}
                </g>
                <circle cx={x} cy={y} r={r} fill="url(#of-shade)" />
                <circle cx={x} cy={y} r={r} fill="none" stroke={`hsl(${h} 90% 80%)`} strokeOpacity=".35" strokeWidth="1.2" />
                <g transform={`rotate(-18 ${x} ${y})`}>
                  <clipPath id={`of-f${si}`}>
                    <rect x={x - r * 2} y={y} width={r * 4} height={r} />
                  </clipPath>
                  <ellipse className="of-ring" cx={x} cy={y} rx={r * 1.75} ry={r * 0.42} clipPath={`url(#of-f${si})`} />
                </g>
                {placed.filter((s) => !s.back).map(ship)}
                {/* 행성 이름과 그 궤도의 함선 목록 */}
                <text className="of-pname" x={x} y={listY} textAnchor="middle">
                  {p.toUpperCase()}
                </text>
                {ships.map((c, i) => {
                  const ry2 = listY + 26 + i * 26;
                  const m = mood(c);
                  const on = sel?.key === c.key || hover === c.key;
                  return (
                    <g key={c.key} className={"of-row " + m + (on ? " on" : "")} onClick={() => setPicked(c.key)} onDoubleClick={() => go({ kind: "show", key: c.key })} onMouseEnter={() => setHover(c.key)} onMouseLeave={() => setHover("")}>
                      <title>{c.name + "\n" + tr`두 번 누르면 메인 창에서 연다`}</title>
                      <rect className="of-rowbg" x={x - 150} y={ry2 - 16} width={300} height={23} rx={6} />
                      <circle className="of-rdot" cx={x - 138} cy={ry2 - 4.5} r={3.5} />
                      <text className="of-rname" x={x - 128} y={ry2}>
                        {cut(c.name, 15)}
                      </text>
                      <text className="of-rstate" x={x + 142} y={ry2} textAnchor="end">
                        {stateText(c)}
                      </text>
                    </g>
                  );
                })}
              </g>
            );
          })}
        </svg>
      </div>
      <aside className="of-side">
        {sel ? (
          sel.calls ? (
            <Waiting key={sel.key} c={sel} now={now} />
          ) : (
            <div className="of-mission">
              <div className="of-mhead" onClick={() => go({ kind: "show", key: sel.key })}>
                <b>{sel.name}</b>
                <small>
                  {sel.repo} · {busy(sel.state) ? tr`항해 중` : tr`정박`}
                  {sel.since > 0 ? ` · ${took(now - sel.since)}` : ""}
                </small>
              </div>
              {STEP_AT[sel.stage as Stage] !== undefined && <Route step={STEP_AT[sel.stage as Stage]!} bad={sel.stage === "cifail" || sel.stage === "changes"} />}
              {sel.progress ? <ProgressLines p={sel.progress} /> : sel.memory ? <p className="of-memo">{sel.memory}</p> : <p className="of-memo">{tr`아직 임무 보고가 없다. 답을 한 번 끝내면 생긴다`}</p>}
            </div>
          )
        ) : (
          <div className="mon-empty">
            <b>✦</b>
            <p>{tr`모든 함선 순항 중`}</p>
            <small>{tr`신호를 보내는 함선이 생기면 여기에 뜬다. 함선을 누르면 임무를 본다`}</small>
          </div>
        )}
        {log.length > 0 && <h3>{tr`항해 일지`}</h3>}
        {log.map((a, i) => (
          <div key={i} className={"mon-act" + (a.key ? " link" : "")} onClick={() => a.key && go({ kind: "show", key: a.key })}>
            <small>{hhmm(a.at)}</small>
            <em>{a.kind}</em>
            <span>{a.text}</span>
          </div>
        ))}
      </aside>
    </main>
  );
}

/** 별: 고정된 자리(그릴 때마다 바뀌지 않게). [x, y, 반지름, 반짝임 지연]. 함선이 돌 때마다 다시 그리지 않게 따로 둔다 */
const STARS: [number, number, number, number][] = Array.from({ length: 160 }, (_, i) => {
  const r = (n: number) => ((Math.sin(i * 12.9898 + n * 78.233) * 43758.5453) % 1 + 1) % 1;
  return [r(1) * W, r(2) * H, 0.4 + r(3) * 1.1, r(4) * 4];
});

/** 카드 머리: 이름(누르면 메인 창에서 연다), 레포·모델, 지금 상태로 얼마나 됐나 */
function Head({ c, now }: { c: MonitorCard; now: number }) {
  return (
    <div className="mon-head" onClick={() => go({ kind: "show", key: c.key })} title={tr`메인 창에서 이 세션을 연다`}>
      <i className={"dot " + c.state} />
      <b>{c.name}</b>
      <span>{[c.repo, c.model].filter(Boolean).join(" · ")}</span>
      <em>{c.since > 0 ? `${c.label} · ${took(now - c.since)}` : c.label}</em>
    </div>
  );
}

/** 나를 기다리는 세션: 물은 말과 그 자리에서 답하기 */
function Waiting({ c, now }: { c: MonitorCard; now: number }) {
  const [asked, setAsked] = useState<string | null>(null);
  const [reply, setReply] = useState("");
  const since = useRef(0);
  useEffect(() => {
    if (c.state === "ask" || since.current === c.since) return;
    since.current = c.since;
    void invoke<string | null>("last_reply", { sessionId: c.id }).then(
      (r) => setAsked(r ? question(r) || r.trim().split("\n").filter(Boolean).slice(-4).join("\n") : ""),
      () => setAsked(""),
    );
  }, [c.state, c.since, c.id]);
  const send = () => {
    const t = reply.trim();
    if (!t) return;
    go({ kind: "answer", key: c.key, text: t });
    setReply("");
  };
  return (
    <div className={"mon-wait-card st-" + c.state}>
      <Head c={c} now={now} />
      {c.why && <div className="mon-why">{c.why}</div>}
      {c.state === "ask" ? (
        c.choices.length ? (
          <div className="mon-choices">
            {c.choices.map((ch) => (
              <button key={ch.n} type="button" onClick={() => go({ kind: "press", key: c.key, text: String(ch.n) })}>
                <kbd>{ch.n}</kbd> {ch.label}
              </button>
            ))}
          </div>
        ) : (
          <button type="button" className="mon-open" onClick={() => go({ kind: "show", key: c.key })}>
            {tr`확인을 묻고 있다. 메인 창에서 열어 고른다`}
          </button>
        )
      ) : (
        <>
          {asked === null ? <small className="mon-dim">{tr`읽는 중`}</small> : asked && <pre className="mon-asked">{asked}</pre>}
          {c.progress?.blocked && !asked && <div className="mon-why">{c.progress.blocked}</div>}
          <div className="mon-reply">
            <textarea
              rows={2}
              value={reply}
              placeholder={tr`여기서 답하기 · Enter`}
              onChange={(e) => setReply(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) e.preventDefault(), send();
              }}
            />
            <div className="mon-reply-acts">
              <button type="button" className="primary" onClick={send}>
                {tr`보내기`}
              </button>
              {c.state === "wait" && (
                <button type="button" onClick={() => go({ kind: "read", key: c.key })}>
                  {tr`읽음`}
                </button>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
}

/** 세션마다 오늘의 흐름: 일함(파랑)·나를 기다림(주황)·쉼(회색)을 시간 축 위 띠로 */
function Timeline({ sessions, from, now }: { sessions: MonitorCard[]; from: number; now: number }) {
  const span = Math.max(1, now - from);
  const ticks = useMemo(() => {
    const list: number[] = [];
    const first = new Date(from);
    first.setMinutes(0, 0, 0);
    for (let t = first.getTime() + 3_600_000; t < now; t += 3_600_000) list.push(t);
    return list;
  }, [from, now]);
  const rows = sessions.filter((c) => c.log.length || c.state);
  if (!rows.length) return null;
  return (
    <div className="mon-tl">
      <div className="mon-tl-axis">
        {ticks.map((t) => (
          <span key={t} style={{ left: `${((t - from) / span) * 100}%` }}>
            {new Date(t).getHours()}
          </span>
        ))}
      </div>
      {rows.map((c) => {
        // 기록 전의 상태는 첫 기록의 상태로 본다
        const marks = c.log.length ? c.log : [{ s: c.state, at: from }];
        return (
          <div key={c.key} className="mon-tl-row" onClick={() => go({ kind: "show", key: c.key })} title={c.name}>
            <span className="mon-tl-name">{c.name}</span>
            <span className="mon-tl-bar">
              {marks.map((m, i) => {
                const a = Math.max(from, m.at);
                const b = Math.max(from, marks[i + 1]?.at ?? now);
                if (b <= a) return null;
                const kind = busy(m.s) ? "run" : m.s === "wait" || m.s === "ask" || m.s === "stuck" ? "wait" : "rest";
                return <i key={i} className={kind} style={{ left: `${((a - from) / span) * 100}%`, width: `${((b - a) / span) * 100}%` }} title={`${hhmm(a)}–${hhmm(b)}`} />;
              })}
            </span>
          </div>
        );
      })}
      <div className="mon-tl-key">
        <span>
          <i className="run" /> {tr`일함`}
        </span>
        <span>
          <i className="wait" /> {tr`나를 기다림`}
        </span>
        <span>
          <i className="rest" /> {tr`쉼`}
        </span>
        <small>{tr`${hhmm(from)}부터`}</small>
      </div>
    </div>
  );
}

const Stars = memo(function Stars() {
  return (
    <g>
      {STARS.map(([x, y, r, d], i) => (
        <circle key={i} className={"of-star" + (r > 1.3 ? " big" : "")} cx={x} cy={y} r={r} style={{ animationDelay: `${d}s` }} />
      ))}
    </g>
  );
});

/** 단계 아이콘(24칸 선 그림): 탐사 레이더, 건조 망치, 시운전 불꽃, 심사 눈, 발사 로켓, 귀환 행성 */
const ICONS = [
  "M12 12l5-5M12 5a7 7 0 1 0 7 7M12 9a3 3 0 1 0 3 3",
  "M5 19l8-8M10 6l3-2 6 6-2 3zM13 7l4 4",
  "M12 3c3 4 5 6.5 5 10a5 5 0 0 1-10 0c0-2 1-3.5 2.5-4.5 0 2 1 3 2 3 0-3-1-5.5.5-8.5z",
  "M2.5 12S6 6 12 6s9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6zM12 9.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5z",
  "M12 2.5c3.2 2.2 4.5 6 4.3 9.8L12 15.5l-4.3-3.2C7.5 8.5 8.8 4.7 12 2.5zM7.7 13 5.5 18l3.3-1.3M16.3 13l2.2 5-3.3-1.3M12 18v3",
  "M12 7a5 5 0 1 0 0 10 5 5 0 0 0 0-10zM3 15c2 1.8 16 -1.2 18-5.5",
];

/** 임무 항로: 여섯 정거장을 잇는 궤적. 지나온 길은 실선, 남은 길은 점선, 지금 정거장에 함선이 떠 있다 */
function Route({ step, bad }: { step: number; bad: boolean }) {
  const w = 380;
  const pts = STEPS.map((_, i) => ({ x: 26 + (i * (w - 52)) / 5, y: 46 - Math.sin((i / 5) * Math.PI) * 18 }));
  const line = (a: number, b: number) => pts.slice(a, b + 1).map((p, i) => `${i ? "L" : "M"}${p.x} ${p.y}`).join("");
  return (
    <svg className={"of-route" + (bad ? " bad" : "")} viewBox={`0 0 ${w} 92`} role="img" aria-label={STEPS[step][0]}>
      {step > 0 && <path className="done" d={line(0, step)} />}
      {step < 5 && <path className="left" d={line(step, 5)} />}
      {STEPS.map(([name, was], i) => {
        const p = pts[i];
        const cls = i < step ? "past" : i === step ? "now" : "next";
        return (
          <g key={name} className={"stop " + cls}>
            <title>{was}</title>
            {i === step && <circle className="halo" cx={p.x} cy={p.y} r="19" />}
            <circle className="node" cx={p.x} cy={p.y} r="14" />
            <path className="icon" d={ICONS[i]} transform={`translate(${p.x - 8.4} ${p.y - 8.4}) scale(.7)`} />
            <text x={p.x} y={p.y + 32} textAnchor="middle">
              {name}
            </text>
          </g>
        );
      })}
    </svg>
  );
}
