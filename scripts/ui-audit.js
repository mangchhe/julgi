// 화면에서 잘리거나 넘친 것을 찾는다. 브라우저에서 띄운 화면(npm run dev → http://localhost:1420/?open&two…)의
// 콘솔에 이 파일을 통째로 붙여 넣으면 uiAudit()가 생기고, 부르면 걸린 것들의 목록을 돌려준다.
// 찾는 것 둘:
//   cut      글이 든 요소가 조상의 경계(overflow: hidden)에 걸려 가로로 일부만 보인다. 알약이나 단추가 반쯤 잘린 것
//   noDots   글이 제 칸보다 길어 잘렸는데 말줄임표(…)가 없다
// 일부러 그런 것(가로로 미는 줄, 터미널, 코드)은 뺀다.
window.uiAudit = function uiAudit() {
  const skip = ".xterm, pre, code, .rv-code, .fv-code, .places, .keys, .spaces, .chips, canvas, svg, .rv-diff, .pr-diff, [class*=scroll]";
  const text = (el) => [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
  const name = (el) => (el.className && typeof el.className === "string" ? "." + el.className.trim().split(/\s+/).join(".") : el.tagName.toLowerCase());
  const where = (el) => [el.parentElement?.parentElement, el.parentElement, el].filter(Boolean).map(name).join(" > ");
  const out = [];
  for (const el of document.querySelectorAll("body *")) {
    if (el.closest(skip)) continue;
    const cs = getComputedStyle(el);
    if (cs.display === "none" || cs.visibility === "hidden" || Number(cs.opacity) === 0) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2 || r.bottom < 0 || r.top > innerHeight) continue;
    if (!text(el)) continue;
    // 말줄임표 없이 잘린 글
    if (cs.overflowX !== "visible" && cs.textOverflow !== "ellipsis" && el.scrollWidth > el.clientWidth + 1 && !/auto|scroll/.test(cs.overflowX)) out.push({ kind: "noDots", where: where(el), text: el.textContent.trim().slice(0, 30) });
    // 조상 경계에 걸려 일부만 보이는 요소. 제 글을 말줄임표로 줄이는 요소는 괜찮다
    if (cs.textOverflow === "ellipsis") continue;
    for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
      const ps = getComputedStyle(p);
      if (/auto|scroll/.test(ps.overflowX)) break;
      if (!/hidden|clip/.test(ps.overflowX)) continue;
      if (ps.textOverflow === "ellipsis") break;
      const pr = p.getBoundingClientRect();
      const cutRight = r.right - pr.right;
      const cutLeft = pr.left - r.left;
      if ((cutRight > 2 && r.left < pr.right - 2) || (cutLeft > 2 && r.right > pr.left + 2)) out.push({ kind: "cut", where: where(el), text: el.textContent.trim().slice(0, 30), by: name(p), px: Math.round(Math.max(cutRight, cutLeft)) });
      break;
    }
  }
  // 같은 자리의 것은 한 번만
  const seen = new Set();
  return out.filter((o) => !seen.has(o.kind + o.where) && seen.add(o.kind + o.where));
};
