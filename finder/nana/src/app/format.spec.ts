import { newWords } from './format';

/** The line with the marked words in brackets. */
const marked = (before: string, after: string): string => newWords(before, after).map(({ text, fresh }) => (fresh ? `[${text}]` : text)).join('');

describe('newWords', () => {
  it('marks only the words that the old line does not have', () => {
    expect(marked('Built the approval workflow in Apex.', 'Built the approval workflow for quotes in Apex.')).toBe('Built the approval workflow [for quotes] in Apex.');
    expect(marked('Developer with one year of Apex', 'Developer who builds approvals in Apex')).toBe('Developer [who builds approvals in] Apex');
  });

  it('marks nothing in the same line, and everything in a new one', () => {
    expect(marked('Built it in Apex.', 'built it in  Apex.')).toBe('built it in  Apex.');
    expect(marked('', 'Built it.')).toBe('[Built it.]');
    expect(marked('Built it.', '')).toBe('');
  });
});
