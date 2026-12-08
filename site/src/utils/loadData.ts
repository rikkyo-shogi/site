import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

export interface RikkyoResult {
  rank: number | null;
  wins: number | null;
  losses: number | null;
  /** 勝点(チームマッチの勝利数) */
  points: number | null;
  /** 勝数(個人戦局の合計勝利数) */
  board_wins?: number | null;
  promotion: '昇級' | '降級' | null;
  note: string;
  /** 特筆したい出来事(例: 3年ぶりに勝ち点を獲得)。note より目立たせ、節目バナーよりは控えめに表示 */
  highlight?: string | null;
}

export interface RikkyoPlayer {
  name: string;
  grade: number | null;
  best_result: string | null;
  rank: number | null;
}

export interface BbsMatch {
  opponent: string;
  rikkyo_score: number | null;
  opponent_score: number | null;
  result: '勝ち' | '負け' | '引分';
  round: string | null;
  note: string | null;
  walkover: { win: number; loss: number } | null;
}

export interface BbsPlayer {
  name: string;
  result: string | null;
  wins: number | null;
  losses: number | null;
  board: string | null;
}

export interface KantoTableRow {
  seeding: number;
  team: string;
  scores: (number | null)[];
  wins: number | null;
  points: number | null;
  rank: number | null;  // integer
  promotion: '昇級' | '降級' | null;
}

export interface KantoTable {
  division: string;
  teams: string[];
  team_abbrevs: string[];
  rows: KantoTableRow[];
}

export interface ScheduleDay {
  day: number;
  date: string | null;
  venue: string | null;
}

export interface BbsDetail {
  source_url: string;
  is_official: boolean;
  opponents: string[];
  matches: BbsMatch[];
  players: BbsPlayer[];
  comment: string;
}

export interface Event {
  level: 'regional' | 'national';
  type: 'team' | 'individual';
  name: string;
  division: string | null;
  season_half: 'spring' | 'autumn' | null;
  date: string | null;
  venue: string | null;
  source_url: string;
  source_type: string;
  rikkyo_present: boolean;
  rikkyo_result: RikkyoResult | null;
  rikkyo_players: RikkyoPlayer[];
  national_qualification: string | null;
  /** その大会について部が書いた記事(部の note 等)のURL */
  article_url?: string | null;
  bbs_detail: BbsDetail | null;
  kanto_table: KantoTable | null;
  schedule: ScheduleDay[] | null;
  confidence: 'auto' | 'confirmed';
  /** 実行時に付与(JSONには無い)。A級昇級など特筆すべき節目。annotateMilestones() 参照 */
  milestone?: PromotionMilestone;
}

export interface PromotionMilestone {
  /** 見出し文言 例: "24年ぶりのA級昇級" */
  headline: string;
  season: string;
  season_label: string;
  /** 節目となった半期 例: "秋季"(トップ等の告知で「令和8年度 秋季」と示すため) */
  half_label: string;
}

export interface SeasonData {
  season: string;
  season_label: string;
  note?: string | null;
  /** 団体戦が開催されなかった半期(新型コロナによる中止等)。グラフの「開催なし」表示に使う */
  team_not_held_halves?: ('spring' | 'autumn')[];
  events: Event[];
  /** 実行時付与(JSONには持たない): 団体戦が開催されたが立教が出場しなかった半期(rikkyo_present:false の団体戦) */
  team_absent_halves?: ('spring' | 'autumn')[];
}

const CONFIRMED_DIR = join(process.cwd(), '..', 'data', 'confirmed');

/** 年度キー(H21/R08等)を比較可能な数値にする。令和>平成、数字昇順。 */
function seasonSortRank(s: string): number {
  const m = s.match(/^(R|H)(\d+)$/i);
  if (!m) return 0;
  const era = m[1].toUpperCase() === 'R' ? 2000 : 1000;
  return era + parseInt(m[2]);
}

export async function loadAllSeasons(): Promise<SeasonData[]> {
  let files: string[] = [];
  try {
    files = await readdir(CONFIRMED_DIR);
  } catch {
    return [];
  }

  const seasons: SeasonData[] = [];
  for (const file of files.filter(f => f.endsWith('.json'))) {
    const content = await readFile(join(CONFIRMED_DIR, file), 'utf-8');
    const data = JSON.parse(content) as SeasonData;
    // 立教が不出場だった団体戦の半期は、表示からは除くがグラフの「不出場」表示に使う
    data.team_absent_halves = data.events
      .filter(e => e.type === 'team' && e.rikkyo_present === false && e.season_half != null)
      .map(e => e.season_half as 'spring' | 'autumn');
    // rikkyo_present=true のイベントのみ表示
    data.events = data.events.filter(e => e.rikkyo_present !== false);
    // 秋季→春季の順(新しいほど上)
    const halfOrder = (h: string | null) => h === 'autumn' ? 0 : h === 'spring' ? 1 : 2;
    data.events.sort((a, b) => halfOrder(a.season_half) - halfOrder(b.season_half));
    seasons.push(data);
  }

  // 年度の新しい順(和暦→令和>平成、数字の降順)
  seasons.sort((a, b) => seasonSortRank(b.season) - seasonSortRank(a.season));

  annotateMilestones(seasons);
  return seasons;
}

/** 年度コード → 西暦年度(H01=1989, R01=2019, R08=2026) */
export function seasonToYear(s: string): number | null {
  const m = s.match(/^(R|H)(\d+)$/i);
  if (!m) return null;
  return (m[1].toUpperCase() === 'R' ? 2018 : 1988) + parseInt(m[2]);
}

/**
 * A級への昇級(B1級で「昇級」)に、前回A級に在籍していた半期から何年ぶりのA級昇級かを付与する。
 * あわせて、A級で優勝(1位)・準優勝(2位)した半期にも節目(「A級準優勝（2位）」等)を付与する。
 * 年数 = 復帰する半期(昇級の次の半期)の年度 − 最後にA級に在籍した半期の年度。
 * 例: 最後のA級在籍 H15秋(2003) → R08秋にB1で昇級 → R09春(2027)にA級 = 24年ぶり。
 * 前回のA級在籍が収録データに無い場合は付与しない。ただし未収録年度(H17〜H20 等)を跨ぐ場合は
 * 間のA級在籍を検出できず年数が過大になりうる。新たに付与される年数は外部ソースで裏取りすること。
 */
function annotateMilestones(seasons: SeasonData[]): void {
  const ordered = [...seasons].sort((a, b) => seasonSortRank(a.season) - seasonSortRank(b.season));
  const halfOrder = (h: string | null) => (h === 'spring' ? 0 : 1);
  let lastA: { season: SeasonData; half: 'spring' | 'autumn' } | null = null;
  for (const s of ordered) {
    const events = s.events
      .filter(e => e.type === 'team' && e.level === 'regional' && e.division != null && e.season_half != null)
      .sort((a, b) => halfOrder(a.season_half) - halfOrder(b.season_half));
    for (const e of events) {
      const level = DIVISION_TABLE[e.division!]?.level;
      if (level === 5) {
        lastA = { season: s, half: e.season_half! };
        // A級での優勝・準優勝(2位)はA級昇級と同格以上の快挙なので、同じ節目バナーで強調する
        const rank = e.rikkyo_result?.rank;
        if (rank === 1 || rank === 2) {
          e.milestone = {
            headline: rank === 1 ? 'A級優勝' : 'A級準優勝（2位）',
            season: s.season,
            season_label: s.season_label,
            half_label: e.season_half === 'autumn' ? '秋季' : '春季',
          };
        }
        continue;
      }
      if (level !== 4 || e.rikkyo_result?.promotion !== '昇級' || !lastA) continue;
      const y0 = seasonToYear(lastA.season.season);
      const y = seasonToYear(s.season);
      if (y0 == null || y == null) continue;
      const returnYear = e.season_half === 'autumn' ? y + 1 : y;   // 昇級の次の半期
      if (returnYear - y0 < 2) continue;
      e.milestone = {
        headline: `${returnYear - y0}年ぶりのA級昇級`,
        season: s.season,
        season_label: s.season_label,
        half_label: e.season_half === 'autumn' ? '秋季' : '春季',
      };
    }
  }
}

/** 最新年度に節目(milestone)があればそれを返す。トップ/結果ページのお知らせ表示用 */
export function latestMilestone(seasons: SeasonData[]): PromotionMilestone | null {
  const latest = seasons[0];
  if (!latest) return null;
  // events は loadAllSeasons() で秋→春(新しい順)に並べ替え済みなので、同じ年度に節目が2つあっても新しい方が選ばれる
  return latest.events.find(e => e.milestone)?.milestone ?? null;
}

// ==== 現役団体戦 昇降級推移(LeagueTrend)用の集計 ====

// 級の正規化テーブル。
// 関東学生団体戦のリーグは下から C2 < C1 < B2 < B1 < A の5段階。
// 縦軸数値(level)は下位=小・上位=大 に割り当てる(C2=1 … A=5)。
//
// 【単一「C級」時代(H21〜H22)の扱い ― 実データに基づく判断】
//   H21春・H22秋のデータは division="C級"(C1/C2 に分割される前の単一クラス)。
//   実データ上、立教は H22秋「C級」→ H23春「C2級」へ昇降級の記録なしに連続移動しており、
//   分割後の最下位クラス C2 と地続きである。したがって旧「C級」は C2 と同じ level=1 とみなす。
//   表示ラベルは実態に合わせ "C" とし、生の division 値はツールチップ側で補足する。
// 【表記ゆれ】
//   R08春は "B級2組"(= B2級 の別表記)。"B級1組"="B1級" 等も含め表記ゆれをここで吸収する。
const DIVISION_TABLE: Record<string, { level: number; label: string }> = {
  'A級':    { level: 5, label: 'A' },
  'B1級':   { level: 4, label: 'B1' },
  'B級1組': { level: 4, label: 'B1' },
  'B2級':   { level: 3, label: 'B2' },
  'B級2組': { level: 3, label: 'B2' },
  'C1級':   { level: 2, label: 'C1' },
  'C級1組': { level: 2, label: 'C1' },
  'C2級':   { level: 1, label: 'C2' },
  'C級2組': { level: 1, label: 'C2' },
  'C級':    { level: 1, label: 'C' },  // 分割前の単一C級 → C2相当(上記コメント参照)
};

/** 縦軸の数値 → リーグ名ラベル(y軸目盛りの表示に使う) */
export const LEAGUE_AXIS_LABELS: Record<number, string> = {
  1: 'C2', 2: 'C1', 3: 'B2', 4: 'B1', 5: 'A',
};

export interface LeagueTrendPoint {
  season: string;                        // "H21"
  season_half: 'spring' | 'autumn';
  label: string;                         // "H21春"
  division: string;                      // 生の値 "C級" "B級2組" 等
  division_label: string;                // 正規化ラベル "C2" 等
  level: number;                         // 縦軸数値 1..5
  rank: number | null;
  promotion: '昇級' | '降級' | null;
  champion: boolean;                     // rank===1(優勝)
}

/**
 * 時系列スロット。point===null はデータの無い半期。
 * known===true(年度ファイルが存在する)なら、隣接スロットと直線で繋いで表示する
 * (例: R02=コロナで開催なし、等)。known===false(年度ファイル自体が無い、未収集期間)
 * のスロットは前後と線を繋がない(描画側 LeagueTrend.astro 参照)。
 */
export interface LeagueTrendSlot {
  season: string;
  season_half: 'spring' | 'autumn';
  label: string;
  point: LeagueTrendPoint | null;
  known: boolean;
  /**
   * point===null の理由。'absent'=大会はあったが立教は不出場(rikkyo_present:false の団体戦あり)、
   * 'not_held'=season.team_not_held_halves にその半期がある(新型コロナによる中止等)、null=不明・未収集
   */
  missing_reason: 'absent' | 'not_held' | null;
}

const halfLabel = (h: 'spring' | 'autumn') => (h === 'spring' ? '春' : '秋');

/**
 * type:'team' かつ立教が登場するイベントから、シーズン別の所属リーグを時系列化する。
 * 各年度の春/秋の全スロットを古い順に並べ、団体戦の結果が無い半期は point=null にする。
 * 両端のデータ無し期間(範囲外)は軸に含めない。
 * seasons を渡せば再読み込みせずに集計する(省略時は loadAllSeasons() を呼ぶ)。
 */
export async function loadLeagueTrend(seasons?: SeasonData[]): Promise<LeagueTrendSlot[]> {
  seasons ??= await loadAllSeasons();
  // H01〜H13の「BI級」「CII級」等は B1級/C2級等と同義であることを確認済み(表記はdata側で正規化済み)。
  // loadAllSeasons は新しい順に整列済みなので、反転して古い順(H01春 →)にする
  const ordered = [...seasons].sort((a, b) => seasonSortRank(a.season) - seasonSortRank(b.season));

  // (season, half) -> その半期の主たる団体戦の順位
  const points = new Map<string, LeagueTrendPoint>();
  for (const s of ordered) {
    for (const e of s.events) {
      if (e.type !== 'team' || !e.rikkyo_present) continue;
      if (e.division == null || e.season_half == null) continue;
      const rr = e.rikkyo_result;
      if (!rr || rr.rank == null) continue;   // 順位のある本結果のみ(「N日目結果」等は除外)
      const norm = DIVISION_TABLE[e.division];
      if (!norm) continue;                     // 未知の級表記はテーブル追加まで集計対象外
      const key = `${s.season}:${e.season_half}`;
      if (points.has(key)) continue;           // 同一半期に複数該当したら先勝ち
      points.set(key, {
        season: s.season,
        season_half: e.season_half,
        label: `${s.season}${halfLabel(e.season_half)}`,
        division: e.division,
        division_label: norm.label,
        level: norm.level,
        rank: rr.rank,
        promotion: rr.promotion,
        champion: rr.rank === 1,
      });
    }
  }

  // 全年度を 春→秋 で展開(欠測の可視化のため、データの無い半期も軸に残す)。
  // data/confirmed/ にファイル自体が無い年度(例: H14〜H20)も、隣接年度と同じ元号なら
  // ダミー年度として挟み、グラフ上に空白期間として表示する(実際に何年分抜けているか分かるように)。
  const seasonsWithGaps: { season: string; known: boolean }[] = [];
  for (let i = 0; i < ordered.length; i++) {
    seasonsWithGaps.push({ season: ordered[i].season, known: true });
    if (i + 1 >= ordered.length) continue;
    const cur = ordered[i].season.match(/^(R|H)(\d+)$/i);
    const next = ordered[i + 1].season.match(/^(R|H)(\d+)$/i);
    if (!cur || !next || cur[1].toUpperCase() !== next[1].toUpperCase()) continue;
    const era = cur[1].toUpperCase();
    for (let n = parseInt(cur[2]) + 1; n < parseInt(next[2]); n++) {
      seasonsWithGaps.push({ season: `${era}${String(n).padStart(2, '0')}`, known: false });
    }
  }

  const bySeason = new Map(ordered.map(s => [s.season, s]));
  const missingReason = (season: string, half: 'spring' | 'autumn'): LeagueTrendSlot['missing_reason'] => {
    const s = bySeason.get(season);
    if (!s || points.has(`${season}:${half}`)) return null;
    if (s.team_absent_halves?.includes(half)) return 'absent';
    return s.team_not_held_halves?.includes(half) ? 'not_held' : null;
  };
  const allSlots: Omit<LeagueTrendSlot, 'point'>[] = [];
  for (const s of seasonsWithGaps) {
    for (const half of ['spring', 'autumn'] as const) {
      allSlots.push({
        season: s.season, season_half: half, label: `${s.season}${halfLabel(half)}`, known: s.known,
        missing_reason: missingReason(s.season, half),
      });
    }
  }

  const hasData = (slot: { season: string; season_half: string }) =>
    points.has(`${slot.season}:${slot.season_half}`);
  const first = allSlots.findIndex(hasData);
  if (first === -1) return [];
  let last = allSlots.length - 1;
  while (last > first && !hasData(allSlots[last])) last--;

  return allSlots.slice(first, last + 1).map(slot => ({
    ...slot,
    point: points.get(`${slot.season}:${slot.season_half}`) ?? null,
  }));
}

// ==== 社団戦(東将連)データ ====
// 関東学生団体戦とは名前空間を分離(data/shadan/**)。

export interface ShadanLeagueTableRow {
  seeding: number;
  team: string;
  scores: (number | null)[];
  wins: number | null;
  points: number | null;
  rank: number | null;
  promotion: '昇級' | '降級' | null;
}

export interface ShadanLeagueTable {
  division: string;
  teams: string[];
  team_abbrevs?: string[];
  rows: ShadanLeagueTableRow[];
}

export interface ShadanTeam {
  team_id: string;
  team_name: string;
  kai: number;
  division: string;
  rank: number | null;
  points: number | null;
  wins: number | null;
  /** null=残留(開催中は未確定)、調整=◆調整圏(自動昇降ではない調整枠) */
  promotion: '昇級' | '降級' | '調整' | null;
  source_type: string;
  source_url: string;
  league_table: ShadanLeagueTable | null;
  note?: string;
}

export interface ShadanSeason {
  kai: number;
  season: string;
  season_label: string;
  /** 'ongoing' = 開催中の途中経過。省略時は最終結果 */
  status?: 'ongoing' | 'final';
  /** 年度全体の補足(例: 第1節終了時点の途中経過) */
  note?: string;
  source?: {
    hub_url?: string;
    ichiran_pdf?: string;
    league_pdf?: string[];
  };
  teams: ShadanTeam[];
}

const SHADAN_CONFIRMED_DIR = join(process.cwd(), '..', 'data', 'shadan', 'confirmed');

/** 社団戦の年度別データを新しい回(kai)順に返す。ディレクトリが無ければ空配列。 */
export async function loadShadanSeasons(): Promise<ShadanSeason[]> {
  let files: string[] = [];
  try {
    files = await readdir(SHADAN_CONFIRMED_DIR);
  } catch {
    return [];
  }
  const seasons: ShadanSeason[] = [];
  for (const file of files.filter(f => f.endsWith('.json'))) {
    const content = await readFile(join(SHADAN_CONFIRMED_DIR, file), 'utf-8');
    seasons.push(JSON.parse(content) as ShadanSeason);
  }
  seasons.sort((a, b) => b.kai - a.kai);
  return seasons;
}

// 個人レーティング推移(本人の同意を得た部員のみ。ROADMAP §2-2)

export interface ShadanPlayerHistoryPoint {
  kai: number;
  season: string;
  season_label: string;
  team: string;
  division: string | null;
  rating: number;
  games: number;
  source_url: string;
}

export interface ShadanPlayer {
  player_id: string;
  name: string;
  consent: string;
  history: ShadanPlayerHistoryPoint[];
}

const SHADAN_PLAYERS_DIR = join(process.cwd(), '..', 'data', 'shadan', 'players');

/** 公開同意者の個人レーティング推移を返す。ディレクトリが無ければ空配列。reg_no は公開ページに出さない。 */
export async function loadShadanPlayers(): Promise<ShadanPlayer[]> {
  let files: string[] = [];
  try {
    files = await readdir(SHADAN_PLAYERS_DIR);
  } catch {
    return [];
  }
  const withRegNo: (ShadanPlayer & { reg_no: number })[] = [];
  for (const file of files.filter(f => f.endsWith('.json'))) {
    const content = await readFile(join(SHADAN_PLAYERS_DIR, file), 'utf-8');
    withRegNo.push(JSON.parse(content) as ShadanPlayer & { reg_no: number });
  }
  // 表示順はreg_no昇順(ページ自体には reg_no を出さない)
  withRegNo.sort((a, b) => a.reg_no - b.reg_no);
  return withRegNo.map(({ reg_no, ...player }) => player);
}

export function isHighlight(event: Event): boolean {
  if (event.type === 'team') {
    const rank = event.rikkyo_result?.rank;
    return rank != null && rank <= 3;
  }
  return (event.rikkyo_players ?? []).some(
    p => p.rank != null && p.rank <= 3 ||
         ['優勝', '準優勝', '第三位'].includes(p.best_result ?? '')
  );
}
