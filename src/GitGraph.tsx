import { useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Commit, FileDiff, Lanes, langOf, lanes, paint, parse } from "./CodeReview";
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
 * 읽기만 한다. 줄을 누르면 그 커밋이 바꾼 것(첫 부모와의 차이)이 옆에 나온다
 */
export default function GitGraph({ cwd }: { cwd: string }) {
  const [commits, setCommits] = useState<Commit[]>();
  const [copied, setCopied] = useState("");
  // 고른 커밋과 그 변경. diff가 undefined면 읽는 중, null이면 못 읽었다(맨 처음 커밋은 견줄 부모가 없다)
  const [picked, setPicked] = useState("");
  const [diff, setDiff] = useState<FileDiff[] | null>();
  const show = (sha: string, parents: string) => {
    if (picked === sha) return setPicked("");
    setPicked(sha);
    setDiff(undefined);
    const parent = parents.split(" ").filter(Boolean)[0];
    if (!parent) return setDiff(null);
    void invoke<string | null>("repo_diff", { path: cwd, from: parent, to: sha, file: null }).then((text) => setDiff(text ? parse(text) : []), () => setDiff(null));
  };
  useEffect(() => {
    void invoke<Commit[] | null>("repo_commits", { path: cwd, all: true }).then((list) => setCommits(list ?? []), () => setCommits([]));
  }, [cwd]);
  const rows = useMemo(() => lanes(commits ?? []), [commits]);
  if (!commits) return <div className="gt-dim">{tr`이력을 읽는 중`}</div>;
  if (!commits.length) return <div className="gt-dim">{tr`커밋이 없다`}</div>;
  const chosen = rows.find((r) => r.commit[0] === picked)?.commit;
  return (
    <div className={"gg" + (picked ? " split" : "")}>
      <div className="gg-list">
      {rows.map((row) => {
        const [sha, , subject, at, refs] = row.commit;
        const merged = row.merge ? subject.match(/^Merge (?:remote-tracking )?(?:branch|pull request) '?([^' ]+)'?/)?.[1] : undefined;
        return (
          <button
            key={sha}
            type="button"
            tabIndex={-1}
            className={"rv-commit" + (row.merge ? " merge" : "") + (picked === sha ? " on" : "")}
            title={`${subject}\n${sha.slice(0, 8)}${refs ? "\n" + refs : ""}\n${tr`누르면 이 커밋이 바꾼 것을 본다`}`}
            onClick={() => show(sha, row.commit[1])}
          >
            <Lanes row={row} />
            <span className="rv-c-text">{merged ? tr`머지 · ${merged}` : subject}</span>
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
      {chosen && (
        <div className="gg-diff">
          <div className="gg-diff-head">
            <b>{chosen[2]}</b>
            <button type="button" tabIndex={-1} onClick={() => void navigator.clipboard.writeText(chosen[0]).then(() => (setCopied(chosen[0]), setTimeout(() => setCopied(""), 1200)), () => {})}>
              {copied === chosen[0] ? tr`복사했다` : chosen[0].slice(0, 8)}
            </button>
          </div>
          {diff === undefined && <div className="gt-dim">{tr`변경을 읽는 중`}</div>}
          {diff === null && <div className="gt-dim">{tr`견줄 앞 커밋이 없다`}</div>}
          {diff?.length === 0 && <div className="gt-dim">{tr`바뀐 파일이 없다`}</div>}
          {diff?.map((file) => {
            const lang = langOf(file.path);
            return (
              <div key={file.path} className="gg-file">
                <div className="rv-path">
                  <span>{file.path}</span>
                  <span className="rv-acts">
                    <b className="add">+{file.adds}</b> <b className="del">−{file.dels}</b>
                  </span>
                </div>
                {file.hunks.map((h, hi) => (
                  <div key={hi} className="rv-hunk">
                    {h.head && <div className="rv-head">{h.head}</div>}
                    {h.lines.map((l, li) => {
                      const html = paint(l.text, lang);
                      return (
                        <div key={li} className={"rv-line " + l.kind}>
                          <span className="no">{l.oldNo ?? ""}</span>
                          <span className="no">{l.newNo ?? ""}</span>
                          <span className="sign">{l.kind === "add" ? "+" : l.kind === "del" ? "−" : " "}</span>
                          {html !== undefined ? <code dangerouslySetInnerHTML={{ __html: html || " " }} /> : <code>{l.text || " "}</code>}
                        </div>
                      );
                    })}
                  </div>
                ))}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
