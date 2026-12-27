import { Open, repoOf, Session, TermState } from "./model";
import { tr } from "./i18n";

type Props = { open: Open[]; states: Record<string, TermState>; byId: Map<string, Session>; nameOf: (key: string) => string; onShow: (key: string) => void };

/** 글에서 0~359의 빛깔을 낸다. 같은 세션, 같은 레포는 늘 같은 빛깔이다 */
export const hue = (text: string) => [...text].reduce((h, c) => Math.imul(h ^ c.codePointAt(0)!, 2654435761) >>> 0, 7) % 360;
export const initial = (name: string) => ([...name.replace(/^[^\p{L}\p{N}]+/u, "")][0] ?? "·").toUpperCase();
/** 집은 여덟 채까지 그린다. 그보다 많은 레포는 마지막 집에 모은다 */
const HOUSES = 8;
const [CX, CY] = [500, 300];

/**
 * 마을: 레포마다 집 한 채, 열린 세션마다 주민 한 명. 주민이 서 있는 곳이 상태다.
 * 나를 기다리면 가운데 광장에 나와 있고, 일하는 중이면 자기 집 앞에서 망치질하고, 쉬면 집 앞에 서 있기만 한다. 주민을 누르면 그 세션으로 간다
 */
export default function Village({ open, states, byId, nameOf, onShow }: Props) {
  const folk = open.map((o) => {
    const st = states[o.key]?.state ?? "";
    return { key: o.key, name: nameOf(o.key), seed: o.sessionId ?? o.key, repo: byId.get(o.sessionId ?? "")?.repo ?? repoOf(o.cwd), at: st === "wait" || st === "ask" || st === "stuck" ? "plaza" : st === "run" || st === "hold" ? "work" : "rest" };
  });
  const names = [...new Set(folk.map((f) => f.repo))];
  const repos = names.length > HOUSES ? [...names.slice(0, HOUSES - 1), tr`그 밖`] : names;
  const houseOf = (repo: string) => (repos.includes(repo) ? repos.indexOf(repo) : repos.length - 1);
  // 집은 광장을 둘러싼 타원 위에 고르게 놓는다. 맨 위에서 시작해 시계 방향
  const spot = (i: number) => {
    const a = -Math.PI / 2 + (i * 2 * Math.PI) / Math.max(repos.length, 1) + (repos.length === 2 ? Math.PI / 2 : 0);
    return [CX + 370 * Math.cos(a), CY - 10 + 195 * Math.sin(a)];
  };
  const plaza = folk.filter((f) => f.at === "plaza");
  if (!folk.length) return <div className="gt-dim vil-none">{tr`마을이 비어 있다. 세션을 열면 주민이 나타난다`}</div>;

  // 한 무리를 가운데 맞춰 줄 세운다. 넷까지는 이름표를 달고 넉넉히, 그보다 많으면 이름표를 떼고 촘촘히 선다(이름은 올리면 보인다)
  const line = (group: typeof folk, cx: number, y: number, wide: number) => {
    const dense = group.length > 4, per = dense ? 7 : 4, gap = dense ? 36 : wide;
    return group.map((f, n) => {
      const row = Math.floor(n / per), inRow = Math.min(per, group.length - row * per);
      return person(f, cx + ((n % per) - (inRow - 1) / 2) * gap, y + row * (dense ? 40 : 50), !dense);
    });
  };
  const person = (f: (typeof folk)[number], x: number, y: number, named = true) => (
    <g key={f.key} className={"vil-p " + f.at} transform={`translate(${x} ${y})`} onClick={() => onShow(f.key)}>
      <title>{`${f.name}\n${f.repo} · ${f.at === "plaza" ? tr`내 차례` : f.at === "work" ? tr`일하는 중` : tr`쉬는 중`}`}</title>
      <ellipse cx="0" cy="17" rx="11" ry="3.5" className="vil-shade" />
      <g className="vil-body">
        <rect x="-8" y="0" width="16" height="16" rx="5" fill={`hsl(${hue(f.repo)} 55% 52%)`} />
        <circle cx="0" cy="-8" r="11" fill={`hsl(${hue(f.seed)} 70% 88%)`} stroke={`hsl(${hue(f.seed)} 45% 40%)`} strokeWidth="1.5" />
        <text x="0" y="-4" textAnchor="middle" className="vil-initial" fill={`hsl(${hue(f.seed)} 50% 28%)`}>
          {initial(f.name)}
        </text>
        {f.at === "work" && <path className="vil-tool" d="M9 6 L19 -6 M15 -9 L22 -3" />}
      </g>
      {f.at === "plaza" && (
        <g className="vil-call">
          <rect x="7" y="-31" width="15" height="17" rx="5" />
          <text x="14.5" y="-18" textAnchor="middle">
            !
          </text>
        </g>
      )}
      {named && (
        <text x="0" y="31" textAnchor="middle" className="vil-name">
          {f.name.length > 9 ? f.name.slice(0, 8) + "…" : f.name}
        </text>
      )}
    </g>
  );

  return (
    <div className="vil">
      <svg viewBox="0 0 1000 640" role="img" aria-label={tr`마을`}>
        <rect x="0" y="0" width="1000" height="640" rx="18" className="vil-grass" />
        {/* 꾸밈: 연못과 나무. 집 자리(타원)와 겹치지 않는 네 귀퉁이 */}
        <ellipse cx="905" cy="575" rx="62" ry="30" className="vil-water" />
        {[[60, 70], [100, 110], [940, 80], [70, 560], [120, 595], [900, 130]].map(([x, y]) => (
          <g key={x + "-" + y}>
            <rect x={x - 3} y={y + 6} width="6" height="14" rx="2" className="vil-trunk" />
            <circle cx={x} cy={y} r="17" className="vil-leaf" />
          </g>
        ))}
        {/* 광장에서 집마다 길 */}
        {repos.map((repo, i) => {
          const [x, y] = spot(i);
          return <line key={repo} x1={CX} y1={CY} x2={x} y2={y} className="vil-road" />;
        })}
        <ellipse cx={CX} cy={CY} rx="175" ry="92" className="vil-plaza" />
        <text x={CX} y={CY - 64} textAnchor="middle" className="vil-sign">
          {plaza.length ? tr`광장 · 내 차례 ${plaza.length}` : tr`광장 · 기다리는 주민 없음`}
        </text>
        {repos.map((repo, i) => {
          const [x, y] = spot(i);
          const here = folk.filter((f) => houseOf(f.repo) === i);
          const h = hue(repo);
          return (
            <g key={repo}>
              <g transform={`translate(${x} ${y})`}>
                <ellipse cx="0" cy="26" rx="62" ry="12" className="vil-shade" />
                <rect x="-36" y="-14" width="72" height="40" rx="4" className="vil-wall" />
                <polygon points="-46,-12 0,-46 46,-12" fill={`hsl(${h} 55% 52%)`} />
                <rect x="-8" y="4" width="16" height="22" rx="2" fill={`hsl(${h} 40% 34%)`} />
                <rect x="14" y="-4" width="14" height="12" rx="2" className="vil-glass" />
                <rect x="-28" y="-4" width="14" height="12" rx="2" className="vil-glass" />
                <text x="0" y="-54" textAnchor="middle" className="vil-repo">
                  {repo.length > 18 ? repo.slice(0, 17) + "…" : repo}
                </text>
              </g>
              {/* 그 집 주민은 집 앞마당에 선다. 일하는 주민이 앞, 쉬는 주민이 뒤 */}
              {line([...here.filter((f) => f.at === "work"), ...here.filter((f) => f.at === "rest")], x, y + 54, 62)}
            </g>
          );
        })}
        {/* 나를 기다리는 주민은 광장에 나와 있다 */}
        {line(plaza, CX, CY - 18, 70)}
      </svg>
      <div className="vil-key">
        <span className="plaza">{tr`광장에 나와 있으면 내 차례`}</span>
        <span className="work">{tr`집 앞에서 망치질하면 일하는 중`}</span>
        <span>{tr`집 앞에 서 있기만 하면 쉬는 중`}</span>
        <span>{tr`누르면 그 세션으로 간다`}</span>
      </div>
    </div>
  );
}
