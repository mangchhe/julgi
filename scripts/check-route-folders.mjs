// rankFolders의 문턱: 레포 이름이 나오면 인정, 세션 제목에서만 맞은 것은 낱말 둘 넘게일 때만
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

// 앱 코드는 확장자 없이 서로 부른다("./model"). 여기서만 .ts를 붙여 찾는다
registerHooks({
  resolve(spec, ctx, next) {
    try {
      return next(spec, ctx);
    } catch (e) {
      if (spec.startsWith(".") && !/\.[a-z]+$/.test(spec)) return next(spec + ".ts", ctx);
      throw e;
    }
  },
});
const { rankFolders } = await import("../src/route.ts");

const folders = [
  { repo: "plot-backend", cwd: "/r/plot-backend", text: "매칭 정리 배포 확인 결함 수정 정리 로그" },
  { repo: "game", cwd: "/r/game", text: "스킬 연출 정리 확인 아트 모션" },
  { repo: "julgi", cwd: "/r/julgi", text: "자동 재움 빈 칸 수정" },
];
const top = (t) => rankFolders(t, folders)[0];

assert.equal(top("plot-backend 로그 봐 줘")?.folder.repo, "plot-backend");
assert.equal(top("plot-backend 로그 봐 줘")?.named, true);
// 흔한 낱말 하나("정리")만 겹치는 레포 밖 일은 어느 레포도 고르지 않는다
assert.equal(top("작년·올해 이슈 트래커와 위키를 뒤져서 내가 한 일 정리해 줘"), undefined);
assert.equal(top("DB 연결해 봐"), undefined);
// 제목에서 다른 낱말 둘이 맞으면 추측으로 인정한다
assert.equal(top("스킬 연출 다시 봐 줘")?.folder.repo, "game");
assert.equal(top("스킬 연출 다시 봐 줘")?.named, false);
console.log("route folders ok");
