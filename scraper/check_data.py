"""関東大会データ(data/confirmed/*.json)の機械的な整合性チェック。

スキーマ検証(jsonschema)では拾えない、レビューで繰り返し指摘された種類の誤りを毎回確実に検出する。
CI(.github/workflows/validate.yml)とローカルの両方で実行する:

    python3 scraper/check_data.py

チェック項目:
  brackets   文字列中の括弧の不釣り合い(例: 「駒澤大学」」)
  board_sum  対戦表の各行の勝数(rows[].wins)が、その行のスコア合計と一致するか
  pair_sum   対戦表の各対戦で、双方のスコアの合計が盤数(その表で最も多い合計値)になるか
  rikkyo     団体戦の rikkyo_result(勝点・勝数・順位)が対戦表の立教の行と一致するか

公式表そのものに食い違いがある(不戦敗等)など、確認済み・既知のものは
scraper/check_data_exceptions.json に登録して除外する。新しく出てきたものだけを失敗にする。
"""
import json
import sys
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data" / "confirmed"
EXCEPTIONS = Path(__file__).resolve().parent / "check_data_exceptions.json"

BRACKETS = [("「", "」"), ("『", "』"), ("（", "）"), ("(", ")"), ("【", "】"), ("［", "］"), ("[", "]")]
EPS = 1e-9


def walk_strings(obj, path=""):
    if isinstance(obj, str):
        yield path, obj
    elif isinstance(obj, dict):
        for k, v in obj.items():
            yield from walk_strings(v, f"{path}.{k}" if path else k)
    elif isinstance(obj, list):
        for i, v in enumerate(obj):
            yield from walk_strings(v, f"{path}[{i}]")


def bracket_ok(s: str) -> bool:
    for o, c in BRACKETS:
        depth = 0
        for ch in s:
            if ch == o:
                depth += 1
            elif ch == c:
                depth -= 1
                if depth < 0:
                    return False
        if depth != 0:
            return False
    return True


def event_key(season: str, e: dict) -> str:
    """例外登録用のイベント識別子: 年度|半期|級(または大会名)"""
    return "|".join([season, e.get("season_half") or "-", e.get("division") or e.get("name") or "-"])


def check_file(f: Path) -> list[tuple[str, str]]:
    """(例外照合用キー, 表示メッセージ) のリスト"""
    data = json.loads(f.read_text())
    season = data.get("season", f.stem)
    out: list[tuple[str, str]] = []

    for path, s in walk_strings(data):
        if not bracket_ok(s):
            out.append((f"{season}|brackets|{path}", f"括弧の不釣り合い {path}: {s!r}"))

    for e in data.get("events", []):
        t = e.get("kanto_table")
        if not t:
            continue
        ek = event_key(season, e)
        rows = t.get("rows", [])
        by_seed = {r["seeding"]: r for r in rows}
        seeds = [r["seeding"] for r in rows]

        # board_sum: 勝数 = スコア合計
        for r in rows:
            w = r.get("wins")
            if w is None:
                continue
            total = sum(v for v in r["scores"] if v is not None)
            if abs(w - total) > EPS:
                out.append((f"{ek}|board_sum|{r['team']}",
                            f"{ek}: {r['team']} の勝数 {w:g} がスコア合計 {total:g} と一致しない"))

        # pair_sum: 双方のスコア合計 = 盤数。scores は表の列順(=seeding の並び順)に対応
        pairs = []
        for i, si in enumerate(seeds):
            for j, sj in enumerate(seeds):
                if j <= i:
                    continue
                a = by_seed[si]["scores"][j] if j < len(by_seed[si]["scores"]) else None
                b = by_seed[sj]["scores"][i] if i < len(by_seed[sj]["scores"]) else None
                if a is not None and b is not None:
                    pairs.append((by_seed[si]["team"], by_seed[sj]["team"], a, b))
        if pairs:
            boards = Counter(round(a + b, 6) for _, _, a, b in pairs).most_common(1)[0][0]
            for ta, tb, a, b in pairs:
                if abs(a + b - boards) > EPS:
                    out.append((f"{ek}|pair_sum|{ta}|{tb}",
                                f"{ek}: {ta} {a:g} - {b:g} {tb} の合計が盤数 {boards:g} にならない"))

        # rikkyo: rikkyo_result と表の立教の行
        rr = e.get("rikkyo_result") or {}
        rk = next((r for r in rows if "立教" in r["team"]), None)
        if rk and rr:
            for field, tfield, label in (("points", "points", "勝点"), ("board_wins", "wins", "勝数"), ("rank", "rank", "順位")):
                v, tv = rr.get(field), rk.get(tfield)
                if v is not None and tv is not None and abs(v - tv) > EPS:
                    out.append((f"{ek}|rikkyo|{field}",
                                f"{ek}: 立教の{label} rikkyo_result={v:g} と対戦表={tv:g} が一致しない"))
    return out


def main() -> int:
    exceptions = json.loads(EXCEPTIONS.read_text()) if EXCEPTIONS.exists() else []
    known = {x["key"] for x in exceptions}
    found_keys = set()
    failures = []
    for f in sorted(DATA.glob("*.json")):
        for key, msg in check_file(f):
            found_keys.add(key)
            if key not in known:
                failures.append(f"{f.name}: {msg}\n    (既知として除外するなら check_data_exceptions.json に key={key!r})")
    stale = sorted(known - found_keys)
    for k in stale:
        print(f"note: 例外 {k!r} はもう該当しない(直ったなら check_data_exceptions.json から削除)")
    if failures:
        print("\n".join(failures))
        print(f"\n{len(failures)} 件の新しい不整合")
        return 1
    print(f"OK: データ整合性チェック通過(既知の例外 {len(known & found_keys)} 件を除外)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
