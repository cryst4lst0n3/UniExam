import { describe, expect, it } from 'vitest';
import { parseUsernames } from './audience';

describe('parseUsernames', () => {
  it('tách theo dòng, dấu phẩy, chấm phẩy và khoảng trắng', () => {
    expect(parseUsernames('sv001, sv002;sv003\nsv004   sv005')).toEqual(['sv001', 'sv002', 'sv003', 'sv004', 'sv005']);
  });

  it('bỏ trùng không phân biệt hoa thường, giữ lần xuất hiện đầu', () => {
    expect(parseUsernames('SV001 sv001 sv002')).toEqual(['SV001', 'sv002']);
  });

  it('chuỗi rỗng cho danh sách rỗng', () => {
    expect(parseUsernames('  \n ,; ')).toEqual([]);
  });
});
