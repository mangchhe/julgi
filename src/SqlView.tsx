import hljs from "highlight.js/lib/core";
import sqlLang from "highlight.js/lib/languages/sql";
import { useEffect, useMemo, useRef, useState } from "react";
import { tr } from "./i18n";
import { ago } from "./model";
import { SqlEvent, SqlItem, SqlPhase, bundleFor, drafts, isProd, newId, pending, todoFor } from "./sqlbook";

hljs.registerLanguage("sql", sqlLang);

/** 거르기: all 전체, draft 확인 전, env:<이름> 그 환경에 안 돌린 것 */
export type SqlFilter = "all" | "draft" | `env:${string}`;

type Props = {
  /** 장부가 있는 레포들 */
  repos: string[];
  repo: string;
  onRepo: (repo: string) => void;
  items: SqlItem[];
  /** 칸으로 보일 환경들, 돌릴 차례대로 */
  envs: string[];
  filter: SqlFilter;
  onFilter: (f: SqlFilter) => void;
  /** 장부에 사건을 남긴다. Julgi는 SQL을 실행하지 않는다. 기록만 한다 */
  onEvent: (e: SqlEvent) => void;
  /** 담은 세션으로 간다 */
  onSession: (sessionId: string) => void;
  nameOf: (sessionId: string) => string;
  onCopy: (text: string, what: string) => void;
};

/**
 * SQL 장부 화면 (⌘U → CI·배포 → SQL). 레포마다 버전별로, 환경마다 돌렸는지 보고 표시한다.
 * 환경 칸을 누르면 "그 환경에 돌렸다"를 적는다(한 번 더 눌러 확인). ✓를 다시 누르면 되돌린다.
 * 확인 전(답에서 저절로 주운 것)은 맞다/버림으로 정리하고, 환경마다 안 돌린 것을 차례대로 한 덩어리로 복사한다
 */
export default function SqlView({ repos, repo, onRepo, items, envs, filter, onFilter, onEvent, onSession, nameOf, onCopy }: Props) {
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
  const vers = [...new Set(shown.map((i) => i.ver))].sort((a, b) => (a === "next" ? -1 : b === "next" ? 1 : b.localeCompare(a, undefined, { numeric: true })));
  const wait = pending(items);
  const toConfirm = drafts(items);
  const nextCount = items.filter((i) => i.ver === "next" && !i.dropped).length;

  const cell = (i: SqlItem, env: string) => {
    const id = `${i.id}@${env}`;
    const at = i.applied[env];
    const armed = arm === id;
    const click = () => {
      if (!armed) return setArm(id);
      setArm("");
      onEvent(at ? { op: "unmark", at: Date.now(), id: i.id, env } : { op: "mark", at: Date.now(), id: i.id, env });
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
    <div className="sq in" ref={box} tabIndex={-1} style={{ ["--envs" as string]: envs.length }}>
      <div className="sq-head">
        <select value={repo} onChange={(e) => onRepo(e.target.value)} title={tr`장부가 있는 레포`}>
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
        <span className="sq-acts">
          <button type="button" tabIndex={-1} onClick={() => setAdding((v) => !v)}>
            {tr`+ SQL 추가`}
          </button>
          <input value={cutVer} placeholder={tr`버전 이름`} onChange={(e) => setCutVer(e.target.value)} onKeyDown={(e) => e.key === "Enter" && cutVer.trim() && nextCount && (onEvent({ op: "cut", at: Date.now(), ver: cutVer.trim() }), setCutVer(""))} />
          <button type="button" tabIndex={-1} disabled={!cutVer.trim() || !nextCount} onClick={() => (onEvent({ op: "cut", at: Date.now(), ver: cutVer.trim() }), setCutVer(""))} title={tr`next에 모인 ${nextCount}개를 이 버전으로 묶는다`}>
            {tr`next 자르기`}
          </button>
        </span>
      </div>
      <div className="sq-filters">
        {(["all", "draft", ...envs.map((e) => `env:${e}` as const)] as SqlFilter[]).map((f) => (
          <button key={f} type="button" tabIndex={-1} className={"wk-chip" + (filter === f ? " on" : "")} onClick={() => onFilter(f)}>
            {f === "all" ? tr`전체` : f === "draft" ? tr`확인 전` : tr`${f.slice(4)} 미적용`}
            <b>{f === "all" ? "" : f === "draft" ? toConfirm.length || "" : todoFor(items, f.slice(4)).length || ""}</b>
          </button>
        ))}
        <label className="sq-dropped">
          <input type="checkbox" checked={showDropped} onChange={(e) => setShowDropped(e.target.checked)} /> {tr`버림 포함`}
        </label>
        {filter.startsWith("env:") && todoFor(items, filter.slice(4)).length > 0 && (
          <button type="button" tabIndex={-1} className="sq-bundle" onClick={() => onCopy(bundleFor(items, filter.slice(4)), tr`${filter.slice(4)}에 돌릴 SQL ${todoFor(items, filter.slice(4)).length}개`)}>
            {tr`${filter.slice(4)}에 돌릴 것 한 덩어리로 복사`}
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
              onEvent({ op: "add", at: Date.now(), id: newId(), sql: draft.sql.trim(), note: draft.note.trim(), phase: draft.phase });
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
          <details key={ver} className="sq-ver" open={ver === "next" || vers.length === 1}>
            <summary>
              {ver === "next" ? tr`next (다음 릴리스)` : ver} <small>{shown.filter((i) => i.ver === ver).length}</small>
            </summary>
            {shown
              .filter((i) => i.ver === ver)
              .map((i) => (
                <div key={i.id} className={"sq-item" + (i.dropped ? " dropped" : "") + (openId === i.id ? " open" : "")}>
                  <div className="sq-row" onClick={() => setOpenId(openId === i.id ? "" : i.id)}>
                    <span className="sq-note">
                      {i.draft && <em className="sq-draft">{tr`확인 전`}</em>}
                      {i.note || i.sql.split("\n").find((l) => l.trim() && !l.trim().startsWith("--")) || i.sql}
                      <small>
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
                          <button type="button" tabIndex={-1} onClick={(e) => (e.stopPropagation(), onEvent({ op: "ok", at: Date.now(), id: i.id }))}>
                            {tr`맞다`}
                          </button>
                          <button type="button" tabIndex={-1} onClick={(e) => (e.stopPropagation(), onEvent({ op: "drop", at: Date.now(), id: i.id }))}>
                            {tr`버림`}
                          </button>
                        </>
                      )}
                    </span>
                  </div>
                  {openId === i.id && <SqlText sql={i.sql} onCopy={() => onCopy(i.sql, i.id)} />}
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
