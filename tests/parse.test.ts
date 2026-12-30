import { describe, expect, it } from 'vitest';
import { parseMessage, parseNumber } from '../src/domain/parse';
import { MIN, at } from './helpers';

const sent = at(5, 14, 20);

describe('parseNumber', () => {
  it('识别阿拉伯数字、中文数字和「半」', () => {
    expect(parseNumber('40')).toBe(40);
    expect(parseNumber('1.5')).toBe(1.5);
    expect(parseNumber('半')).toBe(0.5);
    expect(parseNumber('两')).toBe(2);
    expect(parseNumber('十')).toBe(10);
    expect(parseNumber('十二')).toBe(12);
    expect(parseNumber('四十五')).toBe(45);
    expect(parseNumber('abc')).toBeNull();
  });
});

describe('没有写明时间的消息', () => {
  it.each(['到公司了', '写完派对策划案了', '刚刚在楼下晒太阳', '看完两篇论文', '有一点累，休息了一下', '讨论了第3点', '两点建议都写完了'])(
    '「%s」不解析出任何时间',
    (text) => {
      expect(parseMessage(text, sent)).toEqual({ name: text, start: undefined, end: undefined, durationMs: undefined });
    },
  );

  it('不把分数、序号、未来或周期性的时长当作活动耗时', () => {
    expect(parseMessage('考了90分', sent).durationMs).toBeUndefined();
    expect(parseMessage('20分钟后开会', sent).durationMs).toBeUndefined();
    expect(parseMessage('还有半小时下班', sent).durationMs).toBeUndefined();
    expect(parseMessage('迟到了20分钟', sent).durationMs).toBeUndefined();
  });

  it('句中带修饰的时刻不当作时间说明', () => {
    expect(parseMessage('3点半的会开完了', sent).end).toBeUndefined();
    expect(parseMessage('2点睡的', sent).end).toBeUndefined();
    expect(parseMessage('9点多才到', sent).end).toBeUndefined();
  });
});

describe('时间段', () => {
  it('冒号写法的时间段，同时去掉名称里的时间', () => {
    expect(parseMessage('12:00-12:40 吃饭', sent)).toEqual({ name: '吃饭', start: at(5, 12, 0), end: at(5, 12, 40), durationMs: undefined });
    expect(parseMessage('吃饭 12:00~12:40', sent)).toMatchObject({ name: '吃饭', start: at(5, 12, 0), end: at(5, 12, 40) });
  });

  it('「从…到…」和「点」写法', () => {
    expect(parseMessage('从9点到11点开会', sent)).toMatchObject({ name: '开会', start: at(5, 9), end: at(5, 11) });
    expect(parseMessage('下午1点半到2点一刻 午休', sent)).toMatchObject({ name: '午休', start: at(5, 13, 30), end: at(5, 14, 15) });
  });

  it('不带上下午的「点」取离发送时间最近的过去时刻', () => {
    // 14:20 发送，「1点到2点」只能是 13:00–14:00
    expect(parseMessage('1点到2点 散步', sent)).toMatchObject({ start: at(5, 13), end: at(5, 14) });
  });

  it('跨零点的时间段', () => {
    const morning = at(6, 8, 0);
    expect(parseMessage('23:00-07:00 睡觉', morning)).toMatchObject({ name: '睡觉', start: at(5, 23), end: at(6, 7) });
  });

  it('零点后补记前一晚的事', () => {
    const late = at(6, 0, 30);
    expect(parseMessage('23:00-23:50 洗澡', late)).toMatchObject({ start: at(5, 23), end: at(5, 23, 50) });
  });

  it('「昨天」指定日期', () => {
    expect(parseMessage('昨天 21:00-23:30 看电影', sent)).toMatchObject({ name: '看电影', start: at(4, 21), end: at(4, 23, 30) });
  });
});

describe('单个时刻', () => {
  it('开头的冒号时刻是结束时间', () => {
    expect(parseMessage('12:40 吃完饭了', sent)).toMatchObject({ name: '吃完饭了', end: at(5, 12, 40), start: undefined });
    expect(parseMessage('12:40吃完饭了', sent)).toMatchObject({ name: '吃完饭了', end: at(5, 12, 40) });
    expect(parseMessage('9:00 到公司了', sent)).toMatchObject({ name: '到公司了', end: at(5, 9) });
  });

  it('结尾的时刻是结束时间', () => {
    expect(parseMessage('吃完饭了 12:40', sent)).toMatchObject({ name: '吃完饭了', end: at(5, 12, 40) });
  });

  it('「从…」「…开始」是开始时间', () => {
    expect(parseMessage('从9点半开始写报告', sent)).toMatchObject({ name: '写报告', start: at(5, 9, 30), end: undefined });
    expect(parseMessage('13:00开始开会', sent)).toMatchObject({ name: '开会', start: at(5, 13) });
  });

  it('「…到X点」是结束时间', () => {
    expect(parseMessage('开会到2点', sent)).toMatchObject({ name: '开会', end: at(5, 14) });
  });

  it('写出的时刻晚于发送时间较多时，指的是前一天', () => {
    expect(parseMessage('23:10 洗完澡', sent).end).toBe(at(4, 23, 10));
  });

  it('允许比发送时间略晚几分钟', () => {
    expect(parseMessage('14:25 开完会', sent).end).toBe(at(5, 14, 25));
  });
});

describe('时长', () => {
  it.each([
    ['写报告 40分钟', '写报告', 40],
    ['写报告花了40分钟', '写报告', 40],
    ['40min 拉伸', '拉伸', 40],
    ['看论文 1.5小时', '看论文', 90],
    ['散步 半小时', '散步', 30],
    ['开会 一个半小时', '开会', 90],
    ['健身 2小时30分', '健身', 150],
    ['健身 1h30m', '健身', 90],
    ['打扫 两个小时', '打扫', 120],
    ['冥想 十分钟', '冥想', 10],
    ['午睡 2小时半', '午睡', 150],
  ])('「%s」→ %s，%i 分钟', (text, name, minutes) => {
    expect(parseMessage(text, sent)).toMatchObject({ name, durationMs: minutes * MIN });
  });

  it('句子中间的时长被识别，但名称保持原样', () => {
    expect(parseMessage('看了2小时的电影', sent)).toMatchObject({ name: '看了2小时的电影', durationMs: 120 * MIN });
  });

  it('出现多个时长时不猜测', () => {
    expect(parseMessage('跑步30分钟，拉伸10分钟', sent).durationMs).toBeUndefined();
  });

  it('已有完整时间段时忽略时长', () => {
    expect(parseMessage('12:00-12:40 吃饭 40分钟', sent)).toMatchObject({ start: at(5, 12), end: at(5, 12, 40), durationMs: undefined });
  });

  it('结束时刻与时长可以并存', () => {
    expect(parseMessage('13:30 开完会，开了1小时', sent)).toMatchObject({ end: at(5, 13, 30), durationMs: 60 * MIN });
  });
});

describe('名称', () => {
  it('消息只有时间时保留原文作为名称', () => {
    expect(parseMessage('12:00-12:40', sent).name).toBe('12:00-12:40');
  });
});
