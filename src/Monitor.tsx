import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { emitTo, listen } from "@tauri-apps/api/event";
import { ProgressLines } from "./Threads";
import { question } from "./Queue";
import { applyTheme } from "./themes";
import { Progress, ago } from "./model";
import { tr } from "./i18n";
import "./App.css";

/** 메인 창이 2초마다 보내 주는 지금 상태 */
export type MonitorCard = { key: string; id: string; name: string; repo: string; state: string; label: string; since: number; now: string; why: string; changed: string; model: string; choices: { n: number; label: string }[]; calls: boolean; progress?: Progress; memory?: string };
export type MonitorState = {
  at: number;
  theme: string;
  sessions: MonitorCard[];
  usage: { name: string; used: number }[];
  news: { key?: string; kind: string; title: string; text: string }[];
  acts: { at: number; kind: string; text: string; key?: string }[];
  ruleRuns: number;
};
/** 관제 창이 메인 창에 시키는 것. 답하기·읽음·던지기는 메인 창이 늘 하던 길로 한다 */
export type MonitorDo = { kind: "show" | "answer" | "read" | "throw" | "press"; key?: string; text?: string };

const go = (d: MonitorDo) => void emitTo("main", "monitor-do", d);
const ORDER: Record<string, number> = { ask: 0, stuck: 0, wait: 1, run: 2, hold: 2, told: 3 };

/**
 * 관제 창. 다른 모니터에 띄워 두고, 메인 창으로 가지 않고도 일을 던지고, 묻는 말에 답하고, 무엇이 돌아가는지 본다.
 * 데이터는 메인 창이 보내 준 것만 쓴다. 직접 모델을 부르거나 대화 파일을 훑지 않는다(마지막 답 하나만 읽는다)
 */
export default function Monitor() {
  const [st, setSt] = useState<MonitorState | null>(null);
  const [text, setText] = useState("");
  const [sent, setSent] = useState("");
  useEffect(() => {
    const off = listen<MonitorState>("monitor-state", (e) => setSt(e.payload));
    void emitTo("main", "monitor-hello", null);
    const bye = () => void emitTo("main", "monitor-bye", null);
    window.addEventListener("beforeunload", bye);
    return () => (void off.then((f) => f()), window.removeEventListener("beforeunload", bye));
  }, []);
  useEffect(() => void (st?.theme && applyTheme(st.theme)), [st?.theme]);
  // 경과 시간이 흐르게 화면을 다시 그린다
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 15_000);
    return () => clearInterval(t);
  }, []);

  if (!st) return <div className="mo-wait">{tr`Julgi 메인 창을 기다리는 중`}</div>;
  const cards = [...st.sessions].sort((a, b) => Number(!a.calls) - Number(!b.calls) || (ORDER[a.state] ?? 4) - (ORDER[b.state] ?? 4) || a.since - b.since);
  const count = (f: (c: MonitorCard) => boolean) => st.sessions.filter(f).length;
  const throwIt = () => {
    const t = text.trim();
    if (!t) return;
    go({ kind: "throw", text: t });
    setSent(t.split("\n")[0].slice(0, 60));
    setText("");
  };
  return (
    <div className="mon">
      <header className="mon-top">
        <b>Julgi</b>
        <span className="mon-chip run">{tr`일하는 중`} {count((c) => c.state === "run" || c.state === "hold")}</span>
        <span className="mon-chip wait">{tr`내 차례`} {count((c) => c.calls)}</span>
        <span className="mon-chip">{tr`열린 세션`} {st.sessions.length}</span>
        {st.ruleRuns > 0 && <span className="mon-chip">{tr`오늘 대신 답함`} {st.ruleRuns}</span>}
        <span className="mon-fill" />
        {st.usage.map((u) => (
          <span key={u.name} className={"mon-use" + (u.used >= 90 ? " high" : u.used >= 70 ? " mid" : "")}>
            {u.name} <i><u style={{ width: `${Math.min(100, u.used)}%` }} /></i> {u.used.toFixed(0)}%
          </span>
        ))}
      </header>
      <div className="mon-throw">
        <textarea
          rows={1}
          value={text}
          placeholder={tr`일 던지기 · Enter면 Julgi가 보낼 곳을 정해서 보낸다 · ⇧Enter 줄바꿈`}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) e.preventDefault(), throwIt();
          }}
        />
        {sent && <small>{tr`보냄: ${sent}`}</small>}
      </div>
      <div className="mon-body">
        <section className="mon-cards">
          {cards.length === 0 && <p className="mon-none">{tr`열린 세션이 없다. 위에 일을 던지면 Julgi가 연다`}</p>}
          {cards.map((c) => (
            <Card key={c.key} c={c} />
          ))}
        </section>
        <aside className="mon-side">
          {st.news.length > 0 && (
            <>
              <h3>{tr`소식`}</h3>
              {st.news.map((n, i) => (
                <button key={i} type="button" className="mon-news" onClick={() => n.key && go({ kind: "show", key: n.key })}>
                  <em>{n.kind}</em> <b>{n.title}</b>
                  <small>{n.text}</small>
                </button>
              ))}
            </>
          )}
          <h3>{tr`Julgi가 한 일`}</h3>
          {st.acts.map((a, i) => (
            <div key={i} className="mon-act" onClick={() => a.key && go({ kind: "show", key: a.key })}>
              <small>{new Date(a.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</small> <em>{a.kind}</em> {a.text}
            </div>
          ))}
        </aside>
      </div>
    </div>
  );
}

/** 세션 하나. 내 차례면 마지막에 물은 말과 답 칸을 편다 */
function Card({ c }: { c: MonitorCard }) {
  const [asked, setAsked] = useState<string | null>(null);
  const [reply, setReply] = useState("");
  const since = useRef(0);
  useEffect(() => {
    if (!c.calls || c.state === "ask" || since.current === c.since) return;
    since.current = c.since;
    void invoke<string | null>("last_reply", { sessionId: c.id }).then(
      (r) => setAsked(r ? question(r) || r.trim().split("\n").slice(-3).join("\n") : ""),
      () => setAsked(""),
    );
  }, [c.calls, c.state, c.since, c.id]);
  const send = () => {
    const t = reply.trim();
    if (!t) return;
    go({ kind: "answer", key: c.key, text: t });
    setReply("");
  };
  return (
    <div className={"mon-card st-" + (c.state || "none") + (c.calls ? " calls" : "")}>
      <div className="mon-card-head" onClick={() => go({ kind: "show", key: c.key })} title={tr`메인 창에서 이 세션을 연다`}>
        <b>{c.name}</b>
        <small>
          {c.repo} · {c.label}
          {c.since > 0 && ` · ${ago(c.since / 1000)}`}
          {c.model && ` · ${c.model}`}
        </small>
      </div>
      {c.now && <div className="mon-now">▸ {c.now.split("\n").filter(Boolean).slice(-1)[0]}</div>}
      {c.why && <div className="mon-why">{c.why}</div>}
      {c.progress ? <ProgressLines p={c.progress} /> : c.memory ? <p className="mon-memo">{c.memory}</p> : null}
      {c.changed && <small className="mon-changed">{c.changed}</small>}
      {c.calls && c.state === "ask" && c.choices.length > 0 && (
        <div className="mon-choices">
          {c.choices.map((ch) => (
            <button key={ch.n} type="button" onClick={() => go({ kind: "press", key: c.key, text: String(ch.n) })}>
              {ch.n}. {ch.label}
            </button>
          ))}
        </div>
      )}
      {c.calls && c.state === "ask" && !c.choices.length && (
        <button type="button" className="mon-open" onClick={() => go({ kind: "show", key: c.key })}>
          {tr`확인을 묻고 있다. 메인 창에서 열어 고른다`}
        </button>
      )}
      {c.calls && c.state !== "ask" && (
        <>
          {asked && <pre className="mon-asked">{asked}</pre>}
          <div className="mon-reply">
            <textarea
              rows={1}
              value={reply}
              placeholder={tr`여기서 답하기 · Enter`}
              onChange={(e) => setReply(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) e.preventDefault(), send();
              }}
            />
            {c.state === "wait" && (
              <button type="button" onClick={() => go({ kind: "read", key: c.key })}>
                {tr`읽음`}
              </button>
            )}
          </div>
        </>
      )}
    </div>
  );
}
