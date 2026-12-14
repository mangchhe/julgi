import hljs from "highlight.js/lib/core";
import sqlLang from "highlight.js/lib/languages/sql";
import { useEffect, useMemo, useRef, useState } from "react";
import { tr } from "./i18n";
import { ago } from "./model";
import { SqlEvent, SqlItem, SqlPhase, drafts, explain, isProd, newId, pending, requestText, todoFor } from "./sqlbook";

hljs.registerLanguage("sql", sqlLang);

/** 레포 자리에 이 값이면 장부가 있는 모든 레포를 한 화면에 모은다 */
export const ALL_REPOS = "*";
export type SqlRow = SqlItem & { repo: string };
/** 거르기: all 전체, draft 확인 전, env:<이름> 그 환경에 안 돌린 것 */
export type SqlFilter = "all" | "draft" | `env:${string}`;

type Props = {
  /** 장부가 있는 레포들 */
  repos: string[];
  /** 옮길 수 있는 레포: 장부가 있거나 열린 세션이 있는 레포 */
  targets: string[];
  repo: string;
  onRepo: (repo: string) => void;
  /** 보는 레포의 것(모든 레포면 전부). 줄마다 어느 레포 것인지 붙어 있다 */
  items: SqlRow[];
  /** 칸으로 보일 환경들, 돌릴 차례대로 */
  envs: string[];
  filter: SqlFilter;
  onFilter: (f: SqlFilter) => void;
  /** 장부에 사건을 남긴다. Julgi는 SQL을 실행하지 않는다. 기록만 한다 */
  onEvent: (e: SqlEvent, repo: string) => void;
  /** 담은 세션으로 간다 */
  onSession: (sessionId: string) => void;
  nameOf: (sessionId: string) => string;
  onCopy: (text: string, what: string) => void;
  /** Esc: 작업 페이지를 닫는다 */
  onClose: () => void;
  /** 담은 세션의 티켓 키(있으면). 티켓별로 묶는 데 쓴다 */
  ticketOf: (sessionId: string) => string | undefined;
  onTicket: (key: string) => void;
};

/**
 * SQL 장부 화면 (⌘U → CI·배포 → SQL). 레포마다 버전별로, 환경마다 돌렸는지 보고 표시한다.
 * 환경 칸을 누르면 "그 환경에 돌렸다"를 적는다(한 번 더 눌러 확인). ✓를 다시 누르면 되돌린다.
 * 확인 전(답에서 저절로 주운 것)은 맞다/버림으로 정리하고, 환경마다 안 돌린 것을 차례대로 한 덩어리로 복사한다
 */
export default function SqlView({ repos, targets, repo, onRepo, items, envs, filter, onFilter, onEvent, onSession, nameOf, onCopy, ticketOf, onTicket, onClose }: Props) {
  // 묶는 기준: 버전(릴리스) 또는 티켓. 티켓별로 보면 요청할 때 그 티켓의 SQL을 한 번에 복사한다
  // 모든 레포를 볼 때는 레포별로 묶는 것이 기본이다. 한 레포만 볼 때 레포별은 버전별과 같다
  const all = repo === ALL_REPOS;
  const [byPick, setBy] = useState<"ver" | "ticket" | "repo">(() => (localStorage.getItem("julgi.sqlBy") as "ver" | "ticket" | "repo" | null) ?? "repo");
  const by = byPick === "repo" && !all ? "ver" : byPick;
  const pickBy = (v: "ver" | "ticket" | "repo") => (localStorage.setItem("julgi.sqlBy", v), setBy(v));
  const uid = (i: SqlRow) => `${i.repo}/${i.id}`;
  // 복사할 때 한 레포만 보고 있으면 줄 주석에 레포를 적지 않는다
  const forCopy = (list: SqlRow[]) => (all && by !== "repo" ? list : list.map(({ repo: _, ...x }) => x));
  const [showDropped, setShowDropped] = useState(false);
  const [openId, setOpenId] = useState("");
  // 환경 칸 두 번 누르기: 처음 누른 칸을 기억한다. 3초 지나면 잊는다
  const [arm, setArm] = useState("");
  useEffect(() => {
    if (!arm) return;
    const t = setTimeout(() => setArm(""), 3000);
    return () => clearTimeout(t);
  }, [arm]);
  const [cutVer, setCutVer] = useState("");
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState<{ note: string; phase: SqlPhase; sql: string }>({ note: "", phase: "before", sql: "" });
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => void box.current?.focus(), []);

  const live = items.filter((i) => showDropped || !i.dropped);
  const prodEnv = envs.find(isProd);
  const shown = live.filter((i) => (filter === "all" ? true : filter === "draft" ? i.draft && !i.dropped : !i.dropped && !i.draft && !i.applied[filter.slice(4)]));
  const NONE = tr`티켓 없음`;
  const groupOf = (i: SqlRow) => (by === "repo" ? i.repo : by === "ver" ? (all ? `${i.repo} · ${i.ver}` : i.ver) : ((i.by && ticketOf(i.by)) ?? NONE));
  // 버전: next가 맨 위, 그다음 최근 버전. 티켓: 최근에 담은 것이 있는 티켓부터, 티켓 없음은 맨 끝
  const latest = (g: string) => Math.max(...shown.filter((i) => groupOf(i) === g).map((i) => i.at));
  const vers = [...new Set(shown.map(groupOf))].sort((a, b) =>
    by === "repo"
      ? a.localeCompare(b)
      : by === "ver"
        ? (() => {
            // 레포 안에서 next가 맨 위, 그다음 최근 버전
            const [ra, va] = all ? a.split(" · ") : ["", a];
            const [rb, vb] = all ? b.split(" · ") : ["", b];
            return ra.localeCompare(rb) || (va === "next" ? -1 : vb === "next" ? 1 : vb.localeCompare(va, undefined, { numeric: true }));
          })()
        : a === NONE ? 1 : b === NONE ? -1 : latest(b) - latest(a),
  );
  const wait = pending(items);
  const toConfirm = drafts(items);
  const nextCount = items.filter((i) => i.ver === "next" && !i.dropped).length;

  /** 복사 머리의 제목: 레포(한 레포만 볼 때) · 묶음 · 환경 */
  const titleOf = (g: string) => [all || by === "repo" ? "" : repo, g, filter.startsWith("env:") ? tr`${filter.slice(4)}에 돌릴 것` : ""].filter(Boolean).join(" · ");
  const cell = (i: SqlRow, env: string) => {
    const id = `${uid(i)}@${env}`;
    const at = i.applied[env];
    const armed = arm === id;
    const click = () => {
      if (!armed) return setArm(id);
      setArm("");
      onEvent(at ? { op: "unmark", at: Date.now(), id: i.id, env } : { op: "mark", at: Date.now(), id: i.id, env }, i.repo);
    };
    return (
      <button
        key={env}
        type="button"
        tabIndex={-1}
        className={"sq-env" + (at ? " done" : "") + (armed ? " armed" : "") + (isProd(env) ? " prod" : "")}
        disabled={i.dropped}
        onClick={(e) => (e.stopPropagation(), click())}
        title={at ? tr`${env}에 ${new Date(at).toLocaleString()} 적용 · 다시 눌러 되돌린다` : tr`${env}에 돌렸으면 누른다(한 번 더 눌러 확인)`}
      >
        {armed ? (at ? tr`되돌릴까?` : tr`적용했다?`) : at ? `✓ ${ago(at / 1000).replace(/ 전$| ago$/, "")}` : "·"}
      </button>
    );
  };

  return (
    <div
      className="sq in"
      ref={box}
      tabIndex={-1}
      style={{ ["--envs" as string]: envs.length }}
      onKeyDown={(e) => {
        // 입력 칸(버전 이름, SQL 붙여 넣기, 레포 고르기)의 Esc는 칸만 빠져나온다. 한 번 더 누르면 닫는다 (Board와 같다)
        if (e.key !== "Escape" || e.nativeEvent.isComposing) return;
        e.preventDefault();
        if ((e.target as Element).closest("input, textarea, select")) box.current?.focus();
        else onClose();
      }}
    >
      <div className="sq-head">
        <select value={repo} onChange={(e) => onRepo(e.target.value)} title={tr`장부가 있는 레포`}>
          {repos.length > 1 && <option value={ALL_REPOS}>{tr`모든 레포 (${repos.length})`}</option>}
          {repos.map((r) => (
            <option key={r} value={r}>
              {r}
            </option>
          ))}
        </select>
        <span className="sq-sum">
          {prodEnv ?? tr`운영`} {tr`미적용`} <b className={wait.length ? "loud" : ""}>{wait.length}</b>
          {tr` (배포 전 ${wait.filter((i) => i.phase === "before").length})`} · {tr`확인 전`} <b className={toConfirm.length ? "loud" : ""}>{toConfirm.length}</b>
        </span>
        {all ? (
          <small className="sq-acts">{tr`레포를 하나 고르면 SQL을 넣거나 next를 자른다`}</small>
        ) : (
        <span className="sq-acts">
          <button type="button" tabIndex={-1} onClick={() => setAdding((v) => !v)}>
            {tr`+ SQL 추가`}
          </button>
          <input value={cutVer} placeholder={tr`버전 이름`} onChange={(e) => setCutVer(e.target.value)} onKeyDown={(e) => e.key === "Enter" && cutVer.trim() && nextCount && (onEvent({ op: "cut", at: Date.now(), ver: cutVer.trim() }, repo), setCutVer(""))} />
          <button type="button" tabIndex={-1} disabled={!cutVer.trim() || !nextCount} onClick={() => (onEvent({ op: "cut", at: Date.now(), ver: cutVer.trim() }, repo), setCutVer(""))} title={tr`next에 모인 ${nextCount}개를 이 버전으로 묶는다`}>
            {tr`next 자르기`}
          </button>
        </span>
        )}
      </div>
      <div className="sq-filters">
        {(["all", "draft", ...envs.map((e) => `env:${e}` as const)] as SqlFilter[]).map((f) => (
          <button key={f} type="button" tabIndex={-1} className={"wk-chip" + (filter === f ? " on" : "")} onClick={() => onFilter(f)}>
            {f === "all" ? tr`전체` : f === "draft" ? tr`확인 전` : tr`${f.slice(4)} 미적용`}
            <b>{f === "all" ? "" : f === "draft" ? toConfirm.length || "" : todoFor(items, f.slice(4)).length || ""}</b>
          </button>
        ))}
        <span className="set-seg sq-by">
          {all && (
            <button type="button" tabIndex={-1} className={by === "repo" ? "on" : ""} onClick={() => pickBy("repo")}>
              {tr`레포별`}
            </button>
          )}
          <button type="button" tabIndex={-1} className={by === "ver" ? "on" : ""} onClick={() => pickBy("ver")}>
            {tr`버전별`}
          </button>
          <button type="button" tabIndex={-1} className={by === "ticket" ? "on" : ""} onClick={() => pickBy("ticket")}>
            {tr`티켓별`}
          </button>
        </span>
        <label className="sq-dropped">
          <input type="checkbox" checked={showDropped} onChange={(e) => setShowDropped(e.target.checked)} /> {tr`버림 포함`}
        </label>
        {/* 지금 보이는 것 전부(확인 전·버린 것 빼고)를 묶음마다 머리를 달아 한 덩어리로. 환경 미적용 거르기면 그 환경에 돌릴 것만 */}
        {shown.some((i) => !i.draft && !i.dropped) && (
          <button type="button" tabIndex={-1} className="sq-bundle" onClick={() => onCopy(vers.map((g) => requestText(titleOf(g), forCopy(shown.filter((i) => groupOf(i) === g)))).filter((t) => t.includes("\n")).join("\n\n\n"), tr`보이는 SQL ${shown.filter((i) => !i.draft && !i.dropped).length}개`)}>
            {filter.startsWith("env:") ? tr`${filter.slice(4)}에 돌릴 것 전부 복사` : tr`보이는 것 전부 복사`}
          </button>
        )}
      </div>
      {adding && (
        <div className="sq-add">
          <input value={draft.note} placeholder={tr`무엇을 왜 (한 줄)`} onChange={(e) => setDraft({ ...draft, note: e.target.value })} />
          <select value={draft.phase} onChange={(e) => setDraft({ ...draft, phase: e.target.value as SqlPhase })}>
            <option value="before">{tr`배포 전`}</option>
            <option value="after">{tr`배포 후`}</option>
            <option value="">{tr`시점 없음`}</option>
          </select>
          <textarea rows={5} value={draft.sql} placeholder="ALTER TABLE …;" onChange={(e) => setDraft({ ...draft, sql: e.target.value })} />
          <button
            type="button"
            className="primary"
            disabled={!draft.sql.trim()}
            onClick={() => {
              onEvent({ op: "add", at: Date.now(), id: newId(), sql: draft.sql.trim(), note: draft.note.trim(), phase: draft.phase }, repo);
              setDraft({ note: "", phase: "before", sql: "" });
              setAdding(false);
            }}
          >
            {tr`next에 담기`}
          </button>
        </div>
      )}
      <div className="sq-list">
        <div className="sq-row sq-cols">
          <span>{tr`내용`}</span>
          <span />
          {envs.map((e) => (
            <span key={e} className="sq-envname">
              {e}
            </span>
          ))}
          <span />
        </div>
        {!shown.length && <div className="wk-empty">{items.length ? tr`이 거르기에 맞는 SQL이 없다` : tr`이 레포의 장부가 비어 있다. 세션이 julgi sql add로 담거나, 위의 + SQL 추가로 넣는다`}</div>}
        {vers.map((ver) => (
          <details key={by + ver} className="sq-ver" open={by === "repo" || (by === "ticket" ? ver !== NONE || vers.length === 1 : ver.endsWith("next") || vers.length === 1)}>
            <summary>
              {by === "ticket" && ver !== NONE ? (
                <a onClick={(e) => (e.preventDefault(), onTicket(ver))} title={tr`티켓 화면으로`}>
                  {ver}
                </a>
              ) : ver === "next" ? (
                tr`next (다음 릴리스)`
              ) : (
                ver
              )}{" "}
              <small>{shown.filter((i) => groupOf(i) === ver).length}</small>
              {/* 요청용 복사: 이 묶음에서 지금 보이는 것(확인 전·버린 것 빼고)을 돌릴 차례대로 한 덩어리로 */}
              {shown.some((i) => groupOf(i) === ver && !i.draft && !i.dropped) && (
                <button
                  type="button"
                  tabIndex={-1}
                  className="sq-copyall"
                  onClick={(e) => {
                    e.preventDefault();
                    const list = shown.filter((i) => groupOf(i) === ver);
                    onCopy(requestText(titleOf(ver), forCopy(list)), tr`${ver}의 SQL ${list.filter((i) => !i.draft && !i.dropped).length}개`);
                  }}
                >
                  {tr`요청용 복사`}
                </button>
              )}
            </summary>
            {shown
              .filter((i) => groupOf(i) === ver)
              .map((i) => (
                <div key={uid(i)} className={"sq-item" + (i.dropped ? " dropped" : "") + (openId === uid(i) ? " open" : "")}>
                  <div className="sq-row" onClick={() => setOpenId(openId === uid(i) ? "" : uid(i))}>
                    <span className="sq-note">
                      {i.draft && (i.ran ? <em className="sq-draft ran" title={tr`세션이 도구로 실행했는데 julgi sql add로 담지 않은 것`}>{tr`실행됨 · 장부에 없었음`}</em> : <em className="sq-draft">{tr`확인 전`}</em>)}
                      {i.note || i.sql.split("\n").find((l) => l.trim() && !l.trim().startsWith("--")) || i.sql}
                      {/* 문장마다 어느 표에 무엇을 하는지. 되돌리기 어려운 것은 붉게 */}
                      <span className="sq-acts-line">
                        {explain(i.sql).map((a, n) => (
                          <span key={n} className={"sq-act " + a.kind}>
                            {a.table && <b>{a.table}</b>}
                            {a.what}
                          </span>
                        ))}
                      </span>
                      <small>
                        {by === "ver" && i.by && ticketOf(i.by) && (
                          <a onClick={(e) => (e.stopPropagation(), onTicket(ticketOf(i.by!)!))}>
                            {ticketOf(i.by)}
                            {" · "}
                          </a>
                        )}
                        {all && by !== "repo" && <b className="sq-repo">{i.repo} · </b>}
                        {i.id}
                        {i.by && (
                          <a onClick={(e) => (e.stopPropagation(), onSession(i.by!))} title={tr`담은 세션으로 간다`}>
                            {" · "}
                            {nameOf(i.by).slice(0, 30)}
                          </a>
                        )}
                        {" · "}
                        {ago(i.at / 1000)}
                      </small>
                    </span>
                    <span>{i.phase && <em className={"sq-phase " + i.phase}>{i.phase === "before" ? tr`배포 전` : tr`배포 후`}</em>}</span>
                    {envs.map((e) => cell(i, e))}
                    <span className="sq-side">
                      {i.draft && !i.dropped && (
                        <>
                          <button type="button" tabIndex={-1} onClick={(e) => (e.stopPropagation(), onEvent({ op: "ok", at: Date.now(), id: i.id }, i.repo))}>
                            {tr`맞다`}
                          </button>
                          <button type="button" tabIndex={-1} onClick={(e) => (e.stopPropagation(), onEvent({ op: "drop", at: Date.now(), id: i.id }, i.repo))}>
                            {tr`버림`}
                          </button>
                          {/* 세션의 작업 폴더와 SQL을 돌린 레포가 다를 때: 다른 레포 장부로 옮긴다(거기에 담고 여기서는 버림) */}
                          {targets.some((r) => r !== i.repo) && (
                            <select
                              tabIndex={-1}
                              value=""
                              title={tr`다른 레포의 장부로 옮긴다`}
                              onClick={(e) => e.stopPropagation()}
                              onChange={(e) => {
                                const to = e.target.value;
                                if (!to) return;
                                onEvent({ op: "add", at: i.at, id: i.id, sql: i.sql, note: i.note, phase: i.phase, by: i.by, draft: true, ran: i.ran }, to);
                                onEvent({ op: "drop", at: Date.now(), id: i.id }, i.repo);
                              }}
                            >
                              <option value="">{tr`옮기기…`}</option>
                              {targets.filter((r) => r !== i.repo).map((r) => (
                                <option key={r} value={r}>
                                  {r}
                                </option>
                              ))}
                            </select>
                          )}
                        </>
                      )}
                    </span>
                  </div>
                  {openId === uid(i) && <SqlText sql={i.sql} onCopy={() => onCopy(i.sql, i.id)} />}
                </div>
              ))}
          </details>
        ))}
      </div>
      <div className="wk-foot hint">{tr`환경 칸을 두 번 눌러 적용을 적는다(✓를 두 번 누르면 되돌린다) · 줄을 누르면 SQL 전체 · Julgi는 SQL을 실행하지 않는다 · 1–5 탭 · Esc 닫기`}</div>
    </div>
  );
}

function SqlText({ sql, onCopy }: { sql: string; onCopy: () => void }) {
  const html = useMemo(() => hljs.highlight(sql, { language: "sql", ignoreIllegals: true }).value, [sql]);
  return (
    <div className="sq-sql">
      <button type="button" tabIndex={-1} onClick={onCopy}>
        {tr`복사`}
      </button>
      <pre>
        <code className="hljs fv-code" dangerouslySetInnerHTML={{ __html: html }} />
      </pre>
    </div>
  );
}
