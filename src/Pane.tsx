import { useEffect, useRef, useState } from "react";
import helloArt from "./assets/art/hello.png";
import Info, { Member, ThreadOps } from "./Info";
import Review from "./CodeReview";
import { openFile } from "./FileView";
import { tr } from "./i18n";
import { Change, hot, kilo, modelName, repoOf, Session, STATE_LABEL, Thread } from "./model";
import * as terms from "./terms";

type Props = {
  /** 열린 세션이 가장 많이 쓰는 모델. 이 칸만 다르면 모델을 눈에 띄게 한다 */
  common?: string;
  /** 이 세션의 티켓이 끝났으면 그 사실("티켓 끝남 · 거부"). 누르면 세션을 끝낸다 */
  ticketEnded?: string;
  termKey: string | null;
  focused: boolean;
  /** 찾기 상자가 떠 있는 동안은 터미널이 포커스를 가져가지 않는다 */
  active: boolean;
  label: string;
  /** 왼쪽 목록·⌃1–9와 같은 번호(묶음 안에서 셈)(0이면 없음) */
  num?: number;
  cwd: string;
  session?: Session;
  thread?: Thread;
  memory: string;
  state: string;
  /** 지금 상태가 된 때(ms). 칸 머리에 얼마나 됐는지 적는다 */
  since?: number;
  /** 왜 내 차례로 올렸는지(작은 모델이 답을 읽고 적은 한 줄). 상태 표시에 올리면 보인다 */
  why?: string;
  members: Member[];
  thread_ops: ThreadOps;
  info: boolean;
  /** 정보 패널을 닫는다(× 버튼, 패널 안에서 누른 Esc) */
  onInfoClose?: () => void;
  /** 화면 글자 찾기 줄이 열려 있는가 */
  finding: boolean;
  /** 갈아타는 중인가 */
  handing: boolean;
  /** 이 세션에 이어진 티켓에 새 소식이 있다. 누르면 티켓 화면을 연다 */
  ticketNote?: { text: string; mention: boolean; open: () => void };
  /** 이 레포에 이어진 Argo CD 앱들의 한 줄 ("staging ✓ Healthy · prod … Progressing"). 누르면 배포 화면을 연다 */
  deployLine?: { text: string; bad: boolean; open: () => void };
  /** 끝낸 줄기의 세션을 일부러 열었다. 살리거나 닫는다 */
  stemDone?: { revive: () => void; close: () => void };
  /** 방금 갈아타서 이어받은 세션이다 */
  handed?: boolean;
  /** 고정한 세션은 Julgi가 다른 세션으로 바꿔 끼우지 않는다 */
  pinned: boolean;
  /** 지금 도는 서브 에이전트의 설명 */
  agents?: string[];
  /** 칸에 떠 있지만 재울 시간만큼 손대지 않은 세션. 알아서 재우지 않고 표시만 한다 */
  rested?: { hours: number; sleep: () => void };
  /** 갈아타기가 Julgi를 다시 켜는 바람에 끊긴 채 남아 있다. 아래 알림에서 다시 하거나 버린다 */
  stalled?: boolean;
  /** 빈 칸에 띄울 안내: 지금 레포, 다른 레포에서 내 차례인 세션 수, 칸이 여럿인가 */
  empty?: { repo: string; others: number; many: boolean };
  /** 이 세션의 폴더에서 바뀐 것 */
  change?: Change;
  /** 있으면 터미널 자리에 코드 검토를 편다 */
  review?: React.ComponentProps<typeof Review>;
  onPin: () => void;
  onFindClose: () => void;
  onFocus: () => void;
};

export default function Pane({ common, termKey, num, focused, active, label, cwd, session, thread, memory, state, since, why, members, thread_ops, info, onInfoClose, finding, handing, handed, stemDone, rested, stalled, empty, ticketNote, deployLine, pinned, agents, change, review, ticketEnded, onPin, onFindClose, onFocus }: Props) {
  const body = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (termKey) terms.attach(termKey, body.current!);
    else terms.park(body.current!);
  }, [termKey]);

  useEffect(() => {
    // 코드 검토를 펴 둔 동안에는 터미널이 포커스를 가져가지 않는다
    if (focused && active && termKey && !review) terms.focus(termKey);
  }, [focused, active, termKey, !!review]);

  const [query, setQuery] = useState("");
  // 찾은 개수와 지금 몇 번째인지. at이 -1이면 아직 어느 것도 고르지 않았다
  const [found, setFound] = useState<{ at: number; count: number } | null>(null);
  useEffect(() => {
    if (!finding || !termKey) return;
    const off = terms.onFound(termKey, (at, count) => setFound({ at, count }));
    return () => {
      off();
      terms.findEnd(termKey);
      setFound(null);
    };
  }, [finding, termKey]);
  // 일하는 중이거나 나를 기다리는 칸은 얼마나 됐는지 분 단위로 적는다. 30초마다 다시 그린다
  const timed = !!since && ["run", "wait", "ask", "stuck"].includes(state);
  const [, tick] = useState(0);
  useEffect(() => {
    if (!timed) return;
    const timer = setInterval(() => tick((n) => n + 1), 30_000);
    return () => clearInterval(timer);
  }, [timed]);
  const mins = timed ? Math.floor((Date.now() - since!) / 60_000) : 0;
  const took = mins < 1 ? "" : mins < 60 ? tr`${mins}분` : tr`${Math.floor(mins / 60)}시간 ${mins % 60}분`;
  const tokens = session?.tokens ?? 0;
  return (
    <div className={"pane" + (focused ? " focused" : state === "wait" || state === "ask" || state === "stuck" ? " need" : "")} onMouseDown={onFocus}>
      <div className="pane-head">
        {termKey ? (
          <>
            {!!num && <span className="slot">{num}</span>}
            <span className={"dot " + state} />
            {/* 칸 머리는 좁아서 지금 하는 일은 마우스를 올렸을 때만 보인다. 왼쪽 목록에는 한 줄로 늘 나온다 */}
            <b title={session?.topic && session.topic !== (thread?.name ?? session.title) ? tr`지금: ${session.topic}` : undefined}>{thread?.name ?? session?.title ?? label}</b>
            {thread && <span>{tr`줄기`} {thread.sessions.length}</span>}
            {session?.work?.key && <span>{session.work.key}</span>}
            {/* 레포 이름을 누르면 그 폴더의 파일을 본다 */}
            <span className="pane-repo" title={tr`이 폴더의 파일을 보고 고친다`} onClick={() => cwd && openFile({ path: cwd, dir: true })}>
              {session?.repo ?? repoOf(cwd)}
            </span>
            {session?.branch && <span>{session.branch}</span>}
            <span className="pane-right">
              <button type="button" className={"pin" + (pinned ? " on" : "")} title={tr`고정하면 이 세션을 재우지 않고, 이 칸을 다른 세션으로 바꾸지도 않는다 (⌘⇧P)`} onClick={onPin}>
                {pinned ? tr`고정됨` : tr`고정`}
              </button>
              {stalled && <span className="stem-done" title={tr`인계 글을 부탁한 사이 Julgi가 다시 켜져서 갈아타기가 끊겼다. 아래 알림에서 다시 하거나 원래 세션에 그대로 보내거나 버린다`}>{tr`갈아타기 끊김`}</span>}
              {rested && !pinned && (
                <span className="stem-done" title={tr`Julgi 앞에 있던 시간으로 ${rested.hours}시간 넘게 손대지 않았다. 다 끝난 일이면 재워서 칸을 비운다 (⌘K로 다시 연다)`}>
                  {tr`${rested.hours}시간 쉼`}
                  <button type="button" tabIndex={-1} onClick={(e) => (e.stopPropagation(), rested.sleep())}>
                    {tr`재우기`}
                  </button>
                </span>
              )}
              {stemDone && (
                <span className="stem-done">
                  {tr`끝낸 줄기`}
                  <button type="button" tabIndex={-1} onClick={(e) => (e.stopPropagation(), stemDone.revive())} title={tr`목록으로 다시 올린다`}>
                    {tr`다시 살리기`}
                  </button>
                  <button type="button" tabIndex={-1} onClick={(e) => (e.stopPropagation(), stemDone.close())} title={tr`칸을 닫는다. ⌘K로는 계속 찾는다`}>
                    {tr`닫기`}
                  </button>
                </span>
              )}
              {deployLine && (
                <span className={"dp-line" + (deployLine.bad ? " bad" : "")} title={tr`배포 상태 보기`} onClick={(e) => (e.stopPropagation(), deployLine.open())}>
                  {deployLine.text}
                </span>
              )}
              {ticketNote && (
                <span className={"tk-note" + (ticketNote.mention ? " mention" : "")} title={tr`티켓 화면 열기`} onClick={(e) => (e.stopPropagation(), ticketNote.open())}>
                  {ticketNote.text}
                </span>
              )}
              {handing && <span className="wait">{tr`갈아타는 중`}</span>}
              {handed && !handing && <span className="ok" title={tr`세션이 커져서 인계 글만 들고 새 세션으로 옮겼다. 일은 그대로 이어진다`}>{tr`이어받음`}</span>}
              {ticketEnded && (
                <span className="wait ended" title={tr`세션 끝내기`} onClick={(e) => (e.stopPropagation(), thread_ops.finish())}>
                  {ticketEnded} ✕
                </span>
              )}
              {!!agents?.length && <span className="run" title={agents.join("\n")}>{tr`에이전트 ${agents.length}개`}</span>}
              {!handing && STATE_LABEL[state] && !(state === "hold" && agents?.length) && <span className={state} title={why || undefined}>{STATE_LABEL[state]}{took && <i className="took"> · {took}</i>}</span>}
              {session?.model && (
                <span className={"tok model" + (common && session.model !== common ? " odd" : "")} title={session.model}>
                  {modelName(session.model)}
                </span>
              )}
              {tokens > 0 && <span className={"tok" + (hot(tokens) ? " hot" : "")}>{kilo(tokens)}</span>}
            </span>
          </>
        ) : (
          <span>{tr`빈 칸`}</span>
        )}
      </div>
      <div className="pane-body" ref={body} />
      {review && termKey && <Review {...review} />}
      {!termKey && (
        <div className="pane-empty">
          <img src={helloArt} width={128} height={128} alt="" />
          <p className="pane-empty-main">
            <kbd>⌘L</kbd> {tr`할 말을 치면 Julgi가 맞는 세션을 찾아 보낸다`}
          </p>
          {empty?.repo && (
            <p className="pane-empty-repo">
              {tr`${empty.repo}에 열린 세션 없음`} · <kbd>⌘1–9</kbd> {tr`다른 레포`} · <kbd>⌘J</kbd> {tr`내 차례`}
              {empty.others > 0 && tr`(다른 레포 ${empty.others})`}
            </p>
          )}
          <p>{empty?.many ? tr`이 레포에 내 차례인 세션이 생기면 이 칸에 알아서 올라온다. 비어 있으면 잠시 뒤 칸이 없어진다.` : tr`이 레포에 내 차례인 세션이 생기면 이 칸에 알아서 올라온다.`}</p>
        </div>
      )}
      {info && termKey && !finding && <Info onClose={onInfoClose} session={session} cwd={cwd} thread={thread} memory={memory} members={members} ops={thread_ops} change={change} />}
      {finding && termKey && (
        <div className="find">
          <input
            autoFocus
            value={query}
            placeholder={tr`화면에서 찾기`}
            // 입력기에 따라 조합 중의 Esc는 누를 때 다른 키로 보이기도 한다. 뗄 때는 제대로 보인다
            onKeyUp={(e) => e.key === "Escape" && onFindClose()}
            onChange={(e) => {
              setQuery(e.target.value);
              // 치는 대로 찾는다. 다 치고 Enter를 누를 때까지 기다리지 않는다
              terms.find(termKey, e.target.value, true, true);
              if (!e.target.value) setFound(null);
            }}
            onKeyDown={(e) => {
              // Esc는 한글을 조합하는 중이어도 바로 닫는다. 조합 중인 키라고 넘겨 버리면 한 번 더 눌러야 닫힌다
              if (e.key === "Escape") {
                e.preventDefault();
                return onFindClose();
              }
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              if (e.key === "Enter") terms.find(termKey, query, !e.shiftKey);
              else return;
              e.preventDefault();
            }}
          />
          <b className={"find-count" + (query && found?.count === 0 ? " none" : "")}>{!query ? "" : !found ? "…" : found.count === 0 ? tr`없음` : `${found.at + 1} / ${found.count}`}</b>
          <button type="button" tabIndex={-1} title={tr`위쪽(이전) 것 · Enter`} onClick={() => terms.find(termKey, query, true)}>
            ↑
          </button>
          <button type="button" tabIndex={-1} title={tr`아래쪽(다음) 것 · Shift+Enter`} onClick={() => terms.find(termKey, query, false)}>
            ↓
          </button>
          <span>{tr`⏎ 위로 · ⇧⏎ 아래로 · Esc`}</span>
        </div>
      )}
    </div>
  );
}
