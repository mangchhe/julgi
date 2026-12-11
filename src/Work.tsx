import Hint from "./Hint";
import { tr } from "./i18n";
import { Fragment, ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { BugJob, CATEGORY, Ticket, TicketWork } from "./jira";
import { CiRun, ciLabel, ciLive } from "./ci";
import { prefetchRun } from "./RunView";
import { ArgoApp, argoId, argoMark } from "./argo";
import { argoTone } from "./DeployView";
import PrView from "./PrView";
import { ago } from "./model";
import { openUrl } from "@tauri-apps/plugin-opener";
import { prNo, prParts, PrStatus, PrTarget, prUrl, repoName, ReviewAsk } from "./pr";

/** 작업 페이지의 한 줄. PR 하나다 */
export type WorkRow = {
  target: PrTarget;
  title: string;
  /** 줄 아래 작은 글: 작성자, 세션 이름 등 */
  by: string;
  at?: string;
  status?: PrStatus;
  /** 새로 생긴 일 (CI 실패, 새 코멘트 등) */
  news?: string;
  /** 이 PR을 올린 세션. 있으면 s로 그 세션을 연다(잠들었으면 깨운다) */
  sessionId?: string;
  sleeping?: boolean;
  /** 리뷰 요청이면 원래 요청. ⌘Enter로 세션에 맡긴다 */
  ask?: ReviewAsk;
};
export type WorkGroup = { id: string; title: string; hint: string; rows: WorkRow[] };
/** 왼쪽 목록의 한 쪽. keyHint: 바로 가는 키(⌘G 등). count: 옆에 붙는 수. hot: 나를 부르는 것이 있다 */
export type WorkPage = { id: string; section: "top" | "julgi"; title: string; hint: string; keyHint?: string; count?: number; hot?: boolean };

/** 티켓 묶음: JQL 하나 */
/** Jira의 종류 이름으로 버그인지 본다. 이름은 Jira 언어를 따른다 */
const isBug = (t: Ticket) => /bug|defect|버그|결함|오류|バグ|缺陷/i.test(t.type); // i18n-ok
export type TicketGroup = { id: string; title: string; hint: string; jql: string };

type Props = {
  /**
   * PR·티켓 묶음 말고 왼쪽 목록에 놓는 쪽들: 위(top)에는 줄기·세션, 아래(julgi)에는 브레인·스킬·통계·지도·깃.
   * page가 있으면 목록과 오른쪽 화면 자리에 pageNode를 그린다. Tab이면 PR·티켓 쪽으로 돌아온다
   */
  pages?: WorkPage[];
  page?: string | null;
  onPage?: (id: string | null) => void;
  pageNode?: ReactNode;
  groups: WorkGroup[];
  /** Jira가 연결돼 있으면 티켓 묶음. 고르면 그 JQL로 읽고, 오른쪽에 ticketPane을 편다 */
  ticketGroups?: TicketGroup[];
  loadTickets?: (jql: string) => Promise<Ticket[]>;
  /** 지금 열린 스프린트의 이름과 기간 (Jira Software가 아니면 null) */
  loadSprint?: () => Promise<{ name: string; start: string; end: string } | null>;
  /** 티켓에 이어진 세션과 PR, 지금 할 일 */
  ticketWork?: (t: Ticket) => TicketWork;
  ticketPane?: (key: string) => ReactNode;
  ticketNews?: Record<string, string>;
  /** 소식이 봇 댓글뿐이라 흐리게 보일 티켓 */
  ticketQuiet?: Set<string>;
  onStartTicket?: (key: string) => void;
  /** 내가 돌린 CI 실행들(도는 것이 앞). 고르면 오른쪽에 runPane을 편다. runNews: 방금 끝난 실행의 소식 */
  runs?: CiRun[];
  runPane?: (run: CiRun) => ReactNode;
  runNews?: Record<string, string>;
  /** 열자마자 이 실행을 고른다 (⌘J에서 넘어왔을 때) */
  startRun?: string;
  onRefreshRuns?: () => void;
  /** 레포에 이어진 Argo CD 앱들. 고르면 오른쪽에 deployPane을 편다. deployLogin: 다시 로그인해야 하는 서버들. argoHint: argocd가 없을 때의 안내 */
  deploys?: ArgoApp[];
  deployPane?: (app: ArgoApp) => ReactNode;
  deployNews?: Record<string, string>;
  deployLogin?: string[];
  argoHint?: string;
  startDeploy?: string;
  /** 한꺼번에 맡긴 버그들과 그 진행. 버그 머리글에서 맡기고, 멈추고, 비운다 */
  bugJobs?: BugJob[];
  bugStopped?: boolean;
  /** 맡길 수 있는 레포들, 그리고 티켓 키의 프로젝트에 기억해 둔 레포 */
  bugRepos?: { repo: string; cwd: string }[];
  bugRepoOf?: (key: string) => string | undefined;
  onHandBugs?: (list: { key: string; title: string; repo: string; cwd: string }[]) => void;
  onStopBugs?: () => void;
  onClearBugs?: () => void;
  /** 티켓에 이어진 세션으로 간다 (칸의 열쇠) */
  onShowSession?: (key: string) => void;
  /** Jira가 연결돼 있지 않을 때 설정의 연결 묶음을 연다 */
  onConnectJira?: () => void;
  onClose: () => void;
  /** PR과 리뷰 요청을 바로 다시 읽는다 */
  onRefresh: () => void;
  onOpenSession: (sessionId: string) => void;
  onHand: (ask: ReviewAsk) => void;
};

const idOf = (t: PrTarget) => `${t.repo}#${t.number}`;

/**
 * 작업 (⌘U). PR을 묶음별로 한 화면에서 둘러본다: 왼쪽 묶음, 가운데 목록, 오른쪽 PR 화면.
 * ⌘J가 "지금 손댈 것"만 모은다면, 여기는 "전부 둘러보기"다. Jira를 붙이면 티켓 묶음이 같은 자리에 들어온다
 */
export default function Work({ pages = [], page = null, onPage, pageNode, groups, ticketGroups = [], loadTickets, loadSprint, ticketPane, ticketNews = {}, ticketQuiet, ticketWork, bugJobs = [], bugStopped, bugRepos = [], bugRepoOf, onHandBugs, onStopBugs, onClearBugs, runs, runPane, runNews = {}, startRun, onRefreshRuns, deploys, deployPane, deployNews = {}, deployLogin = [], argoHint, startDeploy, onStartTicket, onShowSession, onConnectJira, onClose, onRefresh, onOpenSession, onHand }: Props) {
  const allCount = groups.length + ticketGroups.length;
  // 새 소식이 있는 묶음부터 연다
  // 배포 묶음은 실행 묶음 다음 자리다
  const deployAt = allCount + (runs ? 1 : 0);
  const [groupAt, setGroupAt] = useState(() => (startDeploy && deploys ? deployAt : startRun && runs ? allCount : Math.max(0, groups.findIndex((g) => g.rows.some((r) => r.news)))));
  const deploysOn = !!deploys && groupAt === deployAt;
  const [deployPick, setDeployPick] = useState(startDeploy ?? "");
  const deploy = deploysOn ? (deploys!.find((a) => argoId(a) === deployPick) ?? deploys![0]) : undefined;
  // 작업 페이지가 열려 있는 채로 다른 실행이나 앱을 고르라는 말이 오면 그리로 옮긴다 (처음 열 때 한 번만 읽으면 반영되지 않는다)
  useEffect(() => {
    if (startRun && runs) (setGroupAt(allCount), setRunAt(startRun));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [startRun]);
  useEffect(() => {
    if (startDeploy && deploys) (setGroupAt(deployAt), setDeployPick(startDeploy));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [startDeploy]);
  // 실행 묶음은 맨 끝 자리다 (PR 묶음들, 티켓 묶음들 다음)
  const runsOn = !!runs && groupAt === allCount;
  const navCount = allCount + (runs ? 1 : 0) + (deploys ? 1 : 0);
  const [runAt, setRunAt] = useState(startRun ?? "");
  const run = runsOn ? (runs!.find((r) => r.url === runAt) ?? runs![0]) : undefined;
  // 곧 볼 실행의 job을 미리 받아 둔다: 고른 것의 위아래 둘씩. 실행 묶음을 열기 전에도 맨 위 것은 받아 둔다
  useEffect(() => {
    if (!runs?.length) return;
    const at = run ? runs.findIndex((r) => r.url === run.url) : 0;
    for (const d of runsOn ? [1, -1, 2, -2] : [0]) prefetchRun(runs[at + d]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [run?.url, runsOn, runs?.length]);
  const tgroup = groupAt >= groups.length ? ticketGroups[groupAt - groups.length] : undefined;
  const group = tgroup ? undefined : groups[Math.min(groupAt, groups.length - 1)];
  const [picked, setPicked] = useState<string | null>(null);
  // 티켓 묶음은 고를 때 읽는다(묶음마다 한 번, r로 다시)
  const [ticketRows, setTicketRows] = useState<Record<string, Ticket[] | string>>({});
  const [ticketLoads, setTicketLoads] = useState(0);
  useEffect(() => {
    if (!tgroup || !loadTickets || (ticketRows[tgroup.id] && !ticketLoads)) return;
    const id = tgroup.id;
    void loadTickets(tgroup.jql).then(
      (list) => setTicketRows((old) => ({ ...old, [id]: list })),
      (e) => setTicketRows((old) => ({ ...old, [id]: String(e) })),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tgroup?.id, ticketLoads]);
  // 열자마자 티켓 묶음을 전부 읽어 둔다. 눌러야 읽으면 왼쪽에 개수가 안 보이고, 새 소식이 있는 묶음도 알 수 없다
  useEffect(() => {
    if (!loadTickets) return;
    for (const g of ticketGroups)
      void loadTickets(g.jql).then(
        (list) => setTicketRows((old) => (old[g.id] ? old : { ...old, [g.id]: list })),
        (why) => setTicketRows((old) => (old[g.id] ? old : { ...old, [g.id]: String(why) })),
      );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ticketGroups.length]);
  const tickets = tgroup ? ticketRows[tgroup.id] : undefined;
  // 티켓마다 지금 할 일을 붙이고, 내가 손댈 것이 위로 오게 세운다. 같은 차례 안에서는 Jira가 준 순서 그대로
  const works = useMemo(() => new Map((Array.isArray(tickets) ? tickets : []).map((t) => [t.key, ticketWork?.(t)])), [tickets, ticketWork]);
  const tlist = useMemo(() => (Array.isArray(tickets) ? tickets.map((t, i) => ({ t, i })).sort((a, b) => Number(isBug(b.t)) - Number(isBug(a.t)) || (works.get(a.t.key)?.rank ?? 9) - (works.get(b.t.key)?.rank ?? 9) || a.i - b.i).map((x) => x.t) : []), [tickets, works]);
  const mixed = tlist.some(isBug) && !tlist.every(isBug);
  // 스프린트·이력 묶음의 맨 위 요약: 스프린트 이름과 남은 날, 상태별 수, Julgi 세션으로 한 것
  const [sprint, setSprint] = useState<{ name: string; start: string; end: string } | null>(null);
  useEffect(() => {
    if (tgroup?.id === "sprint" && loadSprint) void loadSprint().then(setSprint, () => setSprint(null));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tgroup?.id, ticketLoads]);
  const cat = (c: string) => tlist.filter((t) => t.statusCategory === c).length;
  const left = sprint?.end ? Math.ceil((Date.parse(sprint.end) - Date.now()) / 86_400_000) : null;
  const summary = tgroup && (tgroup.id === "sprint" || tgroup.id === "history") && tlist.length > 0 && (
    <div className="wk-sum">
      {tgroup.id === "sprint" && sprint && (
        <div>
          <b>{sprint.name}</b>
          <small>
            {[sprint.start.slice(5, 10), sprint.end.slice(5, 10)].filter(Boolean).join(" ~ ")}
            {left !== null && " · " + (left > 0 ? tr`${left}일 남음` : left === 0 ? tr`오늘 끝남` : tr`${-left}일 지남`)}
          </small>
        </div>
      )}
      <div className="wk-bar">
        <i style={{ flex: cat("done") }} className="done" />
        <i style={{ flex: cat("indeterminate") }} className="doing" />
        <i style={{ flex: cat("new") }} />
      </div>
      <small>
        {tr`끝남 ${cat("done")} · 진행 중 ${cat("indeterminate")} · 할 일 ${cat("new")}`}
        {" · " + tr`Julgi 세션으로 한 것 ${tlist.filter((t) => works.get(t.key)?.session).length}`}
      </small>
    </div>
  );
  // 버그 한꺼번에 맡기기. 대상: 이어진 세션이 없고, 끝나지 않았고, 아직 맡기지 않은 버그
  const jobOf = (key: string) => bugJobs.find((j) => j.key === key);
  const active = (key: string) => ["queued", "diag", "decide"].includes(jobOf(key)?.state ?? "");
  const targets = tlist.filter((t) => isBug(t) && t.statusCategory !== "done" && !works.get(t.key)?.session && !active(t.key));
  const [bugPick, setBugPick] = useState<{ off: string[]; repo: Record<string, string> } | null>(null);
  const projects = [...new Set(targets.map((t) => t.key.split("-")[0]))];
  const repoFor = (key: string) => {
    const want = bugPick?.repo[key.split("-")[0]] ?? bugRepoOf?.(key);
    return bugRepos.find((r) => r.repo === want);
  };
  const chosen = targets.filter((t) => !bugPick?.off.includes(t.key));
  const jobs = (state: BugJob["state"]) => bugJobs.filter((j) => j.state === state).length;
  const JOB_STEP: Record<string, string> = { queued: tr`맡김 · 차례를 기다리는 중`, diag: tr`맡김 · 진단 중`, decide: tr`진단 끝남 · ⌘J에서 고쳐 또는 보류를 고른다` };
  const rows = runsOn || deploysOn ? [] : (group?.rows ?? []);
  const at = tgroup ? Math.max(0, tlist.findIndex((t) => t.key === picked)) : Math.max(0, rows.findIndex((r) => idOf(r.target) === picked));
  const row = tgroup ? undefined : rows[at];
  const ticket = tgroup ? tlist[at] : undefined;
  const box = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  // 세션 탭으로 열면 작업 보드가 스스로 잡는다
  useEffect(() => void (!page && box.current?.focus()), [page]);
  // 열 때 실행을 바로 다시 읽는다
  useEffect(() => onRefreshRuns?.(), []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => void list.current?.querySelector(".wk-row.on")?.scrollIntoView({ block: "nearest" }), [at, groupAt]);
  const total = useMemo(() => groups.reduce((n, g) => n + g.rows.length, 0), [groups]);
  const count = tgroup ? tlist.length : rows.length;

  const pick = (i: number) => {
    if (tgroup) return tlist[i] && setPicked(tlist[i].key);
    if (rows[i]) setPicked(idOf(rows[i].target));
  };
  const switchGroup = (n: number) => {
    setGroupAt(n);
    setTicketLoads(0);
    setPicked(n < groups.length && groups[n]?.rows[0] ? idOf(groups[n].rows[0].target) : null);
  };
  /** 오른쪽 PR 화면으로 키를 넘긴다 */
  const enterPr = () => (document.querySelector<HTMLElement>(".pr-inline .rv") ?? null)?.focus();

  const onKey = (e: React.KeyboardEvent) => {
    // 세션 탭의 키는 작업 보드가 받는다. Tab만 PR·티켓 쪽으로 넘어온다
    if (page) {
      if (e.key === "Tab") (onPage?.(null), e.preventDefault());
      return;
    }
    // 묶음 끝에서 Tab을 한 번 더 누르면 맨 위 쪽(줄기)으로
    if (e.key === "Tab" && pages.length && (e.shiftKey ? groupAt === 0 : groupAt === navCount - 1)) return e.preventDefault(), onPage?.(pages[0].id);
    // 오른쪽 PR 화면 안의 키는 그 화면이 받는다. Esc만 목록으로 돌아오게 PrView가 onClose를 부른다
    if ((e.target as Element).closest(".pr-inline")) return;
    if (deploysOn && ["ArrowDown", "ArrowUp", "j", "k", "r"].includes(e.key)) {
      const i = deploys!.findIndex((a) => argoId(a) === (deploy ? argoId(deploy) : ""));
      if (e.key === "r") onRefreshRuns?.();
      else setDeployPick(argoId(deploys![Math.min(deploys!.length - 1, Math.max(0, i + (e.key === "ArrowDown" || e.key === "j" ? 1 : -1)))] ?? deploys![0]));
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (runsOn && ["ArrowDown", "ArrowUp", "j", "k", "o", "r"].includes(e.key)) {
      const i = runs!.findIndex((r) => r.url === run?.url);
      if (e.key === "o") run && void openUrl(run.url);
      else if (e.key === "r") onRefreshRuns?.();
      else setRunAt(runs![Math.min(runs!.length - 1, Math.max(0, i + (e.key === "ArrowDown" || e.key === "j" ? 1 : -1)))]?.url ?? "");
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (e.key === "Escape") onClose();
    else if (e.key === "ArrowDown" || e.key === "j") pick(Math.min(count - 1, at + 1));
    else if (e.key === "ArrowUp" || e.key === "k") pick(Math.max(0, at - 1));
    else if (e.key === "Tab") switchGroup((groupAt + (e.shiftKey ? navCount - 1 : 1)) % navCount);
    else if (e.key === "Enter" && e.metaKey && row?.ask) onHand(row.ask);
    else if (e.key === "Enter" && e.metaKey && ticket) onStartTicket?.(ticket.key);
    else if (e.key === "Enter" || e.key === "ArrowRight") enterPr();
    else if (e.key === "s" && row?.sessionId) onOpenSession(row.sessionId);
    else if (e.key === "s" && ticket && works.get(ticket.key)?.session) onShowSession?.(works.get(ticket.key)!.session!);
    // 숫자: 왼쪽 묶음으로 바로. o: 브라우저에서 열기
    else if (/^[1-9]$/.test(e.key) && !e.metaKey && Number(e.key) <= navCount) switchGroup(Number(e.key) - 1);
    else if (e.key === "o" && ticket) void openUrl(ticket.url);
    else if (e.key === "o" && row) void openUrl(prUrl(row.target));
    else if (e.key === "r") (tgroup ? setTicketLoads((n) => n + 1) : onRefresh());
    else return;
    e.preventDefault();
    e.stopPropagation();
  };

  const pageButton = (p: WorkPage) => (
    <button key={p.id} type="button" tabIndex={-1} className={"wk-grp" + (page === p.id ? " on" : "") + (p.hot ? " hot" : "")} onClick={() => onPage?.(p.id)} title={p.hint}>
      <span>
        {p.title}
        {p.keyHint && <kbd className="wk-key">{p.keyHint}</kbd>}
      </span>
      <b>{p.count || ""}</b>
    </button>
  );
  return (
    <div className="wk" ref={box} tabIndex={-1} onKeyDown={onKey}>
      <nav className="wk-nav">
        <div className="wk-title">{tr`작업`}</div>
        {pages.filter((p) => p.section === "top").map(pageButton)}
        <div className="wk-sec">PR</div>
        {groups.map((g, n) => (
          <button key={g.id} type="button" tabIndex={-1} className={"wk-grp" + (!page && n === groupAt ? " on" : "") + (g.rows.some((r) => r.news) ? " hot" : "")} onClick={() => (onPage?.(null), switchGroup(n))} title={g.hint}>
            <span>
              <kbd>{n + 1}</kbd>
              {g.title}
            </span>
            <b>{g.rows.length}</b>
          </button>
        ))}
        <div className="wk-sec">{tr`티켓`}</div>
        {!ticketGroups.length && (
          <div className="wk-soon">
            {tr`Jira를 연결하면 진행 중, 할 일, 이번 스프린트, 내가 보고한 것이 여기 온다`}
            {onConnectJira && (
              <button type="button" tabIndex={-1} className="wk-connect" onClick={onConnectJira}>
                {tr`Jira 연결하기`}
              </button>
            )}
          </div>
        )}
        {ticketGroups.map((g, n) => {
          const list = ticketRows[g.id];
          const hot = Array.isArray(list) && list.some((t) => ticketNews[t.key] && !ticketQuiet?.has(t.key));
          return (
            <button key={g.id} type="button" tabIndex={-1} className={"wk-grp" + (!page && groups.length + n === groupAt ? " on" : "") + (hot ? " hot" : "")} onClick={() => (onPage?.(null), switchGroup(groups.length + n))} title={g.jql}>
              <span>
                <kbd>{groups.length + n + 1}</kbd>
                {g.title}
              </span>
              <b>{Array.isArray(list) ? list.length : ""}</b>
            </button>
          );
        })}
        {runs && (
          <>
            <div className="wk-sec">CI</div>
            <button type="button" tabIndex={-1} className={"wk-grp" + (!page && runsOn ? " on" : "") + (runs.some((r) => runNews[r.url]) ? " hot" : "")} onClick={() => (onPage?.(null), switchGroup(allCount))} title={tr`내가 돌린 CI 실행. 머지 뒤의 배포처럼 PR 없이 도는 것도 여기 온다`}>
              <span>
                {allCount < 9 && <kbd>{allCount + 1}</kbd>}
                {tr`실행`}
              </span>
              <b>{runs.filter((r) => ciLive(r.state)).length || ""}</b>
            </button>
          </>
        )}
        {deploys && (
          <>
            {!runs && <div className="wk-sec">CI</div>}
            <button type="button" tabIndex={-1} className={"wk-grp" + (!page && deploysOn ? " on" : "") + (deploys.some((a) => deployNews[argoId(a)]) || deployLogin.length ? " hot" : "")} onClick={() => (onPage?.(null), switchGroup(deployAt))} title={tr`레포에 이어진 Argo CD 앱의 sync와 health`}>
              <span>
                {deployAt < 9 && <kbd>{deployAt + 1}</kbd>}
                {tr`배포`}
              </span>
              <b>{deploys.length || ""}</b>
            </button>
          </>
        )}
        {pages.some((p) => p.section === "julgi") && <div className="wk-sec">Julgi</div>}
        {pages.filter((p) => p.section === "julgi").map(pageButton)}
      </nav>
      {page && pageNode}
      <div className="wk-list" ref={list} hidden={!!page}>
        <div className="wk-head">
          <b>{deploysOn ? tr`배포` : runsOn ? tr`실행` : (tgroup ?? group)?.title}</b>
          <small>{deploysOn ? tr`열려 있거나 최근에 쓴 세션의 레포에 이어진 Argo CD 앱. 읽기만 한다` : runsOn ? tr`열려 있거나 최근에 쓴 세션의 레포에서 내가 돌린 CI. 도는 것이 위에 온다` : (tgroup ?? group)?.hint}</small>
        </div>
        {tgroup && tickets === undefined && <div className="side-none">{tr`읽는 중`}</div>}
        {tgroup && typeof tickets === "string" && <div className="side-none">{tickets}</div>}
        {tgroup && Array.isArray(tickets) && !tickets.length && <div className="side-none">{tr`이 묶음은 비었다`}</div>}
        {summary}
        {tlist.map((t, i) => (
          <Fragment key={t.key}>
          {/* 버그와 나머지를 나눠 세운다. 둘 다 있을 때만 머리글을 단다 */}
          {(mixed || isBug(t)) && (i === 0 || isBug(t) !== isBug(tlist[i - 1])) && (
            <div className="wk-sec">
              {isBug(t) ? tr`버그` : tr`기능·작업`} <small>{tlist.filter((x) => isBug(x) === isBug(t)).length}</small>
              {isBug(t) && onHandBugs && (
                <span className="wk-bugs">
                  {bugJobs.length > 0 && (
                    <small>
                      {tr`대기 ${jobs("queued")} · 진단 중 ${jobs("diag")} · 결정 필요 ${jobs("decide")} · 끝남 ${jobs("done") + jobs("held")}`}
                      {bugStopped && " · " + tr`멈춤`}
                    </small>
                  )}
                  {jobs("queued") > 0 && (
                    <button type="button" tabIndex={-1} onClick={onStopBugs}>
                      {bugStopped ? tr`이어 하기` : tr`멈추기`}
                    </button>
                  )}
                  {bugJobs.length > 0 && jobs("queued") === 0 && (
                    <button type="button" tabIndex={-1} onClick={onClearBugs} title={tr`끝난 것과 보류한 것을 진행 표시에서 지운다`}>
                      {tr`표시 지우기`}
                    </button>
                  )}
                  {targets.length > 0 && (
                    <button type="button" tabIndex={-1} className="primary" onClick={() => setBugPick(bugPick ? null : { off: [], repo: {} })}>
                      {tr`버그 전부 맡기기`}
                    </button>
                  )}
                </span>
              )}
            </div>
          )}
          {isBug(t) && bugPick && (i === 0 || !isBug(tlist[i - 1])) && (
            <div className="wk-bugpick">
              <div>{tr`진단만 맡긴다. 세션마다 워크트리를 따서 원인과 수정안을 정리하고 멈춘다. 코드는 바꾸지 않는다.`}</div>
              {targets.map((b) => (
                <label key={b.key}>
                  <input type="checkbox" checked={!bugPick.off.includes(b.key)} onChange={() => setBugPick({ ...bugPick, off: bugPick.off.includes(b.key) ? bugPick.off.filter((k) => k !== b.key) : [...bugPick.off, b.key] })} />
                  <em>{b.key}</em> {b.title}
                </label>
              ))}
              {projects.map((p) => (
                <label key={p} className="wk-bugrepo">
                  {tr`${p} 티켓을 할 레포`}
                  <select value={repoFor(p + "-0")?.repo ?? ""} onChange={(e) => setBugPick({ ...bugPick, repo: { ...bugPick.repo, [p]: e.target.value } })}>
                    <option value="">{tr`고른다`}</option>
                    {bugRepos.map((r) => (
                      <option key={r.cwd} value={r.repo}>
                        {r.repo}
                      </option>
                    ))}
                  </select>
                </label>
              ))}
              <span>
                <button
                  type="button"
                  tabIndex={-1}
                  className="primary"
                  disabled={!chosen.length || chosen.some((b) => !repoFor(b.key))}
                  onClick={() => {
                    onHandBugs?.(chosen.map((b) => ({ key: b.key, title: b.title, repo: repoFor(b.key)!.repo, cwd: repoFor(b.key)!.cwd })));
                    setBugPick(null);
                  }}
                >
                  {tr`${chosen.length}건 맡기기`}
                </button>
                <button type="button" tabIndex={-1} onClick={() => setBugPick(null)}>
                  {tr`취소`}
                </button>
              </span>
            </div>
          )}
          <button type="button" tabIndex={-1} className={"wk-row" + (i === at ? " on" : "")} onClick={() => pick(i)} onDoubleClick={enterPr}>
            <span className="wk-row-title">
              {t.type && <span className={"wk-type" + (isBug(t) ? " bug" : "")}>{t.type}</span>}
              <em>{t.key}</em> {t.title}
            </span>
            {jobOf(t.key)?.state === "held" && jobOf(t.key)!.why && !works.get(t.key)?.session ? (
              <span className="wk-step r0">
                <b>{tr`맡기지 못했다`}</b> · {jobOf(t.key)!.why}
              </span>
            ) : active(t.key) && (jobOf(t.key)!.state !== "diag" || !works.get(t.key)?.session) ? (
              <span className={"wk-step r" + (jobOf(t.key)!.state === "decide" ? 0 : 1)}>
                <b>{JOB_STEP[jobOf(t.key)!.state]}</b>
              </span>
            ) : works.get(t.key) && (
              <span className={"wk-step r" + works.get(t.key)!.rank}>
                <b>{works.get(t.key)!.step}</b>
                {works.get(t.key)!.detail && ` · ${works.get(t.key)!.detail}`}
                {works.get(t.key)!.sessionName && works.get(t.key)!.rank !== 4 && <i> · {works.get(t.key)!.sessionName}</i>}
              </span>
            )}
            <span className="wk-row-meta">
              {ticketNews[t.key] && (ticketQuiet?.has(t.key) ? <span className="faint">{ticketNews[t.key]} · </span> : <b className="loud">{ticketNews[t.key]} · </b>)}
              {CATEGORY[t.statusCategory] ? `${t.status}` : t.status}
              {t.priority && ` · ${t.priority}`}
              {` · ${t.assignee || tr`담당 없음`}`}
              {t.updated && ` · ${ago(Date.parse(t.updated) / 1000)}`}
            </span>
          </button>
          </Fragment>
        ))}
        {deploysOn && argoHint && <div className="side-none">{argoHint}</div>}
        {deploysOn && deployLogin.map((c) => (
          <div key={c} className="rv-warn" style={{ margin: "4px 8px" }}>
            {tr`Argo CD에 다시 로그인해야 한다. 터미널에서: argocd login ${c} --grpc-web --skip-test-tls (SSO면 --sso, 포트가 없으면 :443)`}
          </div>
        ))}
        {deploysOn && !argoHint && !deploys!.length && !deployLogin.length && <div className="side-none">{tr`이어진 앱이 없다. 앱의 소스나 이미지 이름으로 잇고, 안 되면 ⌘,의 연결에 "레포=앱 이름 패턴"을 적는다`}</div>}
        {deploysOn &&
          deploys!.map((a, i) => (
            <Fragment key={argoId(a)}>
              {(i === 0 || deploys![i - 1].repo !== a.repo) && <div className="wk-sec">{a.repo}</div>}
              <button type="button" tabIndex={-1} className={"wk-row" + (deploy && argoId(a) === argoId(deploy) ? " on" : "")} onClick={() => setDeployPick(argoId(a))}>
                <span className="wk-row-title">
                  <span className={"ci-state s-" + argoTone(a)}>
                    {argoMark(a)} {a.health || "?"}
                  </span>{" "}
                  {a.env} <small style={{ color: "var(--muted)", fontWeight: 400 }}>{a.name}</small>
                </span>
                <span className="wk-row-meta">
                  {deployNews[argoId(a)] && <b className="loud">{deployNews[argoId(a)]} · </b>}
                  {a.sync}
                  {a.syncedAt && ` · ${tr`sync ${ago(Date.parse(a.syncedAt) / 1000)}`}`}
                </span>
              </button>
            </Fragment>
          ))}
        {runsOn && !runs!.length && <div className="side-none">{tr`내가 돌린 실행이 없다`}</div>}
        {runsOn &&
          runs!.map((r) => (
            <button key={r.url} type="button" tabIndex={-1} className={"wk-row" + (r.url === run?.url ? " on" : "")} onClick={() => setRunAt(r.url)}>
              <span className="wk-row-title">
                <span className={"ci-state s-" + r.state}>{ciLabel(r.state)}</span> {r.title || r.name}
              </span>
              <span className="wk-row-meta">
                {runNews[r.url] && <b className="loud">{runNews[r.url]} · </b>}
                {repoName(r.repo)} · {r.name} · {r.branch}
                {(r.at || r.started) && ` · ${ago(Date.parse(r.at || r.started) / 1000)}`}
              </span>
            </button>
          ))}
        {!runsOn && !deploysOn && !tgroup && !rows.length && <div className="side-none">{total ? tr`이 묶음은 비었다` : tr`챙기는 PR이 없다. ⌘,의 연결에서 GitHub를 연결하고 챙길 범위를 고른다`}</div>}
        {rows.map((r, i) => (
          <button key={idOf(r.target)} type="button" tabIndex={-1} className={"wk-row" + (i === at ? " on" : "")} onClick={() => pick(i)} onDoubleClick={enterPr}>
            <span className="wk-row-title">
              <em>{prNo(r.target)}</em> {r.title}
            </span>
            <span className="wk-row-meta">
              {r.news && <b className="loud">{r.news} · </b>}
              {r.status &&
                prParts(r.status).map(([text, loud]) => (
                  <span key={text} className={loud ? "loud" : ""}>
                    {text} ·{" "}
                  </span>
                ))}
              {repoName(r.target.repo)}
              {r.by && ` · ${r.by}`}
              {r.sleeping && ` · ${tr`잠듦`}`}
              {r.at && ` · ${ago(Date.parse(r.at) / 1000)}`}
            </span>
          </button>
        ))}
      </div>
      <div className="wk-main" hidden={!!page}>
        {deploy && deployPane ? (
          deployPane(deploy)
        ) : run && runPane ? (
          runPane(run)
        ) : row ? (
          <PrView key={idOf(row.target)} target={row.target} inline autoFocus={false} onClose={() => box.current?.focus()} />
        ) : ticket && ticketPane ? (
          ticketPane(ticket.key)
        ) : (
          <div className="wk-empty">{tgroup ? tr`왼쪽에서 티켓을 고른다` : tr`왼쪽에서 PR을 고른다`}</div>
        )}
      </div>
      {!page && <Hint
        className="wk-foot"
        text={[
          runsOn || deploysOn ? tr`1–9·Tab 묶음 · ↑↓ 고르기` : tgroup ? tr`1–9·Tab 묶음 · ↑↓ 고르기 · Enter·→ 티켓 화면으로 (Esc로 목록에 돌아옴)` : tr`1–9·Tab 묶음 · ↑↓ 고르기 · Enter·→ PR 화면으로 (Esc로 목록에 돌아옴)`,
          row?.sessionId ? tr`s 세션 열기` : "",
          row?.ask ? tr`⌘Enter 세션에 리뷰 맡기기` : "",
          ticket && works.get(ticket.key)?.session ? tr`s 이어진 세션으로` : "",
          ticket ? tr`⌘Enter 이 티켓으로 시작` : "",
          tr`o 브라우저에서 열기 · r 새로 읽기 · Esc 닫기`,
        ]
          .filter(Boolean)
          .join(" · ")}
      />}
    </div>
  );
}
