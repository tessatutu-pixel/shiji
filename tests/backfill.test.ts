import { describe, expect, it } from 'vitest';
import { addManualActivity, restoreActivityTimes, updateActivity } from '../src/domain/activities';
import { MAGNET, STEP, gapsOn, nearestEdge, neighborEdges, nextSegment, setEndClock, setStartClock, snapMove, snapTime, stepTime } from '../src/domain/backfill';
import { emptyDatabase } from '../src/domain/db';
import type { Database } from '../src/domain/types';
import { MIN, act, at, day, log } from './helpers';

/** 手动补记若干段，ID 为 b1、b2…… */
function manual(entries: Array<[number, number, string]>, db: Database = emptyDatabase()): Database {
  for (const [start, end, name] of entries) {
    db = addManualActivity(db, { name, start, end }, end, `b${Object.keys(db.activities).length + 1}`);
  }
  return db;
}

describe('取整与吸附', () => {
  it('取整到 10 分钟', () => {
    expect(snapTime(at(5, 10, 4), day(5))).toBe(at(5, 10, 0));
    expect(snapTime(at(5, 10, 5), day(5))).toBe(at(5, 10, 10));
    expect(snapTime(at(5, 10, 16), day(5))).toBe(at(5, 10, 20));
  });

  it('离别的活动的边界够近时贴到边界上，哪怕它不在整 10 分钟上', () => {
    const edges = [at(5, 10, 3), at(5, 14, 27)];
    expect(snapTime(at(5, 10, 0), day(5), edges)).toBe(at(5, 10, 3));
    expect(snapTime(at(5, 10, 6), day(5), edges)).toBe(at(5, 10, 3));
    expect(snapTime(at(5, 10, 9), day(5), edges)).toBe(at(5, 10, 10));
    expect(snapTime(at(5, 14, 30), day(5), edges)).toBe(at(5, 14, 27));
  });

  it('两个边界都够近时取更近的那个', () => {
    expect(nearestEdge(at(5, 10, 4), [at(5, 10, 1), at(5, 10, 6)])).toBe(at(5, 10, 6));
    expect(nearestEdge(at(5, 10, 0) + MAGNET + 1, [at(5, 10, 0)])).toBeNull();
  });

  it('整体拖动：开头贴得上就贴开头，否则看结尾，都不沾边就把开头放在整 10 分钟上', () => {
    const hour = 60 * MIN;
    // 前一段到 10:03 结束：拖到附近时接在它后面
    expect(snapMove(at(5, 10, 1), hour, day(5), [at(5, 10, 3)])).toBe(at(5, 10, 3));
    // 后一段 14:27 开始：结尾贴上去，开头随之落在 13:27
    expect(snapMove(at(5, 13, 25), hour, day(5), [at(5, 14, 27)])).toBe(at(5, 13, 27));
    expect(snapMove(at(5, 11, 14), hour, day(5), [at(5, 10, 3), at(5, 14, 27)])).toBe(at(5, 11, 10));
  });

  it('步进走到下一个整 10 分钟，已经在整点上就走一整步', () => {
    expect(stepTime(at(5, 10, 3), 1)).toBe(at(5, 10, 10));
    expect(stepTime(at(5, 10, 3), -1)).toBe(at(5, 10, 0));
    expect(stepTime(at(5, 10, 10), 1)).toBe(at(5, 10, 20));
    expect(stepTime(at(5, 10, 10), -1)).toBe(at(5, 10, 0));
    expect(stepTime(at(5, 23, 55), 1)).toBe(at(6, 0, 0));
    expect(stepTime(at(5, 0, 0), -1)).toBe(at(4, 23, 50));
    expect(STEP).toBe(10 * MIN);
  });
});

describe('改钟点', () => {
  it('开始改早或改晚（仍早于结束）时结束不动', () => {
    const range = { start: at(5, 10), end: at(5, 14) };
    expect(setStartClock(range, 9, 30)).toEqual({ start: at(5, 9, 30), end: at(5, 14) });
    expect(setStartClock(range, 12, 0)).toEqual({ start: at(5, 12), end: at(5, 14) });
  });

  it('开始改到结束之后：保持时长整体后移，而不是变成前一天', () => {
    expect(setStartClock({ start: at(5, 10), end: at(5, 10, 30) }, 11, 0)).toEqual({ start: at(5, 11), end: at(5, 11, 30) });
  });

  it('跨零点的活动把开始改到零点之后，落在结束那一天', () => {
    const sleep = { start: at(5, 23), end: at(6, 7) };
    expect(setStartClock(sleep, 0, 30)).toEqual({ start: at(6, 0, 30), end: at(6, 7) });
    expect(setStartClock(sleep, 22, 30)).toEqual({ start: at(5, 22, 30), end: at(6, 7) });
  });

  it('结束的钟点不晚于开始时算次日', () => {
    expect(setEndClock(at(5, 10), 11, 30)).toBe(at(5, 11, 30));
    expect(setEndClock(at(5, 23), 7, 0)).toBe(at(6, 7));
    expect(setEndClock(at(5, 10), 10, 0)).toBe(at(6, 10));
  });
});

describe('相邻活动的边界', () => {
  const db = manual([
    [at(5, 9), at(5, 10), '晨读'],
    [at(5, 14), at(5, 15), '午休'],
  ]);

  it('空档里的一段：前面接 10:00，后面到 14:00', () => {
    expect(neighborEdges(db, at(5, 11), at(5, 12))).toEqual({ prevEnd: at(5, 10), nextStart: at(5, 14) });
    expect(neighborEdges(db, at(5, 10), at(5, 14))).toEqual({ prevEnd: at(5, 10), nextStart: at(5, 14) });
  });

  it('和前一段有重叠时，「接上一段」指向它的结束时刻', () => {
    expect(neighborEdges(db, at(5, 9, 30), at(5, 11)).prevEnd).toBe(at(5, 10));
  });

  it('编辑已有活动时跳过它自己', () => {
    const id = Object.values(db.activities).find((a) => a.name === '午休')!.id;
    expect(neighborEdges(db, at(5, 14), at(5, 15), id)).toEqual({ prevEnd: at(5, 10), nextStart: null });
  });

  it('太远的活动不算相邻', () => {
    expect(neighborEdges(db, at(7, 9), at(7, 10))).toEqual({ prevEnd: null, nextStart: null });
  });

  it('开始未知时以结束时刻为准', () => {
    expect(neighborEdges(db, null, at(5, 12))).toEqual({ prevEnd: at(5, 10), nextStart: at(5, 14) });
  });
});

describe('当天的空档', () => {
  it('两段记录之间的时段算空档；第一条之前、最后一条之后不算', () => {
    const db = manual([
      [at(5, 9), at(5, 10), '晨读'],
      [at(5, 14), at(5, 15), '午休'],
    ]);
    expect(gapsOn(db, day(5), at(6, 12))).toEqual([{ start: at(5, 10), end: at(5, 14) }]);
  });

  it('今天：最后一段记录到此刻之间也算，还没发生的时间不算', () => {
    const db = manual([
      [at(5, 9), at(5, 10), '晨读'],
      [at(5, 14), at(5, 15), '午休'],
      [at(5, 20), at(5, 21), '晚上的安排'],
    ]);
    expect(gapsOn(db, day(5), at(5, 16, 30, 40))).toEqual([
      { start: at(5, 10), end: at(5, 14) },
      { start: at(5, 15), end: at(5, 16, 30) },
    ]);
  });

  it('重叠、相接的记录合并后再找空档；不足 10 分钟的缝隙忽略', () => {
    const db = manual([
      [at(5, 9), at(5, 11), '写作'],
      [at(5, 10), at(5, 10, 30), '接电话'],
      [at(5, 11, 5), at(5, 12), '开会'],
      [at(5, 13), at(5, 14), '午饭'],
    ]);
    expect(gapsOn(db, day(5), at(6, 12))).toEqual([{ start: at(5, 12), end: at(5, 13) }]);
  });

  it('从前一晚延续到今天的空档算在今天，只落在前一天的不算', () => {
    const db = manual([
      [at(4, 20), at(4, 21), '晚饭'],
      [at(4, 22), at(4, 23, 10), '看书'],
      [at(5, 8), at(5, 9), '早饭'],
    ]);
    expect(gapsOn(db, day(5), at(6, 12))).toEqual([{ start: at(4, 23, 10), end: at(5, 8) }]);
    expect(gapsOn(db, day(4), at(6, 12))).toEqual([{ start: at(4, 21), end: at(4, 22) }]);
  });

  it('开始时间未知的活动只占它的结束时刻', () => {
    let db = manual([
      [at(5, 8), at(5, 9), '早饭'],
      [at(5, 11), at(5, 12), '到公司了'],
    ]);
    db = updateActivity(db, 'b2', { start: null }, at(5, 13));
    expect(act(db, 'b2').start).toBeNull();
    expect(gapsOn(db, day(5), at(6, 12))).toEqual([{ start: at(5, 9), end: at(5, 12) }]);
  });

  it('没有记录就没有空档', () => {
    expect(gapsOn(emptyDatabase(), day(5), at(5, 12))).toEqual([]);
  });
});

describe('连续补记', () => {
  const db = manual([
    [at(5, 9), at(5, 10), '晨读'],
    [at(5, 14), at(5, 15), '午休'],
  ]);

  it('下一段从刚才的结束时刻起，到下一条活动开始为止', () => {
    expect(nextSegment(db, at(5, 11, 30), at(6, 12))).toEqual({ start: at(5, 11, 30), end: at(5, 14) });
  });

  it('已经接上下一条活动就结束', () => {
    expect(nextSegment(db, at(5, 14), at(6, 12))).toBeNull();
    expect(nextSegment(db, at(5, 13, 55), at(6, 12))).toBeNull();
  });

  it('后面没有活动：今天补到此刻', () => {
    expect(nextSegment(db, at(5, 15), at(5, 17, 20, 30))).toEqual({ start: at(5, 15), end: at(5, 17, 20) });
  });

  it('后面没有可接的边界时给半小时', () => {
    expect(nextSegment(db, at(5, 15), at(8, 12))).toEqual({ start: at(5, 15), end: at(5, 15, 30) });
  });
});

describe('撤销拖动', () => {
  it('把时间连同来源一起恢复', () => {
    const db = log([
      [at(5, 9), '到公司了'],
      [at(5, 11), '写完策划案'],
    ]);
    const before = act(db, 'a2');
    expect(before).toMatchObject({ start: at(5, 9), end: at(5, 11), startSource: 'inferred', endSource: 'inferred' });

    const moved = updateActivity(db, 'a2', { start: at(5, 9, 30), end: at(5, 11, 30) }, at(5, 12));
    expect(act(moved, 'a2')).toMatchObject({ startSource: 'manual', endSource: 'manual' });

    const restored = restoreActivityTimes(moved, 'a2', before, at(5, 12, 1));
    expect(act(restored, 'a2')).toMatchObject({ start: at(5, 9), end: at(5, 11), startSource: 'inferred', endSource: 'inferred' });
    // 其余字段不受影响；没有变化时返回原对象
    expect(act(restored, 'a2').name).toBe('写完策划案');
    expect(restoreActivityTimes(restored, 'a2', before, at(5, 13))).toBe(restored);
  });
});
