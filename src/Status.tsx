import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Account, accountLine } from "./model";
import { tr } from "./i18n";

type Row = { key: string; name: string; repo: string; rss: number; cpu: number; state: string };
type Limit = { name: string; used: number; resets: number };
type Props = {
  rows: Row[];
  /** 메모리 한도(GB). 0이면 한도가 없다 */
  limit: number;
  /** Claude 구독 사용량(Codex를 쓰면 그 뒤에 Codex 한도도). null이면 꺼져 있거나 아직 못 받았다 */
  usage: Limit[] | null;
  usageWhy: string;
  open: boolean;
  onToggle: () => void;
  onShow: (key: string) => void;
  onRefresh: () => void;
  /** 단축키 안내를 연다 */
  onHelp: () => void;
  /** 사용량 화면(모델·프로젝트·세션별 토큰)을 연다 */
  onUsage: () => void;
  /** 내 차례: 몇 개가 나를 기다리나, 가장 오래 기다린 것의 이름과 그때(ms) */
  turn: { count: number; name: string; since: number };
  /** 열려 있는 PR 가운데 CI가 깨진 것의 수 */
  ciFails: number;
  /** 가장 오래 기다린 세션으로 간다 */
  onNext: () => void;
};

const size = (kb: number) => (kb >= 1_048_576 ? `${(kb / 1_048_576).toFixed(1)}GB` : `${Math.round(kb / 1024)}MB`);
/** 한도 이름은 뒷단이 한국어로 준다("5시간", "주간", "주간 Fable"). 보여 줄 때만 옮긴다 */
const limitName = (name: string) => (name.startsWith("주간 ") ? tr`주간 ${name.slice(3)}` : tr(name)); // i18n-ok
/** 상태 줄에서 어느 쪽 사용량인지 알리는 로고. Claude는 simple-icons(CC0), OpenAI는 lobehub icons(MIT)의 SVG 그대로 */
const MARKS: Record<"Claude" | "Codex", string> = {
  Claude: "m4.7144 15.9555 4.7174-2.6471.079-.2307-.079-.1275h-.2307l-.7893-.0486-2.6956-.0729-2.3375-.0971-2.2646-.1214-.5707-.1215-.5343-.7042.0546-.3522.4797-.3218.686.0608 1.5179.1032 2.2767.1578 1.6514.0972 2.4468.255h.3886l.0546-.1579-.1336-.0971-.1032-.0972L6.973 9.8356l-2.55-1.6879-1.3356-.9714-.7225-.4918-.3643-.4614-.1578-1.0078.6557-.7225.8803.0607.2246.0607.8925.686 1.9064 1.4754 2.4893 1.8336.3643.3035.1457-.1032.0182-.0728-.164-.2733-1.3539-2.4467-1.445-2.4893-.6435-1.032-.17-.6194c-.0607-.255-.1032-.4674-.1032-.7285L6.287.1335 6.6997 0l.9957.1336.419.3642.6192 1.4147 1.0018 2.2282 1.5543 3.0296.4553.8985.2429.8318.091.255h.1579v-.1457l.1275-1.706.2368-2.0947.2307-2.6957.0789-.7589.3764-.9107.7468-.4918.5828.2793.4797.686-.0668.4433-.2853 1.8517-.5586 2.9021-.3643 1.9429h.2125l.2429-.2429.9835-1.3053 1.6514-2.0643.7286-.8196.85-.9046.5464-.4311h1.0321l.759 1.1293-.34 1.1657-1.0625 1.3478-.8804 1.1414-1.2628 1.7-.7893 1.36.0729.1093.1882-.0183 2.8535-.607 1.5421-.2794 1.8396-.3157.8318.3886.091.3946-.3278.8075-1.967.4857-2.3072.4614-3.4364.8136-.0425.0304.0486.0607 1.5482.1457.6618.0364h1.621l3.0175.2247.7892.522.4736.6376-.079.4857-1.2142.6193-1.6393-.3886-3.825-.9107-1.3113-.3279h-.1822v.1093l1.0929 1.0686 2.0035 1.8092 2.5075 2.3314.1275.5768-.3218.4554-.34-.0486-2.2039-1.6575-.85-.7468-1.9246-1.621h-.1275v.17l.4432.6496 2.3436 3.5214.1214 1.0807-.17.3521-.6071.2125-.6679-.1214-1.3721-1.9246L14.38 17.959l-1.1414-1.9428-.1397.079-.674 7.2552-.3156.3703-.7286.2793-.6071-.4614-.3218-.7468.3218-1.4753.3886-1.9246.3157-1.53.2853-1.9004.17-.6314-.0121-.0425-.1397.0182-1.4328 1.9672-2.1796 2.9446-1.7243 1.8456-.4128.164-.7164-.3704.0667-.6618.4008-.5889 2.386-3.0357 1.4389-1.882.929-1.0868-.0062-.1579h-.0546l-6.3385 4.1164-1.1293.1457-.4857-.4554.0608-.7467.2307-.2429 1.9064-1.3114Z",
  Codex: "M9.205 8.658v-2.26c0-.19.072-.333.238-.428l4.543-2.616c.619-.357 1.356-.523 2.117-.523 2.854 0 4.662 2.212 4.662 4.566 0 .167 0 .357-.024.547l-4.71-2.759a.797.797 0 00-.856 0l-5.97 3.473zm10.609 8.8V12.06c0-.333-.143-.57-.429-.737l-5.97-3.473 1.95-1.118a.433.433 0 01.476 0l4.543 2.617c1.309.76 2.189 2.378 2.189 3.948 0 1.808-1.07 3.473-2.76 4.163zM7.802 12.703l-1.95-1.142c-.167-.095-.239-.238-.239-.428V5.899c0-2.545 1.95-4.472 4.591-4.472 1 0 1.927.333 2.712.928L8.23 5.067c-.285.166-.428.404-.428.737v6.898zM12 15.128l-2.795-1.57v-3.33L12 8.658l2.795 1.57v3.33L12 15.128zm1.796 7.23c-1 0-1.927-.332-2.712-.927l4.686-2.712c.285-.166.428-.404.428-.737v-6.898l1.974 1.142c.167.095.238.238.238.428v5.233c0 2.545-1.974 4.472-4.614 4.472zm-5.637-5.303l-4.544-2.617c-1.308-.761-2.188-2.378-2.188-3.948A4.482 4.482 0 014.21 6.327v5.423c0 .333.143.571.428.738l5.947 3.449-1.95 1.118a.432.432 0 01-.476 0zm-.262 3.9c-2.688 0-4.662-2.021-4.662-4.519 0-.19.024-.38.047-.57l4.686 2.71c.286.167.571.167.856 0l5.97-3.448v2.26c0 .19-.07.333-.237.428l-4.543 2.616c-.619.357-1.356.523-2.117.523zm5.899 2.83a5.947 5.947 0 005.827-4.756C22.287 18.339 24 15.84 24 13.296c0-1.665-.713-3.282-1.998-4.448.119-.5.19-.999.19-1.498 0-3.401-2.759-5.947-5.946-5.947-.642 0-1.26.095-1.88.31A5.962 5.962 0 0010.205 0a5.947 5.947 0 00-5.827 4.757C1.713 5.447 0 7.945 0 10.49c0 1.666.713 3.283 1.998 4.448-.119.5-.19 1-.19 1.499 0 3.401 2.759 5.946 5.946 5.946.642 0 1.26-.095 1.88-.309a5.96 5.96 0 004.162 1.713z",
};
/** 다시 찰 때까지: "2h 27m" */
const left = (at: number) => {
  const s = at - Date.now() / 1000;
  if (!at || s <= 0) return "";
  const h = Math.floor(s / 3600);
  return h >= 48 ? `${Math.floor(h / 24)}d ${h % 24}h` : h ? `${h}h ${Math.floor((s % 3600) / 60)}m` : `${Math.max(1, Math.floor(s / 60))}m`;
};

/**
 * 창 맨 아랫줄. 왼쪽은 Claude 구독 사용량, 오른쪽은 Julgi가 띄운 세션들이 쓰는 자원(누르면 세션별로 펴진다).
 * 메모리는 보고 직접 닫으라는 것이 아니다. 한도를 넘으면 Julgi가 쉬는 세션부터 재우고, 여기는 그 형편을 보여 줄 뿐이다
 */
export default function Status({ rows, limit, usage, usageWhy, open, onToggle, onShow, onRefresh, onHelp, onUsage, turn, ciFails, onNext }: Props) {
  const box = useRef<HTMLDivElement>(null);
  // 막대에 올리면 어느 계정의 한도인지 보인다. 이 맥의 파일만 읽으니 사용량을 받을 때마다 다시 읽어도 된다
  const [accounts, setAccounts] = useState<[Account | null, Account | null]>([null, null]);
  useEffect(() => void invoke<[Account | null, Account | null]>("accounts").then(setAccounts, () => {}), [usage]);
  // 펴 둔 동안: Esc나 바깥을 누르면 닫는다. Esc가 터미널로 넘어가 세션을 끊지 않게 여기서 먼저 잡는다
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      onToggle();
    };
    const onDown = (e: MouseEvent) => {
      if (!box.current?.contains(e.target as Node)) onToggle();
    };
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("mousedown", onDown, true);
    return () => (window.removeEventListener("keydown", onKey, true), window.removeEventListener("mousedown", onDown, true));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  const live = rows.filter((r) => r.rss > 0);
  const total = live.reduce((sum, r) => sum + r.rss, 0);
  const cpu = live.reduce((sum, r) => sum + r.cpu, 0);
  const over = limit > 0 && total / 1_048_576 > limit;
  return (
    <div className="status" ref={box}>
      {open && (
        <div className="status-pop">
          <div className="status-pop-head">
            <b>{tr("세션이 쓰는 자원")}</b>
            <span>{limit ? tr`합계가 ${limit}GB를 넘으면 쉬는 세션부터 재운다` : tr("메모리 한도 없음")}</span>
          </div>
          {[...live]
            .sort((a, b) => b.rss - a.rss)
            .map((r) => (
              <button key={r.key} type="button" tabIndex={-1} className="status-row" onClick={() => onShow(r.key)}>
                <i className={"dot " + r.state} />
                <span className="status-name">{r.name}</span>
                <small>{r.repo}</small>
                <span className="status-num">{r.cpu >= 0.5 ? `${r.cpu.toFixed(0)}%` : ""}</span>
                <span className="status-num">{size(r.rss)}</span>
              </button>
            ))}
          {live.length === 0 && <div className="side-none">{tr("떠 있는 세션이 없다")}</div>}
        </div>
      )}
      {/* 챙길 것이 있을 때만 뜬다. 터미널을 보다가 여기만 흘끗 보면 된다 */}
      {(turn.count > 0 || ciFails > 0) && (
        <button type="button" tabIndex={-1} className="status-turn" title={tr("가장 오래 기다린 세션으로 간다 (⌘⇧J) · 모아서 답하기는 ⌘J")} onClick={onNext}>
          {turn.count > 0 && <b>{tr`내 차례 ${turn.count}`}</b>}
          {turn.count > 0 && (
            <span>
              {turn.name}
              {turn.since > 0 && ` · ${tr`${Math.max(0, Math.floor((Date.now() - turn.since) / 60_000))}분`}`}
            </span>
          )}
          {ciFails > 0 && <em>CI ✗ {ciFails}</em>}
        </button>
      )}
      {/* 한도 막대들은 한 묶음이다. 어디를 눌러도 사용량 화면이 열린다 */}
      {usage && usage.length > 0 && (
      <span className="status-usegrp" title={tr("누르면 모델·프로젝트·세션별 사용량 (⌘⇧U)")} onClick={onUsage}>
      <small className="status-label">{tr("사용")}</small>
      {(["Claude", "Codex"] as const).map((who) => {
        // 쪽마다 아이콘 하나, 첫 한도(5시간)에만 막대, 나머지는 숫자만 "· 68% 9h 49m". 모델별 주간 한도는 모델 이름을 붙인다
        const list = usage.filter((l) => l.name.startsWith("Codex") === (who === "Codex"));
        if (!list.length) return null;
        const account = accountLine(accounts[who === "Codex" ? 1 : 0]);
        return (
          <span key={who} className="status-use">
            <span className={"status-mark " + who.toLowerCase()} title={[who, account].filter(Boolean).join(" · ")}><svg viewBox="0 0 24 24" fill="currentColor" fillRule="evenodd" aria-hidden="true"><path d={MARKS[who]} /></svg></span>
            {list.map((l, i) => (
              <span key={l.name} className={"status-lim" + (l.used >= 90 ? " high" : l.used >= 70 ? " mid" : "")} title={[account, left(l.resets) ? tr`${limitName(l.name)} 한도의 ${l.used.toFixed(0)}%를 썼다 · ${left(l.resets)} 뒤에 다시 찬다` : tr`${limitName(l.name)} 한도의 ${l.used.toFixed(0)}%를 썼다`].filter(Boolean).join("\n")}>
                {i > 0 && <small className="status-dot">·</small>}
                {i === 0 && (
                  <i>
                    <u style={{ width: `${Math.min(100, l.used)}%` }} />
                  </i>
                )}
                <b>{l.used.toFixed(0)}%</b>
                {left(l.resets) && <small>{left(l.resets)}</small>}
                {/^(주간|Weekly) ./.test(l.name) && <small>{l.name.replace(/^\S+ /, "")}</small>} {/* i18n-ok */}
              </span>
            ))}
          </span>
        );
      })}
      </span>
      )}
      {usageWhy && !usage && <span className="status-why" title={usageWhy}>{tr("사용량을 못 받았다")}</span>}
      {(usage || usageWhy) && (
        <button type="button" tabIndex={-1} className="status-refresh" title={tr("사용량 다시 받기")} onClick={onRefresh}>
          ⟳
        </button>
      )}
      <span className="status-gap" />
      <button type="button" tabIndex={-1} className={"status-load" + (over ? " over" : "")} title={tr("Julgi가 띄운 세션들이 쓰는 메모리와 CPU. 누르면 세션별로 본다")} onClick={onToggle}>
        {tr`세션 ${live.length}`} · <b>{size(total)}</b>
        {limit > 0 && <small> / {limit}GB</small>}
        {cpu >= 1 && <span> · CPU {cpu.toFixed(0)}%</span>}
      </button>
      <button type="button" tabIndex={-1} className="status-keys" title={tr("모델·프로젝트·세션별 토큰 사용량 (⌘⇧U)")} onClick={onUsage}>
        {tr("토큰")}
      </button>
      <button type="button" tabIndex={-1} className="status-keys" title={tr("단축키 보기")} onClick={onHelp}>
        <kbd>⌘/</kbd> {tr("키")}
      </button>
    </div>
  );
}
