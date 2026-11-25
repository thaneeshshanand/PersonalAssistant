import { describe, expect, it } from 'vitest';
import { comparable, parseLine, score, total } from '../listen-trial/score';

describe('scoring what was heard', () => {
  it('counts nothing wrong when only the writing differs', () => {
    expect(score('Call me at nine forty five p.m. on the twenty fifth.', 'call me at 9:45 PM on the 25th').slips).toEqual([]);
    expect(score('At half past three, okay?', 'At half past 3, OK').slips).toEqual([]);
    expect(comparable('945')).toEqual(['9', '45']);
    expect(comparable("Priya's")).toEqual(['priya']);
    expect(score('Call Doctor Rao on the eighth of February', 'Call Dr. Rao on 8 February').slips).toEqual([]);
    expect(score('The file called budget twenty twenty six', 'the file called Budget 2026').slips).toEqual([]);
    expect(score('The card ending in four two seven one', 'The card ending in 4271.').slips).toEqual([]);
    expect(score("For Amma's sixtieth birthday, some time soon", "for Amma's 60th birthday sometime soon").slips).toEqual([]);
    expect(score('Which of my todos are overdue, add a todo', "Which of my to-do's are overdue? Add a to-do").slips).toEqual([]);
  });

  it('counts a name heard as something else as a name wrong', () => {
    const result = score('Remind me to call Priya on Thursday', 'Remind me to call Maria on Thursday', ['Priya']);
    expect(result.slips).toEqual([{ kind: 'wrong', said: 'priya', heard: 'maria', name: true, edge: false }]);
    expect(total([result])).toMatchObject({ words: 7, names: 1, wrong: 1, namesWrong: 1, ordinaryWrong: 0 });
  });

  it('counts a dropped first or last word as missing at the edge', () => {
    const result = score('Add milk to my shopping list', 'milk to my shopping', []);
    expect(result.slips).toEqual([
      { kind: 'missing', said: 'add', name: false, edge: true },
      { kind: 'missing', said: 'list', name: false, edge: true },
    ]);
    expect(total([result])).toMatchObject({ wrong: 2, missing: 2, atEdge: 2 });
  });

  it('counts words that were never said', () => {
    const result = score('Buy bread', 'Buy bread. Thank you.', []);
    expect(total([result])).toMatchObject({ wrong: 2, extra: 2, missing: 0 });
  });

  it('reads the names out of a line of the set', () => {
    expect(parseLine('Call {Priya} and {Uncle Raj} at noon.')).toEqual({
      text: 'Call Priya and Uncle Raj at noon.',
      names: ['Priya', 'Uncle Raj'],
    });
  });
});
