import { openPr, prParts, PrStatus, PrTarget } from "./pr";
import { openTicket } from "./jira";
import { useLayoutEffect, useRef, useState } from "react";
import BotFace, { faceOf, tintOf } from "./BotFace";
import { hue, initial } from "./Village";
import type { Bot } from "./bots.ts";
import { Rule } from "./triageAsk.ts";
import { tr } from "./i18n";
import { hueOf, commonModel, foldedRepos, toggleFold, openGroups, rankBy, numIn, modelName, Change, Job, ago, config, elsewhere, hot, isAuto, Item, kilo, Open, Sent, sentDone, Session, STATE_LABEL, TermState, Thread } from "./model";

/** 이름을 붙였거나 세션이 이어진 줄기는 폴더와 상관없이 이 묶음으로 맨 위에 모은다 */
const THREADS = "줄기"; // 묶음의 열쇠다. 보여 줄 때만 옮긴다 i18n-ok

const PER_GROUP = 6;

type Props = {
  open: Open[];
  items: Item[];
  threads: Thread[];
  byId: Map<string, Session>;
  states: Record<string, TermState>;
  /** 조율 세션이 맡긴 일감. 맡은 세션을 조율 세션 아래에 들여서 보여 준다 */
  tasks: Job[];
  /** 작업 폴더마다 바뀐 양. 코드를 고친 세션에 표시한다 */
  changes: Record<string, Change>;
  /** 고정한 세션. 알아서 재우지 않는다 */
  pinned: string[];
  dead: string[];
  loading: boolean;
  current: string | null;
  shown: (string | null)[];
  /** 화면에 행으로 떠 있는 프로젝트. 위에서부터 */
  rows: string[];
  onRow: (repo: string) => void;
  /** 요리대에 오른 세션: 지금 칸과 덮어 둔 다른 레포의 칸. 여기 없는 열린 세션은 흐리게 묶음 맨 아래에 둔다 */
  board: string[];
  /** 내가 ⌘L로 보내고 아직 결과를 안 본 일. 세션 ID → 보낸 때와 글 */
  sent: Record<string, Sent>;
  /** 목록을 접는다 (⌘B) */
  onShow: (key: string) => void;
  /** 세션의 레포 이름. 열린 목록을 이것으로 묶는다 */
  repoOf: (o: Open) => string;
  /** 레포 머리줄을 눌렀다: 칸에 그 레포의 세션만 띄운다 */
  onRepo: (repo: string) => void;
  onClose: (key: string) => void;
  onOpenSession: (s: Session) => void;
  /** 찾기 상자를 연다 (⌘K) */
  onSearch: () => void;
  /** 이 세션이 올린 PR과 그 형편. news는 새로 생긴 일(CI 실패, 새 코멘트 등) */
  prOf: (key: string) => { target: PrTarget; status: PrStatus; news?: string } | undefined;
  /** PR에 일이 생긴 세션. 내 차례로 올린다 */
  prNews: Record<string, string>;
  /** 세션 id → 지금 도는 서브 에이전트의 설명 */
  agents: Record<string, string[]>;
  /** 잠든 세션 가운데 PR에 일이 생긴 것: 세션 ID → 까닭과 PR */
  sleepNews: Record<string, { news: string; pr: PrTarget }>;
  /** 이 세션의 티켓과 그 상태 (Jira가 연결돼 있을 때) */
  ticketOf: (key: string) => { key: string; status: string; news?: string; quiet?: boolean; who?: string; mention?: boolean } | undefined;
  /** 작업 페이지 줄에 보일 숫자: 내 PR, 리뷰 요청, 새 소식 */
  work: { prs: number; asks: number; news: number };
  onWork: () => void;
  /** 스크립트가 돌린 세션. 맨 아래 한 묶음으로 접어 둔다 */
  scripts: Session[];
  /** 하루 넘게 안 쓴 세션인가. 레포마다 한 줄로 접는다 */
  dormant: (key: string) => boolean;
  /** 나를 기다리는 것의 수 (세션, PR, 티켓) */
  turn: number;
  /** 등록된 봇과 오늘 대신 답한 횟수 */
  rules: Rule[];
  ruleRuns: number;
  /** 봇(역할과 기억을 가진 일꾼)과 그 설정을 여는 길 */
  /** 봇마다 지금 상태: need 내가 필요함, run 일하는 중, idle 깨기를 기다림, off 꺼짐. key는 눌렀을 때 갈 세션 */
  crewRows: { bot: Bot; state: "need" | "run" | "idle" | "off"; line: string; key?: string; count: number }[];
  onCrew: () => void;
  /** 이 세션을 연 봇의 얼굴. 봇이 연 세션이 아니면 없다 */
  faceBy: (sessionId?: string) => string | undefined;
  onQueue: () => void;
  onRules: () => void;
  onSettings: () => void;
  onHistory: () => void;
};

export default function Sidebar({ open, items, threads, byId, states, tasks, changes, pinned, dead, loading, current, shown, rows, onRow, agents, board, sent, dormant, repoOf, onRepo, onShow, onClose, onOpenSession, onSearch, prOf, prNews, sleepNews, ticketOf, work, onWork, scripts, turn, rules, ruleRuns, crewRows, onCrew, faceBy, onQueue, onRules, onSettings, onHistory }: Props) {
  const shownOpen = open.find((o) => o.key === current) ?? open.find((o) => shown.includes(o.key));
  const repoShown0 = shownOpen ? repoOf(shownOpen) : ""; // 지금 칸에 뜬 레포
  const openIds = new Set(open.map((o) => o.sessionId));
  const cutoff = Date.now() / 1000 - config.recentDays * 86400;
  const [scriptsOpen, setScriptsOpen] = useState(false);
  // 잠든 세션들은 접어 둔다. 일은 ⌘L로 보내면 Julgi가 맞는 세션을 찾아 깨우니, 평소엔 볼 일이 없다. 연 상태는 기억한다
  const [sleepOpen, setSleepOpen] = useState(() => localStorage.getItem("julgi.sleepOpen") === "1");
  const toggleSleep = () => setSleepOpen((v) => (localStorage.setItem("julgi.sleepOpen", v ? "0" : "1"), !v));
  // 하루 넘게 안 쓴 세션과 ⌃1–9로 못 가는 10번부터의 쉬는 세션은 레포마다 접어 둔다. 펴 둔 레포는 기억한다
  const [idleOpen, setIdleOpen] = useState<string[]>(() => (localStorage.getItem("julgi.idleRepos") ?? "").split("\n").filter(Boolean));
  const toggleIdle = (repo: string) => {
    const next = idleOpen.includes(repo) ? idleOpen.filter((r) => r !== repo) : [...idleOpen, repo];
    localStorage.setItem("julgi.idleRepos", next.join("\n"));
    setIdleOpen(next);
  };
  const hovering = useRef(false);
  const frozen = useRef<string[]>([]);
  const [, setUnhover] = useState(0);
  // 줄이 옮겨 가면 짧게 미끄러지게 한다(FLIP). 갑자기 뛰면 어디로 갔는지 놓친다
  const listEl = useRef<HTMLDivElement>(null);
  const lastTop = useRef<Record<string, number>>({});
  useLayoutEffect(() => {
    const next: Record<string, number> = {};
    const moves: [HTMLElement, number][] = [];
    for (const el of listEl.current?.querySelectorAll<HTMLElement>("[data-k]") ?? []) {
      const k = el.dataset.k!;
      next[k] = el.offsetTop;
      const dy = (lastTop.current[k] ?? el.offsetTop) - el.offsetTop;
      if (dy) moves.push([el, dy]);
    }
    // 한두 줄이 자리를 바꿀 때만 미끄러뜨린다. 목록이 통째로 다시 짜일 때(켠 직후, 묶음을 펴고 접을 때)는 줄들이 서로 겹쳐 지나가며 글자가 포개진다
    if (moves.length <= 3) for (const [el, dy] of moves) el.animate([{ transform: `translateY(${dy}px)` }, { transform: "none" }], { duration: 180, easing: "ease-out" });
    lastTop.current = next;
  });
  // 초점이 다른 칸이나 레포로 가면(⌘1–9, ⌃1–9, ⌘[ ]) 목록도 그 줄이 보이게 따라간다. 칸이 비었으면 그 레포 묶음의 제목으로
  useLayoutEffect(() => {
    const list = listEl.current;
    const row = (current && [...(list?.querySelectorAll<HTMLElement>("[data-k]") ?? [])].find((el) => el.dataset.k === current)) || list?.querySelector(".grp.repo.on");
    row?.scrollIntoView({ block: "nearest" });
  }, [current, repoShown0]);
  const scripted = scripts.filter((s) => s.mtime >= cutoff && !openIds.has(s.id));

  // 잠든 것: 줄기는 맨 위에 따로, 나머지는 작업이 있으면 작업으로, 없으면 프로젝트로 묶는다. 묶음은 최근에 쓴 순서.
  const threadOf = (id?: string) => (id ? threads.find((t) => t.sessions.includes(id)) : undefined);
  const groups = new Map<string, Item[]>([[THREADS, []]]);
  for (const item of items) {
    const s = item.session;
    // 줄기의 세션이 하나라도 열려 있으면 그 줄기는 위의 "열림"에 있다
    const ids = item.thread?.sessions ?? [s.id];
    if (item.thread?.done || s.mtime < cutoff || ids.some((id) => openIds.has(id))) continue;
    const group = item.thread ? THREADS : s.group;
    const list = groups.get(group) ?? [];
    list.push(item);
    groups.set(group, list);
  }
  if (!groups.get(THREADS)!.length) groups.delete(THREADS);

  // 열린 세션의 차례는 openGroups를 따른다: 칸에 뜬 것(연 순서로 선 칸 자리) → 내 차례(오래 기다린 순) → 일하는 중 → 쉬는 것(연 순서).
  // 줄은 상태가 바뀔 때만 옮겨 가고, 마우스가 목록 위에 있는 동안은 미룬다. 묶음 제목에 내 차례와 일하는 중이 몇 개인지 적는다
  // 일감을 맡은 세션은 맡긴 세션(조율 세션)이 열려 있으면 그 아래에 든다. 따로 줄을 세우지 않는다
  const jobOf = new Map<string, Job>();
  for (const t of tasks) if (t.session && open.some((o) => o.sessionId === t.lead)) jobOf.set(t.session, t);
  // 일감을 기다리는 조율 세션은 일하는 중으로 본다(그 아래에서 일이 돌고 있다)
  // PR에 일이 생긴 세션도 일하는 중이 아니면 내 차례로 본다
  const rankBoth = rankBy(states, prNews, dead, sent, dormant);
  const rankOf = (key: string) => rankBoth(key)[0];
  // 번호(⌃1–⌃9)는 일감을 맡은 세션을 빼고 매긴다
  // 번호는 묶음 안에서 칸에 뜬 자리를 따른다(칸 머리에 같은 번호가 보인다). 칸 밖의 것은 그 뒤로 연 순서
  const tops = open.filter((o) => !jobOf.has(o.sessionId ?? "")).map((o, i) => ({ o, i, rank: rankOf(o.key) }));
  const counts = [0, 1].map((rank) => tops.filter((r) => r.rank === rank).length);
  // 레포별로 묶는다. 레포 순서는 처음 연 순서라 상태가 바뀌어도 줄이 뛰지 않는다. 찾을 때 프로젝트부터 떠올리기 때문이다
  const repoOfTop = repoOf;
  const repoShown = shown.map((k) => open.find((o) => o.key === k)).filter((o): o is Open => !!o).map(repoOf);
  // 접은 묶음은 맨 아래로, ⌘ 번호 없이
  const [, setFolds] = useState(0);
  const repoOrder = [...new Set(tops.map((t) => repoOfTop(t.o)))].sort((a, b) => +foldedRepos.has(a) - +foldedRepos.has(b));
  const keyOf = (repo: string) => (foldedRepos.has(repo) ? -1 : repoOrder.indexOf(repo));
  // 묶음 안은 번호 차례(칸에 뜬 자리 → 칸 밖은 연 순서)로 세워 위에서부터 1, 2, 3으로 읽히게 한다
  const numbered = openGroups(open, tasks, repoOf, board, rankBoth);
  // 마우스가 목록 위에 있으면 줄을 옮기지 않는다. 누르려던 줄이 도망가지 않게. 마우스가 나가면 그때 옮긴다
  const live = numbered.flatMap((g) => g.keys);
  const keep = hovering.current && frozen.current.length === live.length && live.every((k) => frozen.current.includes(k));
  const order = keep ? frozen.current : live;
  frozen.current = order;
  tops.sort((a, b) => repoOrder.indexOf(repoOfTop(a.o)) - repoOrder.indexOf(repoOfTop(b.o)) || order.indexOf(a.o.key) - order.indexOf(b.o.key));
  // 최근 작업: 모든 레포를 통틀어 내가 마지막으로 말을 건 순서. 어느 레포를 보는지, 상태가 무엇인지로는 줄이 바뀌지 않는다.
  // 파일이 바뀐 때(mtime)는 세션을 열기만 해도 바뀌어 쓰지 않는다. 수는 설정(recentWork)을 넘지 않는다.
  // 일감을 맡은 세션은 조율 세션 아래에 있고 Julgi가 알아서 띄운 세션은 내가 찾을 것이 아니라 뺀다
  const nowRows = open
    .flatMap((o) => {
      const mine = sent[o.sessionId ?? ""];
      if (!o.sessionId || (!mine && (jobOf.has(o.sessionId) || isAuto(o.sessionId)))) return [];
      const st = states[o.key];
      const done = !!mine && sentDone(mine, st);
      const kind = done ? "done" : mine || st?.state === "run" ? "run" : "recent";
      const at = Math.max((byId.get(o.sessionId)?.said_at ?? 0) * 1000, mine?.at ?? 0);
      return at > 0 || kind === "run" ? [{ o, text: mine?.text, at: at || st!.since, kind }] : [];
    })
    // 일하는 중이거나 결과를 안 본 것이 먼저 자리를 얻는다. 뽑은 뒤에는 다시 말을 건 순서로 세운다
    .sort((a, b) => Number(a.kind === "recent") - Number(b.kind === "recent") || b.at - a.at)
    .slice(0, config.recentWork)
    .sort((a, b) => b.at - a.at);
  // 접을 세션: 하루 넘게 안 썼거나, 번호가 9를 넘고(⌃1–9로 못 감), 쉬는 중이고, 어느 칸(덮어 둔 칸 포함)에도 없고, 지금 보는 것도 보낸 일도 아닌 것
  const restful = (k: string) => rankOf(k) === 2 && !board.includes(k) && k !== current && !sent[k.slice(2)];
  const folded = new Set(tops.filter(({ o }) => dormant(o.key) || (numIn(numbered, o.key) > 9 && restful(o.key))).map(({ o }) => o.key));
  // 접는 것은 묶음의 맨 끝에 모은다. 덮어 둔 칸의 세션은 번호가 앞이라 그대로 두면 접는 줄이 가운데에 낀다
  tops.sort((a, b) => repoOrder.indexOf(repoOfTop(a.o)) - repoOrder.indexOf(repoOfTop(b.o)) || +folded.has(a.o.key) - +folded.has(b.o.key));
  // 접은 레포라도 내가 보낸 일은 결과를 볼 때까지 줄을 남긴다. 어디로 갔고 어떻게 됐는지 보이게
  const hidden = (o: Open) => repoOrder.length > 1 && foldedRepos.has(repoOfTop(o)) && !sent[o.sessionId ?? ""];
  const ranked: { o: Open; i: number; rank: number; job?: Job; head: boolean; repo?: { name: string; n: number; mine: number; run: number }; rest?: boolean; fold?: number }[] = [];
  tops.forEach((top, n) => {
    const name = repoOfTop(top.o);
    const same = tops.filter((t) => repoOfTop(t.o) === name);
    const resting = same.filter((t) => folded.has(t.o.key));
    const rest = resting.includes(top);
    ranked.push({ ...top, head: n === 0, rest, fold: rest && resting[0] === top ? resting.length : undefined, repo: n === 0 || repoOfTop(tops[n - 1].o) !== name ? { name, n: same.length, mine: same.filter((t) => t.rank === 0).length, run: same.filter((t) => t.rank === 1).length } : undefined });
    open.forEach((o, i) => {
      const job = jobOf.get(o.sessionId ?? "");
      if (job && job.lead === top.o.sessionId) ranked.push({ o, i, rank: top.rank, job, head: false, rest });
    });
  });

  // Orca와 같은 짜임: 묶음 제목의 ⌘ 번호가 레포 묶음(⌘1–9), 세션 줄의 번호는 묶음 안에서 센 것(⌃1–9)
  const common = commonModel(open.map((o) => (o.sessionId ? byId.get(o.sessionId)?.model : undefined)));
  return (
    <aside className="side">
      <div className="side-head">
        {/* 숫자는 아래 묶음 제목에 있다. 여기는 찾기 하나만 둔다 */}
        <button type="button" className="side-search" onClick={onSearch} aria-label={tr`세션·줄기·산출물 찾기, 새로 열기`}>
          <svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="7" cy="7" r="4.5" /><path d="M10.5 10.5 14 14" /></svg>
          <span>{tr`찾기`}</span>
          <kbd>⌘K</kbd>
        </button>
      </div>
      {/* 가는 곳 셋: 나를 기다리는 것, 밖의 일(PR·티켓·CI), 대신 답해 주는 봇 */}
      <nav className="side-nav">
        <button type="button" className={"side-work" + (turn ? " hot" : "")} onClick={onQueue} title={tr`내 차례: 나를 기다리는 세션, PR, 티켓 (⌘J)`}>
          <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 2.5v6M8 8.5 5 6M8 8.5l3-2.5" /><path d="M3 11.5c1.5 1.5 3.2 2 5 2s3.5-.5 5-2" /></svg>
          <span>{tr`내 차례`}</span>
          {turn ? <b className="side-count">{turn}</b> : <small>⌘J</small>}
        </button>
        <button type="button" className={"side-work" + (work.news ? " hot" : "")} onClick={onWork} title={tr`작업: PR, 티켓, CI, 배포를 묶음별로 둘러본다 (⌘U)`}>
          <svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="4" cy="4" r="2" /><circle cx="4" cy="12" r="2" /><circle cx="12" cy="12" r="2" /><path d="M4 6v4M12 10V7a3 3 0 0 0-3-3H7" /></svg>
          <span>{tr`작업`}</span>
          <small>{[work.prs ? `PR ${work.prs}` : "", work.asks ? tr`리뷰 ${work.asks}` : "", work.news ? tr`새 소식 ${work.news}` : ""].filter(Boolean).join(" · ") || "⌘U"}</small>
        </button>
      </nav>
      {/* 봇 묶음: 봇마다 얼굴, 이름, 지금 상태 한 줄. 내가 필요하거나 일하는 중이면 그 세션으로, 아니면 설정의 봇으로 간다 */}
      <div className="side-bots">
        <div className="grp side-bots-head">
          <span>{tr`봇`}</span>
          <button type="button" onClick={onCrew} title={tr`봇을 만들고 고친다`}>
            <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 3.5v9M3.5 8h9" /></svg>
          </button>
        </div>
        {crewRows.map(({ bot, state, line, key, count }) => (
          <button key={bot.id} type="button" className={"bot-row " + state} style={{ "--tint": tintOf(bot) } as React.CSSProperties} onClick={() => (key ? onShow(key) : onCrew())} title={line}>
            <span className="bot-tile">
              <BotFace image={faceOf(bot)} size={30} />
              <i className="bot-dot" />
            </span>
            <span className="bot-text">
              <b>{bot.name || tr`이름 없는 봇`}</b>
              <small>{line}</small>
            </span>
            {count > 0 && <b className="side-count">{count}</b>}
          </button>
        ))}
      </div>
      {/* 목록은 레포별이라 다른 레포에서 하던 일이 아래에 묻힌다. 여기는 스크롤과 상관없이 늘 보인다 */}
      {nowRows.length > 0 && (
        <div className="side-given">
          <div className="grp">
            <span>{tr`최근 작업`}</span>
            <span className="n">{nowRows.length}</span>
          </div>
          <div className="given-rows">
            {nowRows.map(({ o, text, at, kind }) => {
              const st = states[o.key];
              const label = kind === "run" ? tr`일하는 중` : st?.state === "ask" ? tr`확인이 필요함` : kind === "done" ? tr`✓ 결과` : rankOf(o.key) === 0 ? tr`내 차례` : "";
              return (
                <button key={o.key} type="button" className={"given-row " + kind + (o.key === current ? " on" : "")} onClick={() => onShow(o.key)} title={text || tr`눌러서 그 세션으로 간다`}>
                  <span className={"dot " + (kind === "run" ? "run" : (st?.state ?? ""))} />
                  <span>
                    <b>
                      <span className="row-face tile" style={{ "--h": hue(o.sessionId ?? o.key) } as React.CSSProperties}>{initial(threadOf(o.sessionId)?.name ?? byId.get(o.sessionId!)?.title ?? o.label)}</span>
                      {threadOf(o.sessionId)?.name ?? byId.get(o.sessionId!)?.title ?? o.label}
                    </b>
                    <small>
                      {label && <em>{label} · </em>}
                      {repoOf(o)} · {ago(at / 1000)}
                    </small>
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}
      <div
        className="side-list"
        ref={listEl}
        onMouseEnter={() => (hovering.current = true)}
        onMouseLeave={() => ((hovering.current = false), setUnhover((n) => n + 1))}
      >
        {open.length === 0 && (
          <>
            <div className="grp">{tr`열림`}</div>
            <div className="side-none">{tr`열린 세션이 없다`}</div>
          </>
        )}
        {ranked.map(({ o, job, head, repo, rest, fold }) => {
          const s = o.sessionId ? byId.get(o.sessionId) : undefined;
          const st = dead.includes(o.key) ? { state: "dead", since: 0 } : states[o.key];
          const pane = shown.indexOf(o.key);
          return (
            <div key={o.key}>
              {head && (
                <div className="grp">
                  <span>
                    {tr`열려 있음`}
                    {counts[0] > 0 && <em className="g0"> · {tr`내 차례`} {counts[0]}</em>}
                    {counts[1] > 0 && <em className="g1"> · {tr`일하는 중`} {counts[1]}</em>}
                  </span>
                  <span className="n">{tops.length}</span>
                </div>
              )}
              {repo && repoOrder.length > 1 && (
                <div className={"grp repo go" + (repoShown.includes(repo.name) ? " on" : "")} onClick={() => onRepo(repo.name)} title={tr`이 레포의 세션만 칸에 띄운다`}>
                  <span>
                    <i className="grp-fold" onClick={(e) => (e.stopPropagation(), toggleFold(repo.name), setFolds((n) => n + 1))} title={tr`묶음 접기·펴기. 접으면 맨 아래로 가고 ⌘ 번호를 비운다`}>{foldedRepos.has(repo.name) ? "▸" : "▾"}</i>
                    {keyOf(repo.name) >= 0 && keyOf(repo.name) < 9 && <kbd className="grp-key">⌘{keyOf(repo.name) + 1}</kbd>}
                    {repo.name || tr`기타`}
                    {repo.mine > 0 && <em className="g0"> · {tr`내 차례`} {repo.mine}</em>}
                    {repo.run > 0 && foldedRepos.has(repo.name) && <em className="g1"> · {tr`일하는 중`} {repo.run}</em>}
                  </span>
                  {(rows.includes(repo.name) ? rows.length > 1 : config.maxRows > 1) && (
                    <button type="button" className="grp-row" tabIndex={-1} onClick={(e) => (e.stopPropagation(), onRow(repo.name))} title={rows.includes(repo.name) ? tr`이 프로젝트의 행을 화면에서 내린다. 세션은 열린 채로 목록에 남는다` : tr`보던 프로젝트는 그대로 두고 아래 행에 같이 띄운다`}>
                      {rows.includes(repo.name) ? tr`행 닫기` : tr`아래에 보기`}
                    </button>
                  )}
                  <span className="n">{repo.n}</span>
                </div>
              )}
              {fold !== undefined && !foldedRepos.has(repoOfTop(o)) && (
                <div className="grp repo fold idle-fold" onClick={() => toggleIdle(repoOfTop(o))} title={tr`하루 넘게 안 썼거나 10번 뒤에서 쉬는 세션. 누르면 펴지고, 고르면 이어진다`}>
                  <span>
                    {idleOpen.includes(repoOfTop(o)) ? "▾" : "▸"} {tr`쉬는 세션 ${fold}`}
                  </span>
                </div>
              )}
            {(!rest || idleOpen.includes(repoOfTop(o))) && !hidden(o) && <div
              data-k={o.key}
              className={"row" + (job ? " child" : "") + (o.key === current ? " on" : pane >= 0 ? " vis" : "") + (pane >= 0 ? " in-pane" : board.includes(o.key) || job || rankOf(o.key) === 0 || sent[o.sessionId ?? ""] ? "" : " idle")}
              title={job ? job.ask.split("\n")[0] : (threadOf(o.sessionId)?.name ?? s?.title ?? o.label)}
              onClick={() => onShow(o.key)}
            >
              <span className="slot">{job ? "└" : numIn(numbered, o.key) < 10 ? numIn(numbered, o.key) || "" : ""}</span>
              <span className={"dot " + (st?.state ?? "")} />
              <div className="row-body">
                <div className="row-head">
                  {/* 봇이 연 세션은 봇의 얼굴, 나머지는 이름 첫 글자를 세션마다 다른 빛깔에 담은 타일. 마을과 폰의 얼굴과 같은 빛깔이다 */}
                  {faceBy(o.sessionId) ? (
                    <span className="row-face"><BotFace image={faceBy(o.sessionId)!} size={16} /></span>
                  ) : (
                    <span className="row-face tile" style={{ "--h": hue(o.sessionId ?? o.key) } as React.CSSProperties}>{initial(threadOf(o.sessionId)?.name ?? s?.title ?? o.label)}</span>
                  )}
                  {s?.split && <em className="row-split" title={tr`이 대화가 두 갈래로 갈라졌다. 두 곳에서 같은 세션을 이어 열어 각자 자기 갈래만 안다. 한쪽을 닫고, 다른 갈래에서 한 일을 알려 준다`}>{tr`갈라짐`}</em>}
                  {(() => {
                    // 내가 보낸 일: 일하는 중이면 "보냄", 끝났는데 아직 안 봤으면 "결과". 색만이 아니라 글자로도 구분한다
                    const mine = !job && pane < 0 && o.sessionId ? sent[o.sessionId] : undefined;
                    if (!mine) return null;
                    const done = sentDone(mine, st);
                    return (
                      <em className={"row-sent" + (done ? " done" : "")} title={`${mine.new ? tr`새 일로 보냄` : tr`이어 보냄`} · ${ago(mine.at / 1000)}\n${mine.text}`}>
                        {done ? tr`✓ 결과` : tr`↗ 보냄`}
                      </em>
                    );
                  })()}
                  <div className="row-title">{job ? `${job.repo} · ${job.ask.split("\n")[0].replace(/^배경:\s*/, "").slice(0, 40)}` : (threadOf(o.sessionId)?.name ?? s?.title ?? o.label)}</div>
                  {/* 이어진 티켓에 새 소식이 있으면 제목 옆에 배지를 단다. 아랫줄은 길면 잘려서 놓치기 쉽다 */}
                  {(() => {
                    const tk = job ? undefined : ticketOf(o.key);
                    if (!tk?.news || tk.quiet) return null;
                    return (
                      <span className={"tk-badge" + (tk.mention ? " mention" : "")} title={`${tk.key} · ${tk.news}`}>
                        {tk.mention ? "@" : "💬"}
                        {tk.who ? ` ${tk.who.split(",")[0].slice(0, 8)}` : ""}
                      </span>
                    );
                  })()}
                  {/* 고정한 세션은 제목 오른쪽 끝에 핀을 단다 */}
                  {pinned.includes(o.key) && (
                    <svg className="pin-mark" viewBox="0 0 16 16" aria-label={tr`고정`}>
                      <title>{tr`고정됨. 재우지 않고, 이 칸을 다른 세션으로 바꾸지도 않는다 (⌘⇧P)`}</title>
                      <path d="M10 1.5 14.5 6l-2 .6-2.2 2.2.4 3.4-1 1-3-3L3 13.9l-.9.1.1-.9 3.7-3.7-3-3 1-1 3.4.4 2.2-2.2z" />
                    </svg>
                  )}
                </div>
                {/* 아래 한 줄에 다 넣는다: 레포, 상태, PR, 티켓, 고친 양. 브랜치와 자세한 것은 칸 머리와 툴팁에 있다 */}
                <div className={"row-meta" + (!job && st?.state === "ask" ? " wait" : "")}>
                  {job // 일감의 상태는 저장된 값이다 i18n-ok
                    ? [tr`일감 ${tr(job.status)}`, job.redo ? tr`다시 ${job.redo}번` : ""].filter(Boolean).join(" · ") // i18n-ok
                    : [agents[o.sessionId ?? ""]?.length ? tr`에이전트 ${agents[o.sessionId ?? ""].length}개` : "", st?.state === "hold" && agents[o.sessionId ?? ""]?.length ? "" : st?.state === "hold" ? tr`일감 기다리는 중 · ${tasks.filter((t) => t.lead === o.sessionId && (t.status === "대기" || t.status === "하는 중")).length}개` : st?.state === "ask" || st?.state === "dead" ? STATE_LABEL[st.state] : ""].filter(Boolean).join(" · ") /* i18n-ok */}
                  {!job && s?.repo && <>{st?.state === "hold" || st?.state === "ask" || st?.state === "dead" || agents[o.sessionId ?? ""]?.length ? " · " : ""}<span className="repo-tag" style={{ "--h": hueOf(s.repo) } as React.CSSProperties}>{s.repo}</span></>}
                  {(() => {
                    const pr = job ? undefined : prOf(o.key);
                    if (!pr) return null;
                    const parts = prParts(pr.status);
                    // 눈에 띄어야 할 것(CI 실패, 수정 요청 등)이 있으면 그것, 없으면 첫 마디(머지됨, 열림)
                    const [text, loud] = parts.find(([, l]) => l) ?? parts[0] ?? ["", false];
                    const comment = pr.news?.startsWith(tr("새 코멘트 {0}", "")) ? pr.news : "";
                    return (
                      <span
                        className={"chip" + (pr.news ? " news" : "")}
                        title={[`PR #${pr.target.number}`, ...parts.map(([t]) => t), comment].filter(Boolean).join(" · ") + "\n" + tr`PR 화면 열기`}
                        onClick={(e) => {
                          e.stopPropagation();
                          openPr(pr.target);
                        }}
                      >
                        {" · "}#{pr.target.number}
                        {(comment || text) && <span className={comment || loud ? "loud" : ""}> {comment || text}</span>}
                      </span>
                    );
                  })()}
                  {(() => {
                    const tk = job ? undefined : ticketOf(o.key);
                    if (!tk) return null;
                    return (
                      <span
                        className={"chip" + (tk.news && !tk.quiet ? " news" : "")}
                        title={[tk.key, tk.status, tk.news].filter(Boolean).join(" · ") + "\n" + tr`티켓 화면 열기`}
                        onClick={(e) => {
                          e.stopPropagation();
                          openTicket(tk.key);
                        }}
                      >
                        {" · "}
                        {tk.key}
                        {tk.news && <span className={tk.quiet ? "faint" : "loud"}> {tk.news}</span>}
                      </span>
                    );
                  })()}
                  {changes[o.cwd]?.files > 0 && changes[o.cwd].by === o.sessionId && (
                    <span
                      className="delta"
                      title={[changes[o.cwd].brief?.line ?? tr`이 세션이 고친 것`, tr`파일 ${changes[o.cwd].files}`, changes[o.cwd].brief?.watch.length ? tr`볼 곳 ${changes[o.cwd].brief!.watch.length}` : "", changes[o.cwd].brief?.found?.length ? tr`짚은 곳 ${changes[o.cwd].brief!.found!.length}` : ""].filter(Boolean).join(" · ")}
                    >
                      {" · "}
                      <b>+{changes[o.cwd].adds}</b> <i>−{changes[o.cwd].dels}</i>
                      {(changes[o.cwd].brief?.found?.length ?? 0) > 0 && <em> !{changes[o.cwd].brief!.found!.length}</em>}
                    </span>
                  )}
                  {!job && pane < 0 && o.sessionId && sent[o.sessionId] && <span className="faint"> · {tr`보냄 ${ago(sent[o.sessionId].at / 1000)}`}</span>}
                  {s?.model && common && s.model !== common && <span className="odd-model" title={s.model}> · {modelName(s.model)}</span>}
                  {s && hot(s.tokens) && <span className="hot" title={tr`세션이 크다. 다음에 보낼 때 갈아탄다`}> · {kilo(s.tokens)}</span>}
                </div>
              </div>
              <button
                type="button"
                className="row-x"
                title={tr`재우기`}
                onClick={(e) => {
                  e.stopPropagation();
                  onClose(o.key);
                }}
              >
                ×
              </button>
            </div>}
            </div>
          );
        })}

        {loading && <div className="side-none">{tr`대화 기록을 읽는 중`}</div>}
        {!loading && groups.size === 0 && <div className="side-none">{tr`최근 세션이 없다`}</div>}
        {!loading && groups.size > 0 && (() => {
          const all = [...groups.values()].flat();
          const news = all.filter((x) => sleepNews[x.session.id]).length;
          return (
            <div className="grp repo fold" onClick={toggleSleep} title={tr`칸에 올라와 있지 않은 최근 세션과 줄기. 일은 ⌘L로 보내면 맞는 세션을 찾아 깨운다`}>
              <span>
                {sleepOpen ? "▾" : "▸"} {tr`잠든 것`}
                {!sleepOpen && news > 0 && <b className="loud"> · {tr`PR 소식 ${news}`}</b>}
              </span>
              <span className="n">{all.length}</span>
            </div>
          );
        })()}
        {/* 접혀 있어도 PR에 소식이 있는 세션은 보인다. 내가 손댈 일이다 */}
        {(sleepOpen ? [...groups] : [...groups].map(([g, list]) => [g, list.filter((x) => sleepNews[x.session.id])] as [string, Item[]]).filter(([, l]) => l.length)).map(([group, list]) => (
          <div key={group}>
            <div className={"grp" + (group === THREADS ? "" : " repo")}>
              <span>
                {group !== THREADS && (() => {
                  const owner = list.find((x) => x.session.owner)?.session.owner;
                  return owner && <img className="grp-avatar" src={`https://github.com/${encodeURIComponent(owner)}.png?size=32`} alt="" onError={(e) => (e.currentTarget.style.display = "none")} />;
                })()}
                {group === THREADS ? tr`줄기` : group}
              </span>
              <span className="n">{list.length}</span>
            </div>
            {list.slice(0, group === THREADS ? PER_GROUP * 2 : PER_GROUP).map(({ session: s, name, thread }) => (
              <div key={s.id} className={"row sleep" + (elsewhere(s) ? " away" : "")} onClick={() => onOpenSession(s)} title={[s.recap || s.title, [s.repo, s.branch, thread && thread.sessions.length > 1 ? tr`세션 ${thread.sessions.length}` : "", ago(s.mtime)].filter(Boolean).join(" · ")].join("\n")}>
                <div className="row-body">
                  <div className="row-one">
                    {s.split && <em className="row-split" title={tr`이 대화가 두 갈래로 갈라졌다. 두 곳에서 같은 세션을 이어 열어 각자 자기 갈래만 안다. 한쪽을 닫고, 다른 갈래에서 한 일을 알려 준다`}>{tr`갈라짐`}</em>}
                    <span className="row-title">{name}</span>
                    {elsewhere(s) && <span className="away-mark" title={tr`다른 곳에서 열림`}>↗</span>}
                    {hot(s.tokens) && <span className="hot">{kilo(s.tokens)}</span>}
                    <small>{ago(s.mtime).replace(/ 전$| ago$/, "")}</small>
                  </div>
                  {sleepNews[s.id] && (
                    <div className="row-meta pr-line news" title={tr`눌러서 깨운다. PR 화면은 ⌘J에서 ⌥Enter`}>
                      PR #{sleepNews[s.id].pr.number} · <span className="loud">{sleepNews[s.id].news}</span>
                    </div>
                  )}
                </div>
              </div>
            ))}
            {list.length > (group === THREADS ? PER_GROUP * 2 : PER_GROUP) && <div className="side-more">{tr`외 ${list.length - (group === THREADS ? PER_GROUP * 2 : PER_GROUP)}개 · ⌘K로 찾기`}</div>}
          </div>
        ))}
        {scripted.length > 0 && (
          <div>
            <div className="grp repo fold" onClick={() => setScriptsOpen(!scriptsOpen)} title={tr`사람이 연 것이 아니라 스크립트나 SDK가 돌린 세션. 설정의 "화면"에서 숨기거나 섞을 수 있다`}>
              <span>{scriptsOpen ? "▾" : "▸"} {tr`스크립트가 돌린 세션`}</span>
              <span className="n">{scripted.length}</span>
            </div>
            {scriptsOpen &&
              scripted.slice(0, PER_GROUP * 2).map((s) => (
                <div key={s.id} className="row sleep" onClick={() => onOpenSession(s)} title={[s.title, [s.repo, ago(s.mtime)].filter(Boolean).join(" · ")].join("\n")}>
                  <div className="row-body">
                    <div className="row-one">
                      <span className="row-title">{s.title}</span>
                      <small>{ago(s.mtime).replace(/ 전$| ago$/, "")}</small>
                    </div>
                  </div>
                </div>
              ))}
            {scriptsOpen && scripted.length > PER_GROUP * 2 && <div className="side-more">{tr`외 ${scripted.length - PER_GROUP * 2}개 · ⌘K로 찾기`}</div>}
          </div>
        )}
      </div>
      <div className="side-foot">
        <button type="button" onClick={onSettings} title={tr`설정 (⌘,)`}>
          <svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="2.2" /><path d="M8 1.8v2M8 12.2v2M1.8 8h2M12.2 8h2M3.6 3.6l1.4 1.4M11 11l1.4 1.4M12.4 3.6 11 5M5 11l-1.4 1.4" /></svg>
          {tr`설정`}
          <small>⌘,</small>
        </button>
        <button type="button" onClick={onHistory} title={tr`Julgi가 알아서 한 일 (⌘Y)`}>
          <svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="5.5" /><path d="M8 5v3.2l2 1.3" /></svg>
          {tr`한 일`}
          <small>⌘Y</small>
        </button>
        {/* 대신 답하기는 세션 뒤에서 도는 규칙이라 목록이 아니라 여기에 둔다. 켜져 있으면 점이 붙는다 */}
        <button type="button" className={"side-rules" + (rules.some((b) => b.on) ? " on" : "")} onClick={onRules} title={tr`대신 답하기: 정해 둔 상황이면 세션에 대신 답한다` + " · " + (rules.some((b) => b.on) ? (ruleRuns ? tr`오늘 ${ruleRuns}번 답함` : tr`${rules.filter((b) => b.on).length}개 켜짐`) : tr`꺼져 있다`)}>
          <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 4.5a2 2 0 0 1 2-2h7a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2H8l-3 2.5V10.5h-.5a2 2 0 0 1-2-2z" /></svg>
          {ruleRuns > 0 && <small>{ruleRuns}</small>}
        </button>
      </div>
    </aside>
  );
}
