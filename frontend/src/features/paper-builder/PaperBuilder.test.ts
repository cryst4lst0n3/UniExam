import { describe, expect, it } from 'vitest';
import { moveItem } from './PaperBuilder';

describe('moveItem', () => {
  it('đổi chỗ phần tử và không sửa mảng gốc', () => {
    const a = ['x', 'y', 'z'];
    expect(moveItem(a, 0, 1)).toEqual(['y', 'x', 'z']);
    expect(moveItem(a, 2, 0)).toEqual(['z', 'x', 'y']);
    expect(a).toEqual(['x', 'y', 'z']);
  });

  it('ngoài phạm vi thì giữ nguyên', () => {
    const a = ['x', 'y'];
    expect(moveItem(a, 0, -1)).toBe(a);
    expect(moveItem(a, 1, 2)).toBe(a);
  });
});
