import { useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Commit, FileDiff, Lanes, langOf, lanes, paint, parse } from "./CodeReview";
import { ago } from "./model";
import { tr } from "./i18n";

/** 커밋에 붙은 이름들: 지금 브랜치, 태그, 브랜치(원격의 것은 origin/을 떼고 같은 이름은 한 번만) */
function names(refs: string): { name: string; kind: "head" | "tag" | "branch" }[] {
  const out: { name: string; kind: "head" | "tag" | "branch" }[] = [];
  for (const raw of refs.split(", ").filter((r) => r && !r.includes("refs/julgi") && !r.endsWith("/HEAD"))) {
    const name = raw.replace(/^HEAD -> |^tag: /, "").replace(/^origin\//, "");
    // 브랜치 없이 커밋에 떨어져 있으면 이름이 그냥 HEAD다. 그것도 "지금 여기"다
    if (!out.some((o) => o.name === name)) out.push({ name, kind: raw.startsWith("HEAD -> ") || raw === "HEAD" ? "head" : raw.startsWith("tag: ") ? "tag" : "branch" });
  }
  return out.slice(0, 3);
}

/**
 * 깃 그래프: 레포 하나의 모든 브랜치와 태그의 이력을 갈라지고 합쳐진 모양 그대로 그린다(최근 200개).
 * 줄을 누르면 그 커밋이 바꾼 것(첫 부모와의 차이)이 옆에 나오고, 그 커밋으로 옮기기·브랜치 따기·가져오기·되돌리기를 한다.
 * 레포를 바꾸는 일은 두 번 눌러야 한다
 */
export default function GitGraph({ cwd, onDone }: { cwd: string; onDone?: () => void }) {
  const [commits, setCommits] = useState<Commit[]>();
  const [copied, setCopied] = useState("");
  // 고른 커밋과 그 변경. diff가 undefined면 읽는 중, null이면 못 읽었다(맨 처음 커밋은 견줄 부모가 없다)
  const [picked, setPicked] = useState("");
  const [diff, setDiff] = useState<FileDiff[] | null>();
  const shown = useRef(""); // 마지막에 고른 커밋. 늦게 온 앞 커밋의 변경이 이 커밋의 것처럼 뜨지 않게 한다
  const show = (sha: string, parents: string) => {
    shown.current = sha;
    setSure("");
    setNaming(undefined);
    setSaid("");
    if (picked === sha) return setPicked("");
    setPicked(sha);
    setDiff(undefined);
    const parent = parents.split(" ").filter(Boolean)[0];
    if (!parent) return setDiff(null);
    void invoke<string | null>("repo_diff", { path: cwd, from: parent, to: sha, file: null }).then((text) => shown.current === sha && setDiff(text ? parse(text) : []), () => shown.current === sha && setDiff(null));
  };
  const load = () => void invoke<Commit[] | null>("repo_commits", { path: cwd, all: true }).then((list) => setCommits(list ?? []), () => setCommits([]));
  useEffect(load, [cwd]);
  // 한 번 누른 일(3초 안에 다시 누르면 한다), 새 브랜치 이름(undefined면 안 묻는 중), 한 일의 결과
  const [sure, setSure] = useState("");
  const [naming, setNaming] = useState<string>();
  const [said, setSaid] = useState("");
  const act = (what: string, sha: string, name?: string) => {
    // 확인은 그 커밋에만 통한다. 다른 커밋을 고르면 처음부터 두 번 눌러야 한다
    const ask = what + " " + sha;
    if (what !== "branch" && sure !== ask) return setSaid(""), setSure(ask), void setTimeout(() => setSure((now) => (now === ask ? "" : now)), 3000);
    setSure("");
    setNaming(undefined);
    void invoke<string>("repo_act", { path: cwd, act: what, sha, name: name || null }).then(
      () => (setSaid(tr`했다`), load(), onDone?.()),
      (why) => setSaid(String(why).split("\n").slice(0, 3).join("\n")),
    );
  };
  const rows = useMemo(() => lanes(commits ?? []), [commits]);
  if (!commits) return <div className="gt-dim">{tr`이력을 읽는 중`}</div>;
  if (!commits.length) return <div className="gt-dim">{tr`커밋이 없다`}</div>;
  const chosen = rows.find((r) => r.commit[0] === picked)?.commit;
  const labels = chosen ? names(chosen[4]) : [];
  // 지금 이 커밋에 있다(브랜치로든 떨어져서든). 브랜치 없이 떨어져 있으면 여기 있는 브랜치로는 옮길 수 있다
  const here = labels.some((l) => l.kind === "head");
  const attached = /(^|, )HEAD -> /.test(chosen?.[4] ?? "");
  const branch = labels.find((l) => l.kind === "branch")?.name;
  const again = (what: string, label: string) => (sure === what + " " + picked ? tr`한 번 더 누르면 한다` : label);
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
          <div className="gg-acts">
            {!attached && (!here || branch) && (
              <button type="button" tabIndex={-1} className={sure === "go " + picked ? "go" : ""} title={tr`이 커밋에 내 브랜치가 있으면 그 브랜치로, 없으면 커밋으로 옮긴다`} onClick={() => act("go", chosen[0], branch)}>
                {again("go", tr`이 커밋으로 옮기기`)}
              </button>
            )}
            {naming === undefined ? (
              <button type="button" tabIndex={-1} title="git switch -c" onClick={() => (setSure(""), setSaid(""), setNaming(""))}>
                {tr`여기서 브랜치 따기`}
              </button>
            ) : (
              <input
                autoFocus
                className="gg-name"
                value={naming}
                placeholder={tr`새 브랜치 이름 · Enter`}
                spellCheck={false}
                onChange={(e) => setNaming(e.target.value)}
                onBlur={() => setNaming(undefined)}
                onKeyDown={(e) => {
                  e.stopPropagation();
                  if (e.nativeEvent.isComposing) return;
                  if (e.key === "Escape") setNaming(undefined);
                  if (e.key === "Enter" && naming.trim()) act("branch", chosen[0], naming.trim());
                }}
              />
            )}
            {!here && (
              <button type="button" tabIndex={-1} className={sure === "pick " + picked ? "go" : ""} title="git cherry-pick" onClick={() => act("pick", chosen[0])}>
                {again("pick", tr`지금 브랜치에 가져오기`)}
              </button>
            )}
            <button type="button" tabIndex={-1} className={sure === "revert " + picked ? "go" : ""} title="git revert" onClick={() => act("revert", chosen[0])}>
              {again("revert", tr`되돌리는 커밋 만들기`)}
            </button>
            {said && <small>{said}</small>}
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
