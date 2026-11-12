import { describe, expect, it } from 'vitest';
import type { Difficulty } from '@uniexam/contracts';
import { pickQuestions } from '../src/modules/exam-papers/paper-generator';

let n = 0;
const q = (chapter: string, topic: string, difficulty: Difficulty) => ({ id: `q${++n}`, chapter, topic, difficulty });

const pool = [
  q('C1', 'A', 'easy'),
  q('C1', 'A', 'easy'),
  q('C1', 'B', 'medium'),
  q('C2', 'A', 'hard'),
  q('C2', 'C', 'easy'),
  q('C2', 'C', 'easy')
];

describe('pickQuestions', () => {
  it('chọn đủ số câu theo điều kiện', () => {
    const { picked, shortages } = pickQuestions(pool, [{ chapter: 'C1', count: 2 }]);
    expect(shortages).toEqual([]);
    expect(picked).toHaveLength(2);
    expect(picked.every((p) => p.chapter === 'C1')).toBe(true);
  });

  it('không chọn trùng một câu cho nhiều điều kiện', () => {
    const { picked } = pickQuestions(pool, [
      { difficulty: 'easy', count: 2 },
      { chapter: 'C1', count: 2 }
    ]);
    expect(new Set(picked.map((p) => p.id)).size).toBe(picked.length);
  });

  it('điều kiện cụ thể được ưu tiên để không bị điều kiện chung lấy mất câu', () => {
    // Chỉ có đúng 1 câu hard; điều kiện chung đứng trước không được lấy nó trước điều kiện cụ thể.
    const rules = [{ count: 5 }, { difficulty: 'hard' as const, count: 1 }];
    const { picked, shortages } = pickQuestions(pool, rules, () => 0);
    expect(shortages).toEqual([]);
    expect(picked.filter((p) => p.difficulty === 'hard')).toHaveLength(1);
    expect(picked).toHaveLength(6);
  });

  it('báo thiếu câu kèm số lượng thực có', () => {
    const { shortages } = pickQuestions(pool, [{ chapter: 'C2', topic: 'C', count: 5 }]);
    expect(shortages).toEqual([{ ruleIndex: 0, requested: 5, available: 2 }]);
  });

  it('giữ thứ tự kết quả theo thứ tự điều kiện', () => {
    const { picked } = pickQuestions(pool, [
      { difficulty: 'hard', count: 1 },
      { chapter: 'C1', topic: 'A', count: 2 }
    ]);
    expect(picked[0].difficulty).toBe('hard');
    expect(picked.slice(1).every((p) => p.chapter === 'C1')).toBe(true);
  });

  it('kết quả xáo trộn phụ thuộc rng nhưng luôn hợp lệ', () => {
    const a = pickQuestions(pool, [{ count: 3 }], () => 0).picked.map((p) => p.id);
    const b = pickQuestions(pool, [{ count: 3 }], () => 0.99).picked.map((p) => p.id);
    expect(a).toHaveLength(3);
    expect(b).toHaveLength(3);
    expect(a).not.toEqual(b);
  });
});
