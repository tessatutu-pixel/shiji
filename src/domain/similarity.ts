/**
 * 活动名称相似度（确定性规则，不依赖 AI）。
 * 用于：推荐计划与实际活动的关联、查找「相同或相似活动」的历史耗时。
 */

/** 不携带活动含义的语气、时态用字。 */
const STOP_CHARS = new Set('了的完在刚才着过啊呀吧呢嘛好'.split(''));

function charSet(name: string): Set<string> {
  const chars = [...name.toLowerCase()].filter((c) => /[\p{L}\p{N}]/u.test(c));
  const meaningful = chars.filter((c) => !STOP_CHARS.has(c));
  return new Set(meaningful.length ? meaningful : chars);
}

/**
 * 重叠系数：共有的字 ÷ 较短名称的字数，取值 0–1。
 * 「策划案」与「写完派对策划案了」得 1；「开会」与「开车」得 0.5。
 */
export function similarity(a: string, b: string): number {
  const x = charSet(a);
  const y = charSet(b);
  const small = x.size <= y.size ? x : y;
  const large = small === x ? y : x;
  if (small.size === 0) return 0;
  let shared = 0;
  for (const c of small) if (large.has(c)) shared++;
  return shared / small.size;
}

/**
 * 达到这个相似度才认为是「相似活动」。
 * 取得偏严：三个字的名称必须全部出现才算相似，「看论文」与「写论文」、「吃午饭」与「吃晚饭」
 * 只差一个字但往往是两件事，混在一起会让历史耗时失真。
 */
export const SIMILAR_THRESHOLD = 0.7;

/** 用于分组统计的名称归一化：去首尾空白、压缩空格、忽略大小写。 */
export function normalizeName(name: string): string {
  return name.trim().replace(/\s+/g, ' ').toLowerCase();
}
