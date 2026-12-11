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
  | { op: "add"; at: number; id: string; sql: string; note: string; phase: SqlPhase; by?: string; draft?: boolean }
  | { op: "mark" | "unmark"; at: number; id: string; env: string; by?: string }
  | { op: "ok" | "drop"; at: number; id: string }
  | { op: "cut"; at: number; ver: string };
export type SqlItem = { id: string; sql: string; note: string; phase: SqlPhase; ver: string; at: number; by?: string; draft: boolean; dropped: boolean; applied: Record<string, number> };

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
      const item: SqlItem = { id: e.id, sql: e.sql, note: e.note, phase: e.phase, ver: "next", at: e.at, by: e.by, draft: !!e.draft, dropped: false, applied: {} };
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

/** 환경 차례: 설정에 적은 것 먼저(그 순서), 그다음 이 레포에 이어진 Argo 앱의 환경, 그다음 장부에만 적힌 환경 */
export const envsOf = (items: SqlItem[], configured: string, linked: string[] = []) =>
  [...new Set([...configured.split(",").map((e) => e.trim()), ...linked, ...items.flatMap((i) => Object.keys(i.applied))].filter(Boolean))];

const PHASE_ORDER: Record<SqlPhase, number> = { before: 0, "": 1, after: 2 };
/** 그 환경에 아직 안 돌린 것(확인 전·버린 것 빼고), 돌릴 차례대로: 배포 전 → 시점 없음 → 배포 후, 같은 시점은 담은 순서 */
export const todoFor = (items: SqlItem[], env: string) =>
  items
    .filter((i) => !i.dropped && !i.draft && !i.applied[env])
    .map((i, n) => [i, n] as const)
    .sort(([a, x], [b, y]) => PHASE_ORDER[a.phase] - PHASE_ORDER[b.phase] || a.at - b.at || x - y)
    .map(([i]) => i);
/** 한 덩어리로 복사할 SQL. 줄마다 어떤 것인지 주석을 단다 */
export const bundleFor = (items: SqlItem[], env: string) =>
  todoFor(items, env)
    .map((i) => `-- ${i.id}${i.note ? ` · ${i.note}` : ""}${i.phase ? ` (${i.phase})` : ""} [${i.ver}]\n${i.sql.trim().replace(/;?\s*$/, ";")}`)
    .join("\n\n");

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
      const note = (i.draft ? t("(확인 전) ", "(to confirm) ") : "") + (i.note || i.sql.split("\n")[0]).replace(/\|/g, "\\|").slice(0, 80); // i18n-ok
      lines.push(`| ${i.id} | ${note} | ${when} | ${allEnvs.map((e) => (i.applied[e] ? `✓ ${day(i.applied[e])}` : "")).join(" | ")}${allEnvs.length ? " |" : ""}`);
    }
    lines.push("");
    for (const i of rows) lines.push(`### ${i.id}${i.note ? ` · ${i.note}` : ""}`, "", "```sql", i.sql, "```", "");
  }
  if (!live.length) lines.push(t("(아직 모인 SQL이 없다)", "(no SQL collected yet)")); // i18n-ok
  return lines.join("\n");
}
