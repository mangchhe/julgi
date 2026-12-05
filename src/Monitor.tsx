import { useEffect, useMemo, useRef, useState } from "react";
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
              {tr`사무실`}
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

      {view === "office" ? <Office st={st} now={now} /> : <main className="mon-grid">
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

/** 사무실의 진행 칸: 분석 → 구현 → CI → 리뷰 → 배포 → 끝 */
const STEPS = [tr("분석"), tr("구현"), "CI", tr("리뷰"), tr("배포"), tr("끝")];
const STEP_AT: Partial<Record<Stage, number>> = { analyze: 0, build: 1, ci: 2, cifail: 2, review: 3, changes: 3, merged: 4, deploy: 4, done: 5 };

/**
 * 사무실: 세션 하나가 직원 하나다. 손 든 직원(나를 기다림), 일하는 직원, 쉬는 직원으로 자리가 나뉜다.
 * 조율 세션은 팀장이라 맡긴 일감 세션이 그 책상 아래에 붙는다. 책상을 고르면 오른쪽에서 답하거나 지금 화면을 본다
 */
function Office({ st, now }: { st: MonitorState; now: number }) {
  const [picked, setPicked] = useState("");
  const team = (c: MonitorCard) => st.sessions.filter((x) => x.lead === c.id);
  const tops = st.sessions.filter((c) => !c.lead || !st.sessions.some((x) => x.id === c.lead));
  const zones: { name: string; cls: string; list: MonitorCard[] }[] = [
    { name: tr("손 든 직원"), cls: "calls", list: tops.filter((c) => c.calls).sort((a, b) => a.since - b.since) },
    { name: tr("일하는 직원"), cls: "run", list: tops.filter((c) => !c.calls && busy(c.state)).sort((a, b) => a.since - b.since) },
    { name: tr("쉬는 직원"), cls: "rest", list: tops.filter((c) => !c.calls && !busy(c.state)) },
  ];
  // 고른 직원이 없으면 가장 오래 손 든 직원을 오른쪽에 둔다
  const sel = st.sessions.find((c) => c.key === picked) ?? zones[0].list[0];
  return (
    <main className="of">
      <div className="of-floor">
        {st.sessions.length === 0 && (
          <div className="mon-empty">
            <b>◌</b>
            <p>{tr`출근한 직원이 없다`}</p>
            <small>{tr`위에 일을 던지면 Julgi가 맞는 직원을 골라 맡긴다`}</small>
          </div>
        )}
        {zones.map(
          (z) =>
            z.list.length > 0 && (
              <section key={z.cls} className={"of-zone " + z.cls}>
                <h2>
                  {z.name} <em>{z.list.length}</em>
                </h2>
                <div className="of-desks">
                  {z.list.map((c) => (
                    <div key={c.key} className="of-team">
                      <Desk c={c} now={now} on={sel?.key === c.key} onPick={() => setPicked(c.key)} />
                      {team(c).map((m) => (
                        <Desk key={m.key} c={m} now={now} small on={sel?.key === m.key} onPick={() => setPicked(m.key)} />
                      ))}
                    </div>
                  ))}
                </div>
              </section>
            ),
        )}
      </div>
      <aside className="of-side">
        {sel ? (
          sel.calls ? (
            <Waiting key={sel.key} c={sel} now={now} />
          ) : (
            <div className="mon-work">
              <Head c={sel} now={now} />
              {busy(sel.state) && <pre className="mon-term">{sel.now || tr`화면을 기다리는 중`}</pre>}
              {sel.progress ? <ProgressLines p={sel.progress} /> : sel.memory ? <p className="of-memo">{sel.memory}</p> : null}
              {sel.changed && <small className="mon-changed">{sel.changed}</small>}
            </div>
          )
        ) : (
          <div className="mon-empty">
            <b>✓</b>
            <p>{tr`결재할 것이 없다`}</p>
            <small>{tr`직원을 누르면 여기서 자세히 본다`}</small>
          </div>
        )}
        <h3>{tr`Julgi가 한 일`}</h3>
        {st.acts.slice(0, 12).map((a, i) => (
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

/** 직원 책상: 얼굴(프로젝트 색), 맡은 일, 지금 하는 것 한 줄, 진행 칸 */
function Desk({ c, now, on, small, onPick }: { c: MonitorCard; now: number; on: boolean; small?: boolean; onPick: () => void }) {
  const mood = c.calls ? "calls" : busy(c.state) ? "run" : "rest";
  // 일하는 중이면 화면의 마지막 줄을 말풍선처럼, 아니면 묻는 까닭이나 남은 일
  const line = mood === "run" ? c.now.trim().split("\n").filter(Boolean).pop() ?? "" : c.why || c.progress?.blocked || c.progress?.left || c.memory || "";
  const step = c.stage ? STEP_AT[c.stage] : undefined;
  return (
    <div className={"of-desk " + mood + (on ? " on" : "") + (small ? " small" : "")} style={{ "--h": hueOf(c.repo) } as React.CSSProperties} onClick={onPick} onDoubleClick={() => go({ kind: "show", key: c.key })} title={tr`두 번 누르면 메인 창에서 연다`}>
      <Face mood={mood} />
      <div className="of-body">
        <div className="of-name">
          <b>{c.name}</b>
          <em>{c.since > 0 ? `${c.label} · ${took(now - c.since)}` : c.label}</em>
        </div>
        <small className="of-dept">{[c.repo, c.model].filter(Boolean).join(" · ")}</small>
        {line && <p className={"of-line" + (mood === "run" ? " mono" : "")}>{line}</p>}
        {step !== undefined && !small && (
          <div className="of-steps">
            {STEPS.map((s, i) => (
              <span key={s} className={(i < step ? "past" : i === step ? "now" : "") + (i === step && (c.stage === "cifail" || c.stage === "changes") ? " bad" : "")}>{s}</span>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

/** 얼굴: 일하면 노트북 앞에서 눈을 뜨고, 쉬면 눈을 감고, 나를 기다리면 손을 든다 */
function Face({ mood }: { mood: "calls" | "run" | "rest" }) {
  return (
    <svg className={"of-face " + mood} viewBox="0 0 44 44" aria-hidden="true">
      <circle className="head" cx="22" cy="17" r="10" />
      <path className="body" d="M7 43c1-9 7-13 15-13s14 4 15 13z" />
      {mood === "rest" ? (
        <>
          <path className="eye-line" d="M17 18h3M24 18h3" />
          <text className="zz" x="33" y="9">z</text>
        </>
      ) : (
        <>
          <circle className="eye" cx="18.5" cy={mood === "run" ? 19 : 17} r="1.4" />
          <circle className="eye" cx="25.5" cy={mood === "run" ? 19 : 17} r="1.4" />
        </>
      )}
      {mood === "run" && <rect className="laptop" x="12" y="33" width="20" height="9" rx="1.5" />}
      {mood === "calls" && (
        <g className="hand">
          <path d="M33 33 38 15" />
          <circle cx="38.5" cy="12" r="3" />
        </g>
      )}
    </svg>
  );
}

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
