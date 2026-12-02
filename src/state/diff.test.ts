import { describe, expect, it } from 'vitest';
import { lineDiff } from './diff';

describe('lineDiff: the before/after view of a skill change', () => {
  it('marks kept, removed and added lines in order', () => {
    expect(lineDiff('a\nb\nc', 'a\nc\nd')).toEqual([
      { op: 'same', text: 'a' }, { op: 'del', text: 'b' }, { op: 'same', text: 'c' }, { op: 'add', text: 'd' },
    ]);
  });

  it('handles empty before (a new LESSONS.md) and CRLF text', () => {
    expect(lineDiff('', '# Lessons\n- one')).toEqual([{ op: 'add', text: '# Lessons' }, { op: 'add', text: '- one' }]);
    expect(lineDiff('x\r\ny', 'x\ny')).toEqual([{ op: 'same', text: 'x' }, { op: 'same', text: 'y' }]);
  });
});
