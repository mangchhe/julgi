import { useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { emitTo, listen } from "@tauri-apps/api/event";
import { ProgressLines } from "./Threads";
import { question } from "./Queue";
import { applyTheme } from "./themes";
import { Progress } from "./model";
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

      <main className="mon-grid">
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
      </main>
    </div>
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
