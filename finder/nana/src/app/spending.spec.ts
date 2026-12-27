import { TestBed } from '@angular/core/testing';
import type { Ai } from '../../../src/agents/ai';
import { loadRun, saveRun } from '../../../src/web/run-limit';
import { RunLimitError, Spending } from './spending';

describe('The limit of AI tokens', () => {
  let asked = 0;
  const ai: Ai = { local: false, contextTokens: () => Promise.resolve(null), completeJson: () => (asked++, Promise.resolve({} as never)) };
  const ask = (spending: Spending, words: string): Promise<unknown> => spending.guard(ai).completeJson(words, '', {} as never);

  beforeEach(() => {
    asked = 0;
    localStorage.clear();
  });

  it('refuses a question that would go over, and goes on after a new limit', async () => {
    saveRun({ limit: 10_000, spent: 9_990 });
    const spending = TestBed.inject(Spending);
    await ask(spending, 'x'.repeat(30));
    await expect(ask(spending, 'x'.repeat(33))).rejects.toThrow(RunLimitError);
    expect([asked, spending.reached()]).toEqual([1, true]);

    expect(spending.renew(5)).toBe(false); // not a limit
    expect(spending.reached()).toBe(true);
    expect(spending.renew(20_000)).toBe(true);
    await ask(spending, 'x'.repeat(33));
    expect([asked, spending.reached()]).toEqual([2, false]);
    expect(loadRun()).toEqual({ limit: 20_000, spent: 0 });
  });

  it('keeps the count over a reload, together with what another tab used', () => {
    const spending = TestBed.inject(Spending);
    spending.add(1_000);
    saveRun({ ...loadRun(), spent: 5_000 }); // the other tab
    spending.add(200);
    expect(loadRun().spent).toBe(5_200);
  });
});
