import Hint from "./Hint";
import { useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { fold, loadSql, pending } from "./sqlbook";
import { openUrl } from "@tauri-apps/plugin-opener";
import { langOf, paint, parse, Line } from "./CodeReview";
import { md } from "./md";
import { ago, config } from "./model";
import { openPr, prNo, prOf, PrTarget, repoName } from "./pr";
import { firstKey, openTicket } from "./jira";
import { tr } from "./i18n";
import { argoLineFor } from "./argo";

type Who = { login: string };
type Check = { __typename?: string; name?: string; context?: string; status?: string; conclusion?: string; state?: string };
type View = {
  number: number;
  title: string;
  body: string;
  author: Who;
  state: "OPEN" | "CLOSED" | "MERGED";
  isDraft: boolean;
  baseRefName: string;
  headRefName: string;
  headRefOid: string;
  url: string;
  reviewDecision: string;
  statusCheckRollup: Check[];
  additions: number;
  deletions: number;
  changedFiles: number;
  comments: { author: Who; body: string; createdAt: string }[];
  reviews: { author: Who; body: string; submittedAt: string; state: string }[];
  mergeable: string;
  createdAt: string;
};
/** 코드 줄에 단 코멘트 (GitHub REST). line이 없으면 그 뒤로 코드가 바뀌어 지금 diff에 자리가 없는 것이다 */
/** id: GitHub은 숫자, GitLab은 토론 id(글자)다 */
type LineComment = { id: number | string; path: string; line: number | null; side: "LEFT" | "RIGHT"; in_reply_to_id?: number | string | null; user: Who; body: string; created_at: string };
/** 쓰는 중인 것: 코드 줄에 새 코멘트, 또는 스레드에 답글 */
type Draft = { kind: "line"; path: string; line: number; side: "LEFT" | "RIGHT" } | { kind: "reply"; id: number | string };

const STATE: Record<string, string> = { OPEN: tr`열림`, CLOSED: tr`닫힘`, MERGED: tr`머지됨` };
const DECISION: Record<string, string> = { APPROVED: tr`승인됨`, CHANGES_REQUESTED: tr`수정 요청`, REVIEW_REQUIRED: tr`리뷰 필요` };
const REVIEW: Record<string, string> = { APPROVED: tr`승인`, CHANGES_REQUESTED: tr`수정 요청`, COMMENTED: tr`리뷰`, DISMISSED: tr`철회됨` };
const METHODS: [string, string][] = [
  ["squash", tr`스쿼시`],
  ["merge", tr`머지 커밋`],
  ["rebase", tr`리베이스`],
];
const when = (iso: string) => (iso ? ago(Date.parse(iso) / 1000) : "");

/** CI 검사들을 실패·도는 중·통과로 센다. CheckRun은 status/conclusion, 옛 상태 API는 state로 온다 */
/** 검사 하나가 실패했나, 도는 중인가, 통과했나 */
function kindOf(c: Check): "fail" | "run" | "ok" {
  const s = (c.conclusion || c.state || "").toUpperCase();
  if (c.__typename === "CheckRun" ? c.status !== "COMPLETED" : s === "PENDING" || s === "EXPECTED") return "run";
  return ["FAILURE", "ERROR", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED", "STARTUP_FAILURE"].includes(s) ? "fail" : "ok";
}
export function tally(checks: Check[]) {
  const n = { fail: 0, run: 0, ok: 0 };
  for (const c of checks) n[kindOf(c)] += 1;
  return n;
}
/** 실패한 검사들의 이름 */
export const failed = (checks: Check[]) => checks.filter((c) => kindOf(c) === "fail").map((c) => c.name || c.context || "").filter(Boolean);

/** 줄에 붙을 코멘트인가. 오른쪽(바뀐 뒤) 코멘트는 새 줄 번호, 왼쪽(바뀌기 전)은 옛 줄 번호로 맞춘다 */
const onLine = (c: LineComment, l: Line) => (c.side === "LEFT" ? l.kind !== "add" && l.oldNo === c.line : l.kind !== "del" && l.newNo === c.line);

/** 마크다운 글. 안의 링크는 웹뷰가 따라가지 않게 가로채서 PR이면 PR 화면, 아니면 브라우저로 연다 */
function Md({ text }: { text: string }) {
  return (
    <div
      className="pr-text md"
      dangerouslySetInnerHTML={{ __html: md(text) }}
      onClick={(e) => {
        const a = (e.target as HTMLElement).closest("a");
        if (!a) return;
        e.preventDefault();
        const pr = prOf(a.href);
        if (pr) openPr(pr);
        else void openUrl(a.href);
      }}
    />
  );
}

/** inline: 작업 페이지의 오른쪽 칸에 끼워 넣는다(창 전체를 덮지 않는다). autoFocus: 열리자마자 키를 받을지 */
type Props = { target: PrTarget; onClose: () => void; inline?: boolean; autoFocus?: boolean };

/** PR 화면. 변경과 줄 코멘트, CI, 리뷰, 대화를 한 화면에 펴고, 코멘트·답글·리뷰·머지를 여기서 한다 */
export default function PrView({ target, onClose, inline = false, autoFocus = true }: Props) {
  const [view, setView] = useState<View | null>(null);
  const [diff, setDiff] = useState<string | null>(null);
  const [notes, setNotes] = useState<LineComment[]>([]);
  const [error, setError] = useState("");
  const [fileAt, setFileAt] = useState(0);
  const [talk, setTalk] = useState(true); // 오른쪽 대화 칸
  const [loads, setLoads] = useState(0);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [text, setText] = useState(""); // 줄 코멘트·답글에 쓰는 글
  const [say, setSay] = useState(""); // 대화 칸 아래에 쓰는 글 (코멘트·리뷰)
  const [busy, setBusy] = useState(""); // 보내는 중인 것
  const busyRef = useRef("");
  busyRef.current = busy;
  const [merging, setMerging] = useState(false);
  const [closing, setClosing] = useState(false); // 닫기 확인 칸
  const [closeNote, setCloseNote] = useState("");
  const [method, setMethod] = useState("squash");
  const [dropBranch, setDropBranch] = useState(true);
  const box = useRef<HTMLDivElement>(null);
  // 머지 전에 볼 것: 이 레포의 SQL 장부에서 운영에 아직 안 돌린 것 (배포 전에 돌릴 것이 몇 개인지)
  const [sqlWait, setSqlWait] = useState<[number, number]>([0, 0]);
  useEffect(() => {
    void loadSql(target.repo.replace(/^.*\//, "")).then((events) => {
      const wait = pending(fold(events));
      setSqlWait([wait.length, wait.filter((i) => i.phase === "before").length]);
    });
  }, [target.repo]);
  // 떠 있는 창: 제목줄을 끌어 옮긴다. 처음 자리(가운데)에서 얼마나 옮겼는지
  const [pos, setPos] = useState<[number, number]>([0, 0]);
  const drag = (e: React.MouseEvent) => {
    if (inline || e.button !== 0 || (e.target as HTMLElement).closest("button, a, input, textarea, select")) return;
    e.preventDefault();
    const [sx, sy] = [e.clientX - pos[0], e.clientY - pos[1]];
    const move = (m: MouseEvent) => setPos([m.clientX - sx, Math.max(-window.innerHeight * 0.08 + 30, m.clientY - sy)]);
    const up = () => (window.removeEventListener("mousemove", move), window.removeEventListener("mouseup", up));
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  };
  const body = useRef<HTMLDivElement>(null);
  // 작업 페이지에서 목록을 ↑↓로 넘길 때는 포커스를 뺏지 않는다
  useEffect(() => {
    if (autoFocus) box.current?.focus();
  }, [autoFocus]);

  useEffect(() => {
    const args = { repo: target.repo, number: target.number };
    setError("");
    void invoke<string>("pr_view", args).then((t) => setView(JSON.parse(t)), (e) => setError(String(e)));
    void invoke<string>("pr_diff", args).then(setDiff, (e) => setError(String(e)));
    void invoke<string>("pr_comments", args).then((t) => setNotes(JSON.parse(t)), () => setNotes([]));
  }, [target.repo, target.number, loads]);

  // 열어 둔 동안 설정한 주기로 새로 읽어 남이 단 코멘트와 CI를 들인다. 창을 안 보고 있거나 보내는 중이면 건너뛴다
  useEffect(() => {
    const every = config.prViewRefreshSec;
    if (!every) return;
    const timer = setInterval(() => {
      if (document.hasFocus() && !busyRef.current) setLoads((n) => n + 1);
    }, every * 1000);
    return () => clearInterval(timer);
  }, []);

  const files = useMemo(() => (diff ? parse(diff) : []), [diff]);
  const file = files[Math.min(fileAt, files.length - 1)];
  const lang = file ? langOf(file.path) : undefined;
  // 답글은 첫 코멘트 아래에 모은다
  const roots = notes.filter((c) => !c.in_reply_to_id);
  const replies = (id: number | string) => notes.filter((c) => c.in_reply_to_id === id);
  const count = (path: string) => notes.filter((c) => c.path === path).length;
  useEffect(() => {
    body.current?.scrollTo({ top: 0 });
  }, [file?.path]);

  /** GitHub에 보낸다. 끝나면 새로 읽고, 실패하면 위에 까닭을 띄운다 */
  const send = async (label: string, cmd: string, args: Record<string, unknown>) => {
    setBusy(label);
    setError("");
    try {
      await invoke(cmd, { repo: target.repo, number: target.number, ...args });
      setLoads((n) => n + 1);
      return true;
    } catch (e) {
      setError(tr`${label} 실패: ${String(e)}`);
      return false;
    } finally {
      setBusy("");
    }
  };
  const sendDraft = async () => {
    if (!draft || !text.trim() || busy) return;
    const ok =
      draft.kind === "line"
        ? await send(tr`줄 코멘트`, "pr_line_comment", { commit: view?.headRefOid ?? "", path: draft.path, line: draft.line, side: draft.side, body: text })
        : await send(tr`답글`, "pr_reply", { id: String(draft.id), body: text });
    if (ok) (setDraft(null), setText(""), box.current?.focus());
  };
  const review = async (kind: "comment" | "approve" | "request-changes") => {
    if (busy) return;
    const ok = kind === "comment" ? await send(tr`코멘트`, "pr_comment", { body: say }) : await send(kind === "approve" ? tr`승인` : tr`수정 요청`, "pr_review", { kind, body: say });
    if (ok) setSay("");
  };
  const merge = async () => {
    if (await send(tr`머지`, "pr_merge", { method, deleteBranch: dropBranch })) setMerging(false);
  };
  const close = async () => {
    if (await send(tr`닫기`, "pr_close", { comment: closeNote, deleteBranch: dropBranch })) (setClosing(false), setCloseNote(""));
  };
  const reopen = () => void send(tr`다시 열기`, "pr_reopen", { comment: "" });

  const checks = view ? tally(view.statusCheckRollup ?? []) : null;
  // PR을 올린 사람이 아닌 이들이 남긴 말. 세션에 넘길 때 한 줄씩 적는다
  const mine = view?.author.login;
  const short = (text: string) => text.replace(/\s+/g, " ").trim().slice(0, 400);
  const asked = view
    ? [
        ...notes.filter((c) => c.user.login !== mine && c.body.trim()).map((c) => `${c.path}${c.line ? ":" + c.line : ""} (${c.user.login}): ${short(c.body)}`),
        ...view.reviews.filter((r) => r.author.login !== mine && r.body.trim()).map((r) => `(${r.author.login}, ${REVIEW[r.state] ?? r.state}): ${short(r.body)}`),
        ...view.comments.filter((c) => c.author.login !== mine && c.body.trim()).map((c) => `(${c.author.login}): ${short(c.body)}`),
      ]
    : [];
  /** 이 PR을 올린 세션에게 말을 넘긴다. 어느 세션인지는 App이 안다 */
  const hand = (text: string) => window.dispatchEvent(new CustomEvent("julgi:fixpr", { detail: { ...target, text } }));
  // 대화: 본문이 먼저, 그다음 코멘트와 리뷰를 시간 순으로. 글 없는 "리뷰"(줄 코멘트만 단 것)는 뺀다
  const talkItems = view
    ? [
        { who: view.author.login, at: view.createdAt, kind: tr`본문`, text: view.body },
        ...[
          ...view.comments.map((c) => ({ who: c.author.login, at: c.createdAt, kind: tr`코멘트`, text: c.body })),
          ...view.reviews.filter((r) => r.body || r.state !== "COMMENTED").map((r) => ({ who: r.author.login, at: r.submittedAt, kind: REVIEW[r.state] ?? r.state, text: r.body })),
        ].sort((a, b) => Date.parse(a.at) - Date.parse(b.at)),
      ]
    : [];

  const onKey = (e: React.KeyboardEvent) => {
    // 글을 쓰는 중에는 글자 키를 가로채지 않는다
    if (e.target instanceof HTMLTextAreaElement || (e.target instanceof HTMLInputElement && e.target.type === "text")) {
      if (e.key === "Escape") (setDraft(null), setClosing(false), box.current?.focus());
      else return;
    } else if (e.key === "Escape") {
      if (merging || closing) (setMerging(false), setClosing(false));
      else onClose();
    } else if ((e.key === "ArrowDown" || e.key === "j") && files.length) setFileAt((fileAt + 1) % files.length);
    else if ((e.key === "ArrowUp" || e.key === "k") && files.length) setFileAt((fileAt - 1 + files.length) % files.length);
    else if (e.key === "h") setTalk(!talk);
    else if (e.key === "o" && view) void openUrl(view.url);
    else if (e.key === "r") setLoads(loads + 1);
    else if (e.key === "m" && view?.state === "OPEN") setMerging(true);
    else return;
    e.preventDefault();
    e.stopPropagation();
  };

  const editor = (placeholder: string) => (
    <div className="pr-draft">
      <textarea
        autoFocus
        rows={3}
        value={text}
        placeholder={placeholder}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing) (e.preventDefault(), void sendDraft());
        }}
      />
      <div className="pr-acts">
        <button type="button" tabIndex={-1} className="primary" disabled={!text.trim() || !!busy} onClick={() => void sendDraft()}>
          {busy ? tr`${busy} 보내는 중` : tr`올리기 ⌘Enter`}
        </button>
        <button type="button" tabIndex={-1} onClick={() => (setDraft(null), box.current?.focus())}>
          {tr`그만`}
        </button>
      </div>
    </div>
  );

  const thread = (c: LineComment) => (
    <div key={c.id} className="pr-thread">
      {[c, ...replies(c.id)].map((x) => (
        <div key={x.id} className="pr-note">
          <b>{x.user.login}</b> <small>{when(x.created_at)}</small>
          <Md text={x.body} />
        </div>
      ))}
      {draft?.kind === "reply" && draft.id === c.id ? (
        editor(tr`답글. ⌘Enter로 올린다 · Esc 그만`)
      ) : (
        <button type="button" tabIndex={-1} className="pr-reply" onClick={() => (setDraft({ kind: "reply", id: c.id }), setText(""))}>
          {tr`답글`}
        </button>
      )}
    </div>
  );

  return (
    <div className={inline ? "pr-inline" : "pr-wrap"} style={inline ? undefined : { transform: `translate(${pos[0]}px, ${pos[1]}px)` }}>
      <div className="rv pr" ref={box} tabIndex={-1} onKeyDown={onKey}>
        <div className="rv-top pr-top">
          <div className="pr-title" onMouseDown={drag} title={inline ? undefined : tr`끌어서 옮긴다. 오른쪽 아래 귀퉁이로 크기를 바꾼다`}>
            <span className="pr-no">
              {repoName(target.repo)} {prNo(target)}
            </span>
            <b>{view?.title ?? (error ? "" : tr`읽는 중`)}</b>
          </div>
          {error && <div className="pr-error">{/auth|login|401/i.test(error) ? tr`GitHub에 연결돼 있지 않다. ⌘,의 연결에서 연결한다.` : error}</div>}
          {view && (
            <div className="rv-git">
              <span className={"pr-state s-" + (view.isDraft ? "draft" : view.state.toLowerCase())}>{view.isDraft ? tr`초안` : STATE[view.state]}</span>
              <span>{view.author.login}</span>
              <span>
                <b>{view.baseRefName}</b> ← <b className="off">{view.headRefName}</b>
              </span>
              {/* 이 레포에 이어진 Argo CD 앱이 있으면 배포 상태를 한 줄로 */}
              {argoLineFor(target.repo) && <span title={tr`이 레포에 이어진 Argo CD 앱의 상태`}>{tr`배포`} {argoLineFor(target.repo)}</span>}
              <span className="delta">
                {tr`파일 ${view.changedFiles}`} <b>+{view.additions}</b> <i>−{view.deletions}</i>
              </span>
              {checks && checks.fail + checks.run + checks.ok > 0 && (
                <span className={checks.fail ? "pr-bad" : checks.run ? "pr-run" : "pr-ok"}>
                  {checks.fail ? tr`CI 실패 ${checks.fail}` : checks.run ? tr`CI 도는 중 ${checks.run}` : tr`CI 통과`}
                  {checks.fail + checks.run > 0 && ` / ${checks.fail + checks.run + checks.ok}`}
                </span>
              )}
              {/* 실패한 검사를 이 PR을 올린 세션에 넘긴다. 어느 검사인지는 올리면 보인다 */}
              {checks && checks.fail > 0 && view.state === "OPEN" && (
                <button type="button" tabIndex={-1} className="rv-hand2" title={failed(view.statusCheckRollup ?? []).join("\n")} onClick={() => hand(tr`PR #${target.number}의 CI 검사가 실패했다: ${failed(view.statusCheckRollup ?? []).join(", ") || "?"}. 실패한 검사의 로그를 보고 원인을 고친 뒤 다시 올려 줘.`)}>
                  {tr`실패한 검사를 세션에 넘기기`}
                </button>
              )}
              {/* 남이 단 리뷰 의견(줄 코멘트, 수정 요청, 코멘트)을 모아 세션에 넘긴다 */}
              {asked.length > 0 && view.state === "OPEN" && (
                <button type="button" tabIndex={-1} className="rv-hand2" title={asked.join("\n")} onClick={() => hand(tr`PR #${target.number}에 리뷰 의견이 달렸다. 하나씩 보고 맞으면 고쳐서 다시 올리고, 아니라고 보면 왜 그런지 내가 답할 말을 알려 줘.` + "\n\n" + asked.map((a) => "- " + a).join("\n"))}>
                  {tr`리뷰 의견 ${asked.length}개를 세션에 넘기기`}
                </button>
              )}
              {view.reviewDecision && <span className={view.reviewDecision === "APPROVED" ? "pr-ok" : view.reviewDecision === "CHANGES_REQUESTED" ? "pr-bad" : ""}>{DECISION[view.reviewDecision] ?? view.reviewDecision}</span>}
              {notes.length > 0 && <span>{tr`줄 코멘트 ${notes.length}`}</span>}
              {(() => {
                // PR 제목이나 브랜치에 티켓 키가 있으면 그 티켓으로 가는 칩
                const key = firstKey(`${view.title} ${view.headRefName}`);
                return key ? (
                  <button type="button" tabIndex={-1} onClick={() => openTicket(key)} title={tr`티켓 화면 열기`}>
                    {key}
                  </button>
                ) : null;
              })()}
              {busy && <span className="pr-run">{tr`${busy} 보내는 중`}</span>}
              {view.state === "OPEN" && (
                <button type="button" tabIndex={-1} className="pr-merge-btn" onClick={() => (setMerging(!merging), setClosing(false))}>
                  {tr`머지…`}
                </button>
              )}
              {view.state === "OPEN" && (
                <button type="button" tabIndex={-1} className="pr-close-btn" onClick={() => (setClosing(!closing), setMerging(false))}>
                  {tr`닫기…`}
                </button>
              )}
              {view.state === "CLOSED" && (
                <button type="button" tabIndex={-1} disabled={!!busy} onClick={reopen}>
                  {tr`다시 열기`}
                </button>
              )}
              <button type="button" tabIndex={-1} onClick={() => void openUrl(view.url)}>
                {tr`웹에서 열기`}
              </button>
            </div>
          )}
          {closing && view && (
            <div className="pr-merge">
              <span className="sub">{tr`머지하지 않고 닫는다`}</span>
              <input className="pr-close-note" value={closeNote} placeholder={tr`닫으며 남길 코멘트 (선택)`} onChange={(e) => setCloseNote(e.target.value)} />
              <label>
                <input type="checkbox" checked={dropBranch} onChange={(e) => setDropBranch(e.target.checked)} /> {tr`${view.headRefName} 지우기`}
              </label>
              <button type="button" tabIndex={-1} className="danger" disabled={!!busy} onClick={() => void close()}>
                {tr`PR 닫기`}
              </button>
              <button type="button" tabIndex={-1} onClick={() => setClosing(false)}>
                {tr`그만`}
              </button>
            </div>
          )}
          {merging && view && (
            <div className="pr-merge">
              {view.mergeable === "CONFLICTING" && <b className="pr-bad">{tr`충돌이 있어 머지할 수 없다. 브랜치를 먼저 맞춘다.`}</b>}
              {checks && checks.fail > 0 && <b className="pr-bad">{tr`CI가 ${checks.fail}개 실패한 상태다.`}</b>}
              {sqlWait[0] > 0 && (
                <b className="pr-bad">
                  {sqlWait[1] ? tr`운영에 안 돌린 SQL ${sqlWait[0]}개, 그중 배포 전에 돌릴 것 ${sqlWait[1]}개.` : tr`운영에 안 돌린 SQL ${sqlWait[0]}개가 장부에 있다.`}{" "}
                  <a className="link" onClick={() => window.dispatchEvent(new CustomEvent<string>("julgi:sql", { detail: target.repo.replace(/^.*\//, "") }))}>
                    {tr`장부 보기`}
                  </a>
                </b>
              )}
              <span className="set-seg">
                {METHODS.map(([value, label]) => (
                  <button key={value} type="button" tabIndex={-1} className={method === value ? "yes" : ""} onClick={() => setMethod(value)}>
                    {label}
                  </button>
                ))}
              </span>
              <label>
                <input type="checkbox" checked={dropBranch} onChange={(e) => setDropBranch(e.target.checked)} /> {tr`머지 뒤 ${view.headRefName} 지우기`}
              </label>
              <button type="button" tabIndex={-1} className="primary" disabled={!!busy || view.mergeable === "CONFLICTING"} onClick={() => void merge()}>
                {tr`${view.baseRefName}에 머지하기`}
              </button>
              <button type="button" tabIndex={-1} onClick={() => setMerging(false)}>
                {tr`그만`}
              </button>
            </div>
          )}
        </div>
        <div className={"rv-main pr-main" + (talk ? "" : " no-talk")}>
          <div className="rv-files">
            {diff === null && !error && <div className="side-none">{tr`읽는 중`}</div>}
            {files.map((f, i) => (
              <button key={f.path} type="button" tabIndex={-1} className={"rv-file" + (i === fileAt ? " on" : "")} onClick={() => setFileAt(i)} title={f.path}>
                <span className="rv-name">
                  {f.path.split("/").pop()}
                  <small>{f.path.split("/").slice(0, -1).join("/")}</small>
                </span>
                <span className="delta">
                  {count(f.path) > 0 && <em className="pr-count">💬 {count(f.path)} </em>}
                  {f.note && <em>{f.note} </em>}
                  <b>+{f.adds}</b> <i>−{f.dels}</i>
                </span>
              </button>
            ))}
          </div>
          <div className="rv-code" ref={body}>
            {file && (
              <>
                <div className="rv-path">
                  <span>
                    {file.path}
                    {file.note && <em> · {file.note}</em>}
                  </span>
                </div>
                {/* 그 뒤로 코드가 바뀌어 지금 diff에 자리가 없는 코멘트는 파일 맨 위에 모은다 */}
                {roots.filter((c) => c.path === file.path && c.line == null).length > 0 && (
                  <div className="pr-outdated">
                    <small>{tr`지난 변경에 단 코멘트`}</small>
                    {roots.filter((c) => c.path === file.path && c.line == null).map(thread)}
                  </div>
                )}
                {file.hunks.map((h, hi) => (
                  <div key={hi} className="rv-hunk">
                    {h.head && <div className="rv-head">{h.head}</div>}
                    {h.lines.map((l, li) => {
                      const html = paint(l.text, lang);
                      const here = roots.filter((c) => c.path === file.path && c.line != null && onLine(c, l));
                      // 지운 줄은 바뀌기 전(LEFT) 줄 번호로, 나머지는 바뀐 뒤(RIGHT) 줄 번호로 코멘트를 단다
                      const side = l.kind === "del" ? "LEFT" : "RIGHT";
                      const no = (l.kind === "del" ? l.oldNo : l.newNo) ?? 0;
                      const open = draft?.kind === "line" && draft.path === file.path && draft.line === no && draft.side === side;
                      return (
                        <div key={li}>
                          <div
                            className={"rv-line " + l.kind + (open ? " open" : "")}
                            title={tr`눌러서 이 줄에 코멘트 달기`}
                            onClick={() => view?.state === "OPEN" && (setDraft({ kind: "line", path: file.path, line: no, side }), setText(""))}
                          >
                            <span className="no">{l.oldNo ?? ""}</span>
                            <span className="no">{l.newNo ?? ""}</span>
                            <span className="sign">{l.kind === "add" ? "+" : l.kind === "del" ? "−" : " "}</span>
                            {html !== undefined ? <code dangerouslySetInnerHTML={{ __html: html || " " }} /> : <code>{l.text || " "}</code>}
                          </div>
                          {here.map(thread)}
                          {open && <div className="pr-thread">{editor(tr`${file.path}:${no}에 코멘트. ⌘Enter로 올린다 · Esc 그만`)}</div>}
                        </div>
                      );
                    })}
                  </div>
                ))}
              </>
            )}
          </div>
          {talk && (
            <div className="rv-hist pr-talk">
              <div className="rv-hist-head">{tr`대화`}</div>
              {talkItems.map((t, i) => (
                <div key={i} className="pr-item">
                  <div>
                    <b>{t.who}</b> <em>{t.kind}</em> <small>{when(t.at)}</small>
                  </div>
                  {t.text ? <Md text={t.text} /> : <div className="pr-text muted">{tr`(글 없음)`}</div>}
                </div>
              ))}
              {view && (
                <div className="pr-say">
                  <textarea
                    rows={3}
                    value={say}
                    placeholder={tr`코멘트나 리뷰에 붙일 말 · ⌘Enter 코멘트`}
                    onChange={(e) => setSay(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing && say.trim()) (e.preventDefault(), void review("comment"));
                    }}
                  />
                  <div className="pr-acts">
                    <button type="button" tabIndex={-1} disabled={!say.trim() || !!busy} onClick={() => void review("comment")}>
                      {tr`코멘트`}
                    </button>
                    {view.state === "OPEN" && (
                      <>
                        <button type="button" tabIndex={-1} className="ok" disabled={!!busy} onClick={() => void review("approve")} title={tr`글이 있으면 승인과 함께 붙는다`}>
                          {tr`승인`}
                        </button>
                        <button type="button" tabIndex={-1} className="bad" disabled={!say.trim() || !!busy} onClick={() => void review("request-changes")} title={tr`무엇을 고쳐야 하는지 글로 쓴다`}>
                          {tr`수정 요청`}
                        </button>
                      </>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
        <Hint text={tr`↑↓ 파일 · 줄을 누르면 코멘트 · h 대화 · m 머지 · o 웹에서 열기 · r 새로 읽기 · Esc`} />
      </div>
    </div>
  );
}
