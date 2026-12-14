/**
 * SQL 장부: 세션에서 쓴 DDL·DML을 레포마다 모아, 릴리스 버전별로 어느 환경에 적용했는지 남긴다.
 * 마이그레이션 도구 없이 SQL을 환경마다 사람이 실행하는 레포를 위한 것이다. Julgi는 기록만 하고 SQL을 실행하지 않는다.
 *
 * 저장: ~/.julgi/sql-<레포>.jsonl 에 사건을 한 줄씩 덧붙인다(add, mark, unmark, ok, drop, cut). 지금 상태는 읽을 때 접어서 만든다.
 * 쓰는 쪽은 앱 하나뿐이다(세션의 julgi sql 명령도 inbox를 거쳐 앱이 쓴다). 그래서 여러 세션이 동시에 써도 엉키지 않는다.
 * 사람과 세션이 읽을 판은 ~/.julgi/sql-<레포>.md 로 다시 그려 둔다(julgi sql status 가 이것을 읽는다).
 */
import { invoke } from "@tauri-apps/api/core";

export type SqlPhase = "before" | "after" | "";
export type SqlEvent =
  | { op: "add"; at: number; id: string; sql: string; note: string; phase: SqlPhase; by?: string; draft?: boolean; ran?: boolean }
  | { op: "mark" | "unmark"; at: number; id: string; env: string; by?: string }
  | { op: "ok" | "drop"; at: number; id: string }
  | { op: "cut"; at: number; ver: string };
export type SqlItem = { id: string; sql: string; note: string; phase: SqlPhase; ver: string; at: number; by?: string; draft: boolean; ran: boolean; dropped: boolean; applied: Record<string, number> };

/** 레포 이름을 파일 이름에 쓸 수 있게 */
const safe = (repo: string) => repo.replace(/[^\w.-]/g, "_");
export const sqlFile = (repo: string) => `sql-${safe(repo)}.jsonl`;
export const sqlBoard = (repo: string) => `sql-${safe(repo)}.md`;

/** 사건들을 접어 지금 상태로. cut은 그때까지 next에 있던 것(버리지 않은 것)을 그 버전으로 옮긴다 */
export function fold(events: SqlEvent[]): SqlItem[] {
  const items: SqlItem[] = [];
  const byId = new Map<string, SqlItem>();
  for (const e of events) {
    if (e.op === "add") {
      if (byId.has(e.id)) continue;
      const item: SqlItem = { id: e.id, sql: e.sql, note: e.note, phase: e.phase, ver: "next", at: e.at, by: e.by, draft: !!e.draft, ran: !!e.ran, dropped: false, applied: {} };
      items.push(item);
      byId.set(e.id, item);
    } else if (e.op === "cut") {
      for (const item of items) if (item.ver === "next" && !item.dropped) item.ver = e.ver;
    } else {
      const item = byId.get(e.id);
      if (!item) continue;
      if (e.op === "mark") (item.applied[e.env] = e.at), (item.draft = false);
      else if (e.op === "unmark") delete item.applied[e.env];
      else if (e.op === "ok") item.draft = false;
      else item.dropped = true;
    }
  }
  return items;
}

export const parse = (text: string | null): SqlEvent[] =>
  (text ?? "")
    .split("\n")
    .filter(Boolean)
    .flatMap((line) => {
      try {
        return [JSON.parse(line) as SqlEvent];
      } catch {
        return [];
      }
    });

export const isProd = (env: string) => /prod|prd|live|real|운영/i.test(env); // i18n-ok
/** 아직 운영에 적용하지 않은 것. 확인 전(자동으로 주운 것)과 버린 것은 뺀다 */
export const pending = (items: SqlItem[]) => items.filter((i) => !i.dropped && !i.draft && !Object.keys(i.applied).some(isProd));
export const drafts = (items: SqlItem[]) => items.filter((i) => !i.dropped && i.draft);

/** 같은 SQL인지 볼 때: 주석과 공백, 대소문자를 무시한다 */
export const norm = (sql: string) =>
  sql
    .replace(/--[^\n]*/g, "")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();

const WRITE = /^\s*(alter|create|drop|insert|update|delete|truncate|rename|replace|merge)\b/im;
/** 답 글에서 실행할 SQL 조각을 줍는다: 코드 울타리 안이고, 읽기만 하는 SELECT가 아니라 스키마나 데이터를 바꾸는 것 */
export function extract(reply: string): string[] {
  const out: string[] = [];
  for (const m of reply.matchAll(/```([\w-]*)[^\n]*\n([\s\S]*?)```/g)) {
    const lang = m[1].toLowerCase();
    const body = m[2].trim();
    if (lang && !/^(sql|mysql|postgres|postgresql|psql|sqlite|plsql|tsql)$/.test(lang)) continue;
    // 지우는 문장은 빼지 않는다. 다만 빈 줄이나 설명만 있는 블록, 셸 명령은 거른다
    if (!WRITE.test(body) || /^\s*(\$|mysql |psql |docker |kubectl )/m.test(body)) continue;
    out.push(body);
  }
  return out;
}

export type Ran = { sql: string; file?: string };
const CLIENT = /\b(psql|mysql|mariadb|sqlite3|pgcli|mycli|tsh\s+db\s+connect)\b/;
const HEREDOC = /<<-?\s*(['"]?)(\w+)\1[^\n]*\n([\s\S]*?)\n\s*\2\s*(?:\n|$)/g;
/** 도구로 실행한 SQL에서 남길 것만: psql 메타 명령(\c, \set …) 줄과 접속 문자열이 든 줄은 버린다 */
const clean = (sql: string) =>
  sql
    .split("\n")
    .filter((l) => !/^\s*\\/.test(l) && !/:\/\/[^\s/@]*:[^\s/@]*@/.test(l))
    .join("\n")
    .trim();
const writes = (sql: string) => WRITE.test(sql);
const base = (path: string) => path.replace(/^['"]|['"]$/g, "").split("/").pop() ?? path;
/**
 * 이번 차례의 도구 호출에서 DB 클라이언트로 실행한 쓰기 SQL을 줍는다. 세션이 julgi sql add를 잊었을 때를 위한 것이다.
 * 명령에 보이는 SQL(heredoc, 따옴표 인자)만 담고 접속 정보·환경변수는 버린다. 파일로 넘겼으면 같은 차례에 그 파일을 쓴 기록에서 내용을 찾고,
 * 못 찾으면 sql 없이 file만 남긴다. 그 차례에 julgi sql add를 불렀으면 세션이 이미 챙긴 것이라 아무것도 줍지 않는다.
 * ponytail: 셸을 정규식으로 훑는 거친 판정이다. 따옴표 안의 이스케이프, 변수로 만든 SQL은 놓친다
 */
export function ranSql(tools: [string, Record<string, unknown>][]): Ran[] {
  const cmds = tools.filter(([n]) => n === "Bash").map(([, i]) => String(i.command ?? ""));
  if (cmds.some((c) => /\bjulgi\s+sql\s+add\b/.test(c))) return [];
  // 이 차례에 쓴 파일: Write 도구와 cat/tee > 파일 <<EOF
  const files = new Map<string, string>();
  for (const [n, i] of tools) if (n === "Write" && typeof i.file_path === "string") files.set(base(i.file_path), String(i.content ?? ""));
  for (const c of cmds)
    for (const m of c.matchAll(/(?:cat|tee)\s*(?:-a\s*)?>?\s*(\S+)\s*<<-?\s*(['"]?)(\w+)\2[^\n]*\n([\s\S]*?)\n\s*\3\s*(?:\n|$)/g)) files.set(base(m[1]), m[4]);
  const out: Ran[] = [];
  for (const c of cmds) {
    if (!CLIENT.test(c)) continue;
    // 파일로 쓰는 heredoc은 SQL을 실행한 게 아니다
    for (const m of c.matchAll(HEREDOC)) if (!/(cat|tee)\s*(-a\s*)?>?\s*\S+\s*<<-?\s*['"]?\w+['"]?[^\n]*$/.test(c.slice(0, m.index! + m[0].indexOf("\n")))) out.push({ sql: clean(m[3]) });
    const noHeredoc = c.replace(HEREDOC, "\n");
    for (const m of noHeredoc.matchAll(/(["'])([\s\S]*?)\1/g)) out.push({ sql: clean(m[2]) });
    // -f 파일, --file=파일, < 파일, cat 파일 | … (mysql의 -f는 --force라 다음 낱말이 -로 시작하면 파일이 아니다)
    const refs = [...noHeredoc.matchAll(/(?:\s-f\s*|--file[= ]|<\s*)([^\s|;&<>]+)/g), ...noHeredoc.matchAll(/\bcat\s+([^\s|;&<>]+)\s*\|/g)].map((m) => m[1].replace(/^['"]|['"]$/g, ""));
    for (const file of refs.filter((f) => !f.startsWith("-") && !f.startsWith("/dev/") && !f.startsWith("&"))) {
      const body = files.get(base(file));
      out.push(body === undefined ? { sql: "", file } : { sql: clean(body), file });
    }
  }
  const seen = new Set<string>();
  return out.filter((r) => (r.sql ? writes(r.sql) : !!r.file) && !seen.has(r.sql ? norm(r.sql) : r.file!) && !!seen.add(r.sql ? norm(r.sql) : r.file!));
}

/** 환경 차례: 설정에 적은 것 먼저(그 순서), 그다음 이 레포에 이어진 Argo 앱의 환경, 그다음 장부에만 적힌 환경 */
export const envsOf = (items: SqlItem[], configured: string, linked: string[] = []) =>
  [...new Set([...configured.split(",").map((e) => e.trim()), ...linked, ...items.flatMap((i) => Object.keys(i.applied))].filter(Boolean))];

const PHASE_ORDER: Record<SqlPhase, number> = { before: 0, "": 1, after: 2 };
/** 그 환경에 아직 안 돌린 것(확인 전·버린 것 빼고), 돌릴 차례대로: 배포 전 → 시점 없음 → 배포 후, 같은 시점은 담은 순서 */
export const todoFor = <T extends SqlItem>(items: T[], env: string): T[] =>
  items
    .filter((i) => !i.dropped && !i.draft && !i.applied[env])
    .map((i, n) => [i, n] as const)
    .sort(([a, x], [b, y]) => PHASE_ORDER[a.phase] - PHASE_ORDER[b.phase] || a.at - b.at || x - y)
    .map(([i]) => i);
/**
 * 문장 하나가 무엇을 하는지 한 토막으로: 어느 표에, 무엇을. kind: schema 구조 변경, data 행 변경, danger 되돌리기 어려운 것(표·열 지움, 조건 없는 UPDATE·DELETE, TRUNCATE).
 * ponytail: 정규식으로 가르는 거친 판정이다. 문자열 안의 ;나 프로시저 본문은 잘못 자른다. 모르는 문장은 첫 낱말만 보여 준다
 */
export type SqlAct = { kind: "schema" | "data" | "danger"; table: string; what: string };
const ident = (s = "") => s.replace(/[`"[\]]/g, "");
export function explain(sql: string): SqlAct[] {
  const body = sql.replace(/--[^\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, "");
  return body
    .split(";")
    .map((x) => x.replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .map((st): SqlAct => {
      const T = "([`\"\\[\\]\\w.]+)";
      let m: RegExpMatchArray | null;
      if ((m = st.match(new RegExp(`^alter table ${T} (.*)$`, "i")))) {
        const table = ident(m[1]);
        const parts = m[2].split(/,(?![^(]*\))/).map((x) => x.trim());
        const what = parts.map((x) => {
          let c: RegExpMatchArray | null;
          if ((c = x.match(/^add (?:column )?(?:if not exists )?([`"\w]+) (\w+(?:\([^)]*\))?)/i)) && !/^(index|key|unique|primary|constraint|foreign)$/i.test(ident(c[1]))) return `+ ${ident(c[1])} ${c[2].toLowerCase()}`;
          if ((c = x.match(/^add (?:unique )?(?:index|key) ([`"\w]+)?\s*\(([^)]*)\)/i))) return `+ 색인 (${ident(c[2])})`; // i18n-ok
          if ((c = x.match(/^drop (?:column )?(?:if exists )?([`"\w]+)$/i))) return `− ${ident(c[1])}`;
          if ((c = x.match(/^(?:modify|alter|change) (?:column )?([`"\w]+)/i))) return `~ ${ident(c[1])}`;
          if ((c = x.match(/^rename (?:column )?([`"\w]+) to ([`"\w]+)/i))) return `${ident(c[1])} → ${ident(c[2])}`;
          if ((c = x.match(/^rename to ([`"\w.]+)/i))) return `→ ${ident(c[1])}`;
          return x.split(" ").slice(0, 3).join(" ");
        });
        return { kind: parts.some((x) => /^drop (?!index|key|constraint|foreign|primary)/i.test(x)) ? "danger" : "schema", table, what: what.join(", ") };
      }
      if ((m = st.match(new RegExp(`^create table (?:if not exists )?${T}\\s*\\(`, "i")))) return { kind: "schema", table: ident(m[1]), what: `새 표 (열 ${st.split(/,(?![^(]*\))/).length}개)` }; // i18n-ok
      if ((m = st.match(new RegExp(`^create (unique )?index ([\\w\`"]+) on ${T}\\s*\\(([^)]*)\\)`, "i")))) return { kind: "schema", table: ident(m[3]), what: `+ ${m[1] ? "유일 " : ""}색인 (${ident(m[4])})` }; // i18n-ok
      if ((m = st.match(new RegExp(`^drop table (?:if exists )?${T}`, "i")))) return { kind: "danger", table: ident(m[1]), what: "표 지움" }; // i18n-ok
      if ((m = st.match(new RegExp(`^drop index ([\\w\`"]+)(?: on ${T})?`, "i")))) return { kind: "schema", table: ident(m[2] ?? ""), what: `− 색인 ${ident(m[1])}` }; // i18n-ok
      if ((m = st.match(new RegExp(`^truncate (?:table )?${T}`, "i")))) return { kind: "danger", table: ident(m[1]), what: "행 전부 지움" }; // i18n-ok
      if ((m = st.match(new RegExp(`^insert (?:ignore )?into ${T}`, "i")))) {
        const rows = (st.match(/\)\s*,\s*\(/g)?.length ?? 0) + 1;
        return { kind: "data", table: ident(m[1]), what: /\bselect\b/i.test(st) ? "행 추가 (SELECT로)" : `행 ${rows}개 추가` }; // i18n-ok
      }
      if ((m = st.match(new RegExp(`^update ${T} set (.*?)(?: where (.*))?$`, "i")))) {
        const cols = [...m[2].matchAll(/([`"\w.]+)\s*=/g)].map((c) => ident(c[1]).split(".").pop()).join(", ");
        return m[3] ? { kind: "data", table: ident(m[1]), what: `고침: ${cols} · 조건 ${m[3].slice(0, 40)}` } : { kind: "danger", table: ident(m[1]), what: `조건 없이 전부 고침: ${cols}` }; // i18n-ok
      }
      if ((m = st.match(new RegExp(`^delete from ${T}(?: where (.*))?$`, "i")))) return m[2] ? { kind: "data", table: ident(m[1]), what: `지움 · 조건 ${m[2].slice(0, 40)}` } : { kind: "danger", table: ident(m[1]), what: "조건 없이 전부 지움" }; // i18n-ok
      return { kind: /^(drop|truncate)\b/i.test(st) ? "danger" : "schema", table: "", what: st.split(" ").slice(0, 4).join(" ") };
    });
}

/** 요청하기 좋게 한 덩어리로: 머리에 제목, 그다음 돌릴 차례대로 SQL(배포 전 → 시점 없음 → 배포 후, 담은 순서) */
/** 여러 레포가 섞이면(repo가 붙은 것) 줄 주석에 레포도 적는다 */
export const requestText = (title: string, items: (SqlItem & { repo?: string })[]) =>
  [`-- ${title}`, ...todoFor(items.map((i) => ({ ...i, applied: {} })), "").map((i) => `\n-- ${i.repo ? `[${i.repo}] ` : ""}${i.id}${i.note ? ` · ${i.note}` : ""}${i.phase ? ` (${i.phase})` : ""}\n${i.sql.trim().replace(/;?\s*$/, ";")}`)].join("\n");

export const newId = () => "q" + Math.random().toString(36).slice(2, 7);

export const loadSql = async (repo: string) => parse(await invoke<string | null>("data_read", { name: sqlFile(repo) }).catch(() => null));
export const appendSql = (repo: string, e: SqlEvent) => invoke("data_append", { name: sqlFile(repo), line: JSON.stringify(e) });

const day = (ms: number) => new Date(ms).toISOString().slice(0, 16).replace("T", " ");

/** 사람과 세션이 읽을 판: 버전별로, 환경마다 적용했는지, 그리고 SQL 원문. 실행 순서는 적은 순서다 */
export function render(repo: string, items: SqlItem[], envs: string[], ko: boolean): string {
  const live = items.filter((i) => !i.dropped);
  const allEnvs = [...new Set([...envs, ...live.flatMap((i) => Object.keys(i.applied))])];
  const t = (k: string, e: string) => (ko ? k : e);
  const lines = [`# ${t("SQL 장부", "SQL ledger")} · ${repo}`, ""]; // i18n-ok
  const wait = pending(live);
  const draft = drafts(live);
  lines.push(
    ko
      ? `운영 미적용 ${wait.length}건 (배포 전에 돌릴 것 ${wait.filter((i) => i.phase === "before").length}건) · 확인 전 ${draft.length}건` // i18n-ok
      : `${wait.length} not applied to production (${wait.filter((i) => i.phase === "before").length} to run before deploy) · ${draft.length} to confirm`,
    "",
  );
  // next가 맨 위, 그다음 최근 버전부터
  const vers = [...new Set(live.map((i) => i.ver))].sort((a, b) => (a === "next" ? -1 : b === "next" ? 1 : b.localeCompare(a, undefined, { numeric: true })));
  for (const ver of vers) {
    const rows = live.filter((i) => i.ver === ver);
    lines.push(`## ${ver === "next" ? t("next (다음 릴리스)", "next (upcoming release)") : ver}`, ""); // i18n-ok
    lines.push(`| id | ${t("내용", "what")} | ${t("시점", "when")} | ${allEnvs.join(" | ")}${allEnvs.length ? " |" : ""}`); // i18n-ok
    lines.push(`|---|---|---|${allEnvs.map(() => "---|").join("")}`);
    for (const i of rows) {
      const when = i.phase === "before" ? t("배포 전", "before") : i.phase === "after" ? t("배포 후", "after") : ""; // i18n-ok
      const note = (i.draft && i.ran ? t("(실행됨·장부에 없었음) ", "(ran, not in ledger) ") : i.draft ? t("(확인 전) ", "(to confirm) ") : "") + (i.note || i.sql.split("\n")[0]).replace(/\|/g, "\\|").slice(0, 80); // i18n-ok
      lines.push(`| ${i.id} | ${note} | ${when} | ${allEnvs.map((e) => (i.applied[e] ? `✓ ${day(i.applied[e])}` : "")).join(" | ")}${allEnvs.length ? " |" : ""}`);
    }
    lines.push("");
    for (const i of rows) lines.push(`### ${i.id}${i.note ? ` · ${i.note}` : ""}`, "", "```sql", i.sql, "```", "");
  }
  if (!live.length) lines.push(t("(아직 모인 SQL이 없다)", "(no SQL collected yet)")); // i18n-ok
  return lines.join("\n");
}
