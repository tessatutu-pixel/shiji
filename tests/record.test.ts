import { describe, expect, it } from 'vitest';
import { emptyDatabase, messagesSorted } from '../src/domain/db';
import { deleteActivity, updateActivity } from '../src/domain/activities';
import { MAX_INFER_GAP, findAnchor, resetAnchor, sendMessage } from '../src/domain/record';
import { MIN, act, at, log } from './helpers';

describe('时间区间计算', () => {
  it('需求文档中的例子：每条活动从上一条消息的发送时间开始，到本条发送时间结束', () => {
    const db = log([
      [at(5, 9, 0), '到公司了'],
      [at(5, 11, 0), '写完派对策划案了'],
      [at(5, 12, 0), '吃完饭了'],
      [at(5, 12, 40), '刚刚在楼下晒太阳'],
      [at(5, 14, 20), '看完两篇论文'],
    ]);

    expect(act(db, 'a1')).toMatchObject({ start: null, end: at(5, 9), startSource: 'unknown', endSource: 'inferred' });
    expect(act(db, 'a2')).toMatchObject({ name: '写完派对策划案了', start: at(5, 9), end: at(5, 11), startSource: 'inferred', endSource: 'inferred' });
    expect(act(db, 'a3')).toMatchObject({ start: at(5, 11), end: at(5, 12) });
    expect(act(db, 'a4')).toMatchObject({ start: at(5, 12), end: at(5, 12, 40) });
    expect(act(db, 'a5')).toMatchObject({ start: at(5, 12, 40), end: at(5, 14, 20) });
  });

  it('第一条记录的开始时间保留为未知', () => {
    const db = log([[at(5, 9), '到公司了']]);
    expect(act(db, 'a1').start).toBeNull();
    expect(act(db, 'a1').startSource).toBe('unknown');
  });

  it('活动时间精确到分钟，原始消息保留精确的发送时刻', () => {
    const sentAt = at(5, 9, 0, 42);
    const db = log([[sentAt, '到公司了']]);
    expect(act(db, 'a1').end).toBe(at(5, 9, 0));
    expect(db.messages.m1.sentAt).toBe(sentAt);
  });

  it('新记录的活动处于未分类状态，并指向它的原始消息', () => {
    const db = log([[at(5, 9), '到公司了']]);
    expect(act(db, 'a1')).toMatchObject({ categoryId: null, messageIds: ['m1'], note: '' });
    expect(db.messages.m1).toEqual({ id: 'm1', text: '到公司了', sentAt: at(5, 9), kind: 'activity' });
  });

  it('空白消息不产生任何记录', () => {
    const db = emptyDatabase();
    expect(sendMessage(db, '   ', at(5, 9))).toBe(db);
  });
});

describe('用户明确提供的信息优先', () => {
  const base = () => log([[at(5, 9), '到公司了'], [at(5, 11), '写完策划案']]);

  it('写明时间段：两端都来自用户', () => {
    const db = log([[at(5, 14, 20), '12:00-12:40 吃饭']], base());
    expect(act(db, 'a3')).toMatchObject({ name: '吃饭', start: at(5, 12), end: at(5, 12, 40), startSource: 'explicit', endSource: 'explicit' });
  });

  it('只写明结束时间：开始时间仍按上一条记录推算', () => {
    const db = log([[at(5, 12, 45), '12:30 吃完饭了']], base());
    expect(act(db, 'a3')).toMatchObject({ start: at(5, 11), end: at(5, 12, 30), startSource: 'inferred', endSource: 'explicit' });
  });

  it('只写明时长：结束时间为发送时间，开始时间由时长倒推', () => {
    const db = log([[at(5, 14), '看论文 40分钟']], base());
    expect(act(db, 'a3')).toMatchObject({ name: '看论文', start: at(5, 13, 20), end: at(5, 14), startSource: 'explicit', endSource: 'inferred' });
  });

  it('只写明开始时间：结束时间为发送时间', () => {
    const db = log([[at(5, 14), '从13点开始开会']], base());
    expect(act(db, 'a3')).toMatchObject({ start: at(5, 13), end: at(5, 14), startSource: 'explicit', endSource: 'inferred' });
  });

  it('写明开始时间和时长：结束时间由二者推出', () => {
    const db = log([[at(5, 16), '从13点开始开会，开了1小时']], base());
    expect(act(db, 'a3')).toMatchObject({ start: at(5, 13), end: at(5, 14), startSource: 'explicit', endSource: 'explicit' });
  });
});

describe('时间起点', () => {
  it('补记遗漏活动后，下一条记录从补记活动的结束时间开始', () => {
    let db = log([[at(5, 9), '到公司了'], [at(5, 11), '写完策划案']]);
    db = log([[at(5, 14, 20), '12:00-12:40 吃饭'], [at(5, 14, 21), '看完两篇论文']], db);
    expect(act(db, 'a4')).toMatchObject({ start: at(5, 12, 40), end: at(5, 14, 21), startSource: 'inferred' });
  });

  it('写明了较早的结束时间时，下一条从该结束时间开始', () => {
    const db = log([[at(5, 9), '到公司了'], [at(5, 12, 45), '12:30 吃完饭了'], [at(5, 14), '午休']]);
    expect(act(db, 'a3').start).toBe(at(5, 12, 30));
  });

  it('主动重置时间起点：下一条记录从重置时刻开始，重置本身不产生活动', () => {
    let db = log([[at(5, 9), '到公司了']]);
    db = resetAnchor(db, at(5, 13, 0, 30), 'marker1');
    expect(Object.keys(db.activities)).toEqual(['a1']);
    expect(db.messages.marker1.kind).toBe('marker');

    db = log([[at(5, 14), '开会']], db);
    expect(act(db, 'a3')).toMatchObject({ start: at(5, 13), end: at(5, 14), startSource: 'inferred' });
  });

  it('修改上一条活动的结束时间后，新记录以修改后的时间为起点', () => {
    let db = log([[at(5, 9), '到公司了'], [at(5, 12, 45), '吃完饭了']]);
    db = updateActivity(db, 'a2', { end: at(5, 12, 30) }, at(5, 12, 46));
    db = log([[at(5, 14), '午休']], db);
    expect(act(db, 'a3').start).toBe(at(5, 12, 30));
  });

  it('删除误发的活动后，起点回到更早的一条', () => {
    let db = log([[at(5, 9), '到公司了'], [at(5, 10), '发错了']]);
    db = deleteActivity(db, 'a2');
    db = log([[at(5, 11), '写报告']], db);
    expect(act(db, 'a3').start).toBe(at(5, 9));
  });

  it('距离上一条记录太久时不硬算，开始时间留为未知', () => {
    const db = log([[at(5, 9), '到公司了'], [at(5, 9) + MAX_INFER_GAP + MIN, '回来了']]);
    expect(act(db, 'a2')).toMatchObject({ start: null, startSource: 'unknown' });
  });

  it('隔夜的记录（睡觉）在允许范围内正常推算', () => {
    const db = log([[at(5, 23, 10), '准备睡了'], [at(6, 7, 30), '起床了']]);
    expect(act(db, 'a2')).toMatchObject({ start: at(5, 23, 10), end: at(6, 7, 30) });
  });

  it('findAnchor 只看不晚于给定时刻的记录', () => {
    const db = log([[at(5, 9), '到公司了'], [at(5, 11), '写完策划案']]);
    expect(findAnchor(db, at(5, 10))).toBe(at(5, 9));
    expect(findAnchor(db, at(5, 12))).toBe(at(5, 11));
    expect(findAnchor(db, at(5, 8))).toBeNull();
  });
});

describe('原始消息', () => {
  it('按发送顺序永久保存，后续操作不改动它', () => {
    let db = log([[at(5, 9), '到公司了'], [at(5, 11), '写完派对策划案了']]);
    const original = { ...db.messages };
    db = updateActivity(db, 'a2', { name: '派对策划', start: at(5, 9, 30) }, at(5, 12));
    db = deleteActivity(db, 'a1');
    expect(db.messages).toEqual(original);
    expect(messagesSorted(db).map((m) => m.text)).toEqual(['到公司了', '写完派对策划案了']);
  });
});
