import { safeUrl, scoreBand, stringList, timeAgo } from './format';

describe('timeAgo', () => {
  const now = new Date('2026-11-06T12:00:00Z');

  it('says when the source gave no usable date', () => {
    expect(timeAgo(null, now)).toBe('date not stated');
    expect(timeAgo('not a date', now)).toBe('date not stated');
  });

  it('uses minutes, hours and days', () => {
    expect(timeAgo('2026-11-06T11:59:40Z', now)).toBe('just now');
    expect(timeAgo('2026-11-06T11:15:00Z', now)).toBe('45 min ago');
    expect(timeAgo('2026-11-06T07:00:00Z', now)).toBe('5 h ago');
    expect(timeAgo('2026-11-03T12:00:00Z', now)).toBe('3 d ago');
  });
});

describe('safeUrl', () => {
  it('allows http and https links', () => {
    expect(safeUrl('https://himalayas.app/jobs/1')).toBe('https://himalayas.app/jobs/1');
    expect(safeUrl('http://example.com/a')).toBe('http://example.com/a');
  });

  it('refuses script-like and malformed links', () => {
    expect(safeUrl('javascript:alert(1)')).toBeNull();
    expect(safeUrl('data:text/html,<b>x</b>')).toBeNull();
    expect(safeUrl('not a url')).toBeNull();
    expect(safeUrl(null)).toBeNull();
  });
});

describe('scoreBand', () => {
  it('cuts at 40 and 70', () => {
    expect([0, 39, 40, 69, 70, 100].map(scoreBand)).toEqual(['weak', 'weak', 'ok', 'ok', 'strong', 'strong']);
  });
});

describe('stringList', () => {
  it('keeps only strings and tolerates other shapes', () => {
    expect(stringList(['Apex', 3, null, 'LWC'])).toEqual(['Apex', 'LWC']);
    expect(stringList(undefined)).toEqual([]);
    expect(stringList({ a: 1 })).toEqual([]);
  });
});
