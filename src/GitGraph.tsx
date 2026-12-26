import { useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Commit, Lanes, lanes } from "./CodeReview";
import { ago } from "./model";
import { tr } from "./i18n";

/** 커밋에 붙은 이름들: 지금 브랜치, 태그, 브랜치(원격의 것은 origin/을 떼고 같은 이름은 한 번만) */
function names(refs: string): { name: string; kind: "head" | "tag" | "branch" }[] {
  const out: { name: string; kind: "head" | "tag" | "branch" }[] = [];
  for (const raw of refs.split(", ").filter((r) => r && !r.includes("refs/julgi") && !r.endsWith("/HEAD"))) {
    const name = raw.replace(/^HEAD -> |^tag: /, "").replace(/^origin\//, "");
    if (!out.some((o) => o.name === name)) out.push({ name, kind: raw.startsWith("HEAD -> ") ? "head" : raw.startsWith("tag: ") ? "tag" : "branch" });
  }
  return out.slice(0, 3);
}

/**
 * 깃 그래프: 레포 하나의 모든 브랜치와 태그의 이력을 갈라지고 합쳐진 모양 그대로 그린다(최근 200개).
 * 읽기만 한다. 줄을 누르면 그 커밋의 번호를 복사한다
 */
export default function GitGraph({ cwd }: { cwd: string }) {
  const [commits, setCommits] = useState<Commit[]>();
  const [copied, setCopied] = useState("");
  useEffect(() => {
    void invoke<Commit[] | null>("repo_commits", { path: cwd, all: true }).then((list) => setCommits(list ?? []), () => setCommits([]));
  }, [cwd]);
  const rows = useMemo(() => lanes(commits ?? []), [commits]);
  if (!commits) return <div className="gt-dim">{tr`이력을 읽는 중`}</div>;
  if (!commits.length) return <div className="gt-dim">{tr`커밋이 없다`}</div>;
  return (
    <div className="gg">
      {rows.map((row) => {
        const [sha, , subject, at, refs] = row.commit;
        const merged = row.merge ? subject.match(/^Merge (?:remote-tracking )?(?:branch|pull request) '?([^' ]+)'?/)?.[1] : undefined;
        return (
          <button
            key={sha}
            type="button"
            tabIndex={-1}
            className={"rv-commit" + (row.merge ? " merge" : "")}
            title={`${subject}\n${sha.slice(0, 8)}${refs ? "\n" + refs : ""}\n${tr`누르면 커밋 번호를 복사한다`}`}
            onClick={() => void navigator.clipboard.writeText(sha).then(() => (setCopied(sha), setTimeout(() => setCopied(""), 1200)), () => {})}
          >
            <Lanes row={row} />
            <span className="rv-c-text">{copied === sha ? tr`복사했다 · ${sha.slice(0, 8)}` : merged ? tr`머지 · ${merged}` : subject}</span>
            {names(refs).map((l) => (
              <em key={l.name} className={"k-" + l.kind}>
                {l.name}
              </em>
            ))}
            <small>{at ? ago(at).replace(/ 전$| ago$/, "") : ""}</small>
          </button>
        );
      })}
    </div>
  );
}
