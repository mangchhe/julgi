#!/bin/bash
# 폰 화면을 진짜 아이폰 사파리(시뮬레이터)로 찍는다. 크롬에서는 안 보이는 것(자판, 그림 글자, 안전 영역)을 볼 때 쓴다.
#   bash scripts/phone-shots.sh <그림을 둘 폴더> home= new=#new term='&open=term' ...
# 이름=주소 뒤에 붙일 것. 열 수 있는 화면은 scripts/phone-mock.mjs 의 opens 에 있다. 손가락으로 누르는 것은 흉내 내지 못한다.
set -eu
out=$1; shift
id=$(xcrun simctl list devices available | grep -m1 -oE 'iPhone [^(]+\([0-9A-F-]{36}\)' | grep -oE '[0-9A-F-]{36}')
node "$(dirname "$0")/phone-mock.mjs" 1431 >/dev/null & mock=$!
booted=$(xcrun simctl list devices booted | grep -c "$id" || true)
trap 'kill $mock; [ "$booted" = 1 ] || xcrun simctl shutdown "$id"' EXIT
[ "$booted" = 1 ] || { xcrun simctl boot "$id"; xcrun simctl bootstatus "$id" >/dev/null; }
xcrun simctl openurl "$id" "http://localhost:1431/?t=x"; sleep 8
for one in "$@"; do
  xcrun simctl openurl "$id" "http://localhost:1431/?t=x&v=$RANDOM${one#*=}"; sleep 7
  xcrun simctl io "$id" screenshot "$out/${one%%=*}.png" >/dev/null 2>&1
  echo "$out/${one%%=*}.png"
done
