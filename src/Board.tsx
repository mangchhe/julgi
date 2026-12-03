import { useEffect, useRef, useState } from "react";
import Hint from "./Hint";
import { ProgressLines } from "./Threads";
import { Progress, STATE_LABEL, ago } from "./model";
import { tr } from "./i18n";

export type Card = { key: string; name: string; repo: string; state: string; since: number; progress?: Progress; memory?: string };

/**
 * 한눈에 보기 (⌘R). 열린 세션마다 카드 하나: 상태와, 무엇을 하고 어디까지 왔는지를 쉬운 말로.
 * 터미널을 읽지 않고도 여러 세션이 각각 뭘 하는지 본다. 카드를 고르면 그 세션 칸으로 간다
 */
export default function Board({ cards, onPick, onClose }: { cards: Card[]; onPick: (key: string) => void; onClose: () => void }) {
  const [at, setAt] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => box.current?.focus(), []);
  const pos = Math.min(at, cards.length - 1);
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") return onClose();
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    if (step && cards.length) return e.preventDefault(), setAt((pos + step + cards.length) % cards.length);
    if (e.key === "Enter" && cards[pos]) return onPick(cards[pos].key), onClose();
  };
  return (
    <div className="pal-back wide" onMouseDown={onClose}>
      <div className="bd" ref={box} tabIndex={-1} onMouseDown={(e) => e.stopPropagation()} onKeyDown={onKey}>
        {cards.length === 0 && <p className="bd-empty">{tr`열린 세션이 없다`}</p>}
        <div className="bd-grid">
          {cards.map((c, i) => (
            <button key={c.key} type="button" tabIndex={-1} className={"bd-card st-" + (c.state || "none") + (i === pos ? " on" : "")} onClick={() => (onPick(c.key), onClose())}>
              <div className="bd-head">
                <b>{c.name}</b>
                <small>
                  {c.repo} · {STATE_LABEL[c.state] ?? tr`쉬는 중`}
                  {c.since > 0 && ` · ${ago(c.since / 1000)}`}
                </small>
              </div>
              {c.progress ? <ProgressLines p={c.progress} /> : c.memory ? <p className="bd-memo">{c.memory}</p> : <p className="bd-memo muted">{tr`아직 요약이 없다. 답을 한 번 끝내면 생긴다`}</p>}
            </button>
          ))}
        </div>
        <Hint text={tr`←→ 고르기 · Enter 그 세션으로 · ⌘R 또는 Esc 닫기`} />
      </div>
    </div>
  );
}
