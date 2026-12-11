import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import Hint from "./Hint";
import { ProgressLines } from "./Threads";
import { question } from "./Queue";
import { Progress, ago } from "./model";
import { PrTarget } from "./pr";
import { tr } from "./i18n";

/** 단계: 모델 없이 이미 모은 신호(PR, CI, 리뷰, 배포, 고친 파일, 티켓)로 정한다 */
export type Stage = "ask" | "run" | "analyze" | "build" | "ci" | "cifail" | "review" | "changes" | "deploy" | "merged" | "done";
/** 정렬 묶음: 나를 기다림 → 작업 중 → 남 기다림(리뷰·CI·배포) → 쉼 → 끝남 */
export type Lane = 0 | 1 | 2 | 3 | 4;

export type BoardRow = {
  key: string;
  sessionId: string;
  title: string;
  repo: string;
  /** 세션 상태(run, wait, ask …) */
  state: string;
  stage: Stage;
  lane: Lane;
  /** 나한테 걸린 것: 허락 고르기, 묻는 답, 멈춤 */
  calls: boolean;
  choices: { n: number; label: string }[];
  pr?: PrTarget & { label: string; tone: "ok" | "bad" | "wait" | "" };
  deploy?: { label: string; tone: "ok" | "bad" | "wait" | "" };
  ticket?: { key: string; status: string; done: boolean };
  /** 마지막으로 무슨 일이 있었나(유닉스 ms) */
  at: number;
  progress?: Progress;
  memory?: string;
};

export const STAGE: Record<Stage, string> = {
  ask: tr("확인 필요"),
  run: tr("일하는 중"),
  analyze: tr("분석"),
  build: tr("구현"),
  ci: tr("CI 도는 중"),
  cifail: tr("CI 깨짐"),
  review: tr("리뷰 대기"),
  changes: tr("수정 요청"),
  deploy: tr("배포 대기"),
  merged: tr("머지됨"),
  done: tr("끝"),
};
const LANE = [tr("나를 기다림"), tr("작업 중"), tr("남 기다림"), tr("쉬는 중"), tr("끝남")];

type Props = {
  rows: BoardRow[];
  onOpen: (key: string) => void;
  onAnswer: (key: string, text: string) => void;
  onRead: (key: string) => void;
  onPress: (key: string, n: number) => void;
  onPr: (pr: PrTarget) => void;
  onTicket: (key: string) => void;
  /** 작업 페이지(⌘U) 안의 탭으로 그린다. 바깥 막과 테두리 없이 그 자리를 채운다 */
  embedded?: boolean;
  onClose: () => void;
};

/**
 * 작업 보드 (⌘R). 한 줄이 한 작업이다. 터미널 원문을 읽지 않고도 각 일이 어느 단계인지, 나한테 걸린 게 뭔지,
 * PR·CI·배포가 어떤지 본다. 줄을 고르면 오른쪽에 요약과 물은 말이 뜨고, 거기서 답하거나 고른다. Enter는 칸으로 연다
 */
export default function Board({ rows, onOpen, onAnswer, onRead, onPress, onPr, onTicket, embedded, onClose }: Props) {
  const list = [...rows].sort((a, b) => a.lane - b.lane || b.at - a.at);
  // 고른 줄은 키로 기억한다. 상태가 바뀌어 순서가 달라져도 같은 작업을 가리키게
  const [picked, setPicked] = useState("");
  const found = list.findIndex((r) => r.key === picked);
  const pos = found >= 0 ? found : 0;
  const row = list[pos];
  const setAt = (i: number) => setPicked(list[i]?.key ?? "");
  const box = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const [text, setText] = useState("");
  // 고른 줄의 마지막 답에서 묻는 말을 꺼낸다(나한테 걸린 줄만)
  const [asked, setAsked] = useState<Record<string, string>>({});
  useEffect(() => {
    if (!row?.calls || row.state === "ask" || asked[row.key] !== undefined) return;
    const key = row.key;
    void invoke<string | null>("last_reply", { sessionId: row.sessionId }).then(
      (r) => setAsked((old) => ({ ...old, [key]: r ? question(r) || r.trim().split("\n").filter(Boolean).slice(-4).join("\n") : "" })),
      () => setAsked((old) => ({ ...old, [key]: "" })),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [row?.key, row?.calls]);
  // 고를 때 답장 칸으로 포커스를 옮기지 않는다. 칸에 들어가 있으면 숫자(작업 페이지의 탭 키, 고르기 번호)가 글자로 들어간다.
  // 답은 r로 칸에 들어가서 쓰고, Esc로 목록에 나온다
  useEffect(() => void box.current?.focus(), [row?.key]);
  // 연결이 없는 칸은 숨긴다
  const show = { pr: list.some((r) => r.pr), deploy: list.some((r) => r.deploy), ticket: list.some((r) => r.ticket) };
  const q = row ? asked[row.key] : undefined;
  // 묻는 말이면 바로 답할 단추를 둔다
  const yesNo = !!q && /[?？]/.test(q);
  const send = (t: string) => {
    if (!row || !t.trim()) return;
    onAnswer(row.key, t.trim());
    setText("");
  };
  const onKey = (e: React.KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return;
    const inInput = e.target === input.current;
    if (e.key === "Escape") return inInput ? (e.preventDefault(), box.current?.focus()) : onClose();
    if (!inInput && e.key === "r" && !e.metaKey && !e.ctrlKey && !e.altKey && row?.calls) return e.preventDefault(), input.current?.focus();
    if (e.key === "ArrowDown" || e.key === "ArrowUp") return e.preventDefault(), setAt((pos + (e.key === "ArrowDown" ? 1 : list.length - 1)) % Math.max(1, list.length)), setText("");
    if (!row) return;
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      if (text.trim() && !e.metaKey) return send(text);
      return onOpen(row.key), onClose();
    }
    if (e.key === "Backspace" && e.metaKey && !text) return e.preventDefault(), onRead(row.key);
    if (row.state === "ask" && !text && /^[1-9]$/.test(e.key) && row.choices.some((c) => String(c.n) === e.key)) return e.preventDefault(), onPress(row.key, Number(e.key));
  };
  const board = (
      <div className={"wb" + (embedded ? " in" : "")} ref={box} tabIndex={-1} onMouseDown={(e) => e.stopPropagation()} onKeyDown={onKey}>
        <div className="wb-list">
          <div className={"wb-row wb-th" + (show.pr ? " pr" : "") + (show.deploy ? " dep" : "") + (show.ticket ? " tk" : "")}>
            <span>{tr`작업`}</span>
            <span>{tr`단계`}</span>
            {show.pr && <span>PR · CI</span>}
            {show.deploy && <span>{tr`배포`}</span>}
            {show.ticket && <span>{tr`티켓`}</span>}
            <span>{tr`마지막`}</span>
          </div>
          {list.length === 0 && <p className="wb-none">{tr`열린 작업이 없다. ⌘L로 일을 던지면 여기에 줄이 생긴다`}</p>}
          {list.map((r, i) => (
            <div key={r.key}>
              {(i === 0 || list[i - 1].lane !== r.lane) && (
                <div className={"wb-lane l" + r.lane}>
                  {LANE[r.lane]} <em>{list.filter((x) => x.lane === r.lane).length}</em>
                </div>
              )}
              <div
                className={"wb-row" + (show.pr ? " pr" : "") + (show.deploy ? " dep" : "") + (show.ticket ? " tk" : "") + (i === pos ? " on" : "") + (r.calls ? " calls" : "")}
                onClick={() => (setAt(i), setText(""))}
                onDoubleClick={() => (onOpen(r.key), onClose())}
              >
                <span className="wb-title">
                  <i className={"dot " + r.state} />
                  <b>{r.title}</b>
                  <small>{r.repo}</small>
                </span>
                <span>
                  <em className={"wb-stage s-" + r.stage}>{STAGE[r.stage]}</em>
                </span>
                {show.pr && <span className={"wb-cell t-" + (r.pr?.tone ?? "")}>{r.pr?.label ?? ""}</span>}
                {show.deploy && <span className={"wb-cell t-" + (r.deploy?.tone ?? "")}>{r.deploy?.label ?? ""}</span>}
                {show.ticket && <span className={"wb-cell" + (r.ticket?.done ? " t-ok" : "")}>{r.ticket ? `${r.ticket.key} · ${r.ticket.status}` : ""}</span>}
                <span className="wb-cell dim">{r.at ? ago(r.at / 1000) : ""}</span>
              </div>
            </div>
          ))}
        </div>
        <div className="wb-side">
          {row && (
            <>
              <div className="wb-head">
                <b>{row.title}</b>
                <small>
                  {row.repo} · {STAGE[row.stage]}
                </small>
              </div>
              {row.progress ? <ProgressLines p={row.progress} /> : row.memory ? <p className="wb-memo">{row.memory}</p> : <p className="wb-memo dim">{tr`아직 요약이 없다. 답을 한 번 끝내면 생긴다`}</p>}
              {row.calls && row.state === "ask" && (
                <div className="wb-choices">
                  {row.choices.length ? (
                    row.choices.map((c) => (
                      <button key={c.n} type="button" tabIndex={-1} onClick={() => onPress(row.key, c.n)}>
                        <kbd>{c.n}</kbd> {c.label}
                      </button>
                    ))
                  ) : (
                    <button type="button" tabIndex={-1} onClick={() => (onOpen(row.key), onClose())}>
                      {tr`확인을 묻고 있다. Enter로 열어 고른다`}
                    </button>
                  )}
                </div>
              )}
              {row.calls && row.state !== "ask" && (
                <>
                  {q === undefined ? <small className="dim">{tr`읽는 중`}</small> : q && <pre className="wb-asked">{q}</pre>}
                  {yesNo && (
                    <div className="wb-quick">
                      <button type="button" tabIndex={-1} onClick={() => send(tr("응, 그렇게 해"))}>
                        {tr`응, 그렇게 해`}
                      </button>
                      <button type="button" tabIndex={-1} onClick={() => send(tr("아니, 하지 마"))}>
                        {tr`아니, 하지 마`}
                      </button>
                    </div>
                  )}
                  <textarea ref={input} rows={3} value={text} placeholder={tr`여기서 답하고 Enter · 빈 채로 Enter면 칸으로 연다 · ⌘⌫ 읽음`} onChange={(e) => setText(e.target.value)} />
                </>
              )}
              <div className="wb-acts">
                <button type="button" tabIndex={-1} className="primary" onClick={() => (onOpen(row.key), onClose())}>
                  {tr`칸으로 열기`}
                </button>
                {row.pr && (
                  <button type="button" tabIndex={-1} onClick={() => (onPr(row.pr!), onClose())}>
                    {tr`PR 보기`}
                  </button>
                )}
                {row.ticket && (
                  <button type="button" tabIndex={-1} onClick={() => (onTicket(row.ticket!.key), onClose())}>
                    {tr`티켓 보기`}
                  </button>
                )}
                {row.calls && row.state === "wait" && (
                  <button type="button" tabIndex={-1} onClick={() => onRead(row.key)}>
                    {tr`읽음`}
                  </button>
                )}
              </div>
            </>
          )}
          <Hint text={embedded ? tr`↑↓ 고르기 · r 답장 칸으로 (Esc로 나옴) · Enter 칸으로 (글이 있으면 답 보내기) · 1–9 고르기 · ⌘⌫ 읽음 · ⌥1–5 탭 · Esc 닫기` : tr`↑↓ 고르기 · Enter 칸으로 (글이 있으면 답 보내기) · 1–9 고르기 · ⌘⌫ 읽음 · ⌘R 또는 Esc 닫기`} />
        </div>
      </div>
  );
  if (embedded) return board;
  return (
    <div className="pal-back wide" onMouseDown={onClose}>
      {board}
    </div>
  );
}
