import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

/** SQL thiết kế mới, chạy trên schema riêng và rollback toàn bộ; không áp migration lên dữ liệu thật. */
describe.skipIf(!process.env.TEST_DATABASE_URL)('database proposal', () => {
  const schema = `uniexam_db_design_test_${randomUUID().replaceAll('-', '')}`;
  let client: pg.Client;
  let ready = false;
  const keys: Record<string, string> = {};

  async function insert(sql: string, params: unknown[] = []): Promise<string> {
    return (await client.query(sql, params)).rows[0].id;
  }

  async function rejected(sql: string, params: unknown[] = [], code = '23514') {
    await client.query('SAVEPOINT invalid_example');
    try {
      await expect(client.query(sql, params)).rejects.toMatchObject({ code });
    } finally {
      await client.query('ROLLBACK TO SAVEPOINT invalid_example');
      await client.query('RELEASE SAVEPOINT invalid_example');
    }
  }

  beforeAll(async () => {
    client = new pg.Client({ connectionString: process.env.TEST_DATABASE_URL, connectionTimeoutMillis: 5000 });
    await client.connect();
    await client.query('BEGIN');
    await client.query(`CREATE SCHEMA "${schema}"`);
    await client.query(`SET LOCAL search_path TO "${schema}"`);
    await client.query(await readFile(new URL('../../docs/db/schema-proposal.sql', import.meta.url), 'utf8'));
    keys.teacher = await insert(`INSERT INTO users(username, full_name, password_hash, role) VALUES ('teacher', 'Giáo viên', 'test-hash', 'teacher') RETURNING id`);
    keys.student = await insert(`INSERT INTO users(username, full_name, password_hash, role) VALUES ('student', 'Sinh viên', 'test-hash', 'student') RETURNING id`);
    keys.question = await insert(`INSERT INTO questions(owner_id, subject, difficulty, type, content, options, correct_option_ids, points)
      VALUES ($1, 'Toán', 'easy', 'multiple_choice', '1 + 1 = ?', '[{"id":"A","text":"2"},{"id":"B","text":"3"}]', ARRAY['A'], 1) RETURNING id`, [keys.teacher]);
    keys.blank = await insert(`INSERT INTO questions(owner_id, subject, difficulty, type, content, accepted_answers, points)
      VALUES ($1, 'Địa lý', 'easy', 'fill_blank', 'Thủ đô Việt Nam là ___', ARRAY['Hà Nội'], 1) RETURNING id`, [keys.teacher]);
    keys.paper = await insert(`INSERT INTO exam_papers(owner_id, title, subject) VALUES ($1, 'Đề chính', 'Tổng hợp') RETURNING id`, [keys.teacher]);
    keys.otherPaper = await insert(`INSERT INTO exam_papers(owner_id, title, subject) VALUES ($1, 'Đề khác', 'Toán') RETURNING id`, [keys.teacher]);
    for (const [key, paper, question, position] of [
      ['paperQuestion', keys.paper, keys.question, 1],
      ['paperBlank', keys.paper, keys.blank, 2],
      ['otherQuestion', keys.otherPaper, keys.question, 1]
    ] as const) {
      keys[key] = await insert(`INSERT INTO exam_paper_questions(paper_id, question_id, position, type, content, options, correct_option_ids, accepted_answers, points, difficulty)
        SELECT $1, id, $3, type, content, options, correct_option_ids, accepted_answers, points, difficulty FROM questions WHERE id = $2 RETURNING id`, [paper, question, position]);
    }
    keys.exam = await insert(`INSERT INTO exams(owner_id, paper_id, title, subject, start_time, end_time, duration_minutes, question_count, status)
      VALUES ($1, $2, 'Kỳ thi kiểm thử', 'Tổng hợp', now() - interval '1 minute', now() + interval '59 minutes', 60, 2, 'open') RETURNING id`, [keys.teacher, keys.paper]);
    await client.query(`INSERT INTO exam_audience(exam_id, student_id) VALUES ($1, $2)`, [keys.exam, keys.student]);
    keys.session = await insert(`INSERT INTO exam_sessions(exam_id, student_id, paper_id, expires_at)
      VALUES ($1, $2, $3, now() + interval '59 minutes') RETURNING id`, [keys.exam, keys.student, keys.paper]);
    ready = true;
  }, 15000);

  beforeEach(async () => { if (ready) await client.query('SAVEPOINT test_case'); });
  afterEach(async () => {
    if (ready) {
      await client.query('ROLLBACK TO SAVEPOINT test_case');
      await client.query('RELEASE SAVEPOINT test_case');
    }
  });
  afterAll(async () => {
    if (client) {
      await client.query('ROLLBACK').catch(() => undefined);
      await client.end();
    }
  });

  it('khởi tạo đủ 10 bảng', async () => {
    const result = await client.query(`SELECT count(*)::int AS n FROM information_schema.tables WHERE table_schema = $1 AND table_type = 'BASE TABLE'`, [schema]);
    expect(result.rows[0].n).toBe(10);
  });

  it('tên đăng nhập không phân biệt hoa thường và không chỉ định trùng thí sinh', async () => {
    await rejected(`INSERT INTO users(username, full_name, password_hash, role) VALUES ('TEACHER', 'Trùng', 'hash', 'teacher')`, [], '23505');
    await rejected(`INSERT INTO exam_audience(exam_id, student_id) VALUES ($1, $2)`, [keys.exam, keys.student], '23505');
  });

  it('từ chối mã đáp án sai, mã lựa chọn trùng và loại câu hỏi không hợp lệ', async () => {
    await rejected(`UPDATE questions SET correct_option_ids = ARRAY['Z'] WHERE id = $1`, [keys.question]);
    await rejected(`UPDATE questions SET options = '[{"id":"A","text":"2"},{"id":"A","text":"3"}]' WHERE id = $1`, [keys.question]);
    await rejected(`UPDATE questions SET type = 'essay' WHERE id = $1`, [keys.question]);
    await rejected(`UPDATE questions SET options = $2::jsonb WHERE id = $1`, [keys.question, JSON.stringify([{ id: 'A', text: '2' }, { id: 'B', text: '\t' }])]);
  });

  it('tách riêng đáp án điền khuyết và kiểm tra đáp án rỗng/trùng/quá dài', async () => {
    const row = (await client.query(`SELECT correct_option_ids, accepted_answers FROM questions WHERE id = $1`, [keys.blank])).rows[0];
    expect(row).toEqual({ correct_option_ids: [], accepted_answers: ['Hà Nội'] });
    for (const answers of [[], ['\t'], ['Hà Nội', ' HÀ   NỘI '], ['x'.repeat(501)]]) {
      await rejected(`UPDATE questions SET accepted_answers = $2 WHERE id = $1`, [keys.blank, answers]);
    }
  });

  it('sửa/xóa câu hỏi nguồn không thay đổi bản chụp trong đề', async () => {
    await client.query(`UPDATE questions SET content = 'Nội dung đã sửa' WHERE id = $1`, [keys.question]);
    await client.query(`DELETE FROM questions WHERE id = $1`, [keys.question]);
    const row = (await client.query(`SELECT content, question_id FROM exam_paper_questions WHERE id = $1`, [keys.paperQuestion])).rows[0];
    expect(row).toEqual({ content: '1 + 1 = ?', question_id: null });
  });

  it('mỗi sinh viên chỉ có một phiên và không tạo phiên ngoài danh sách', async () => {
    await rejected(`INSERT INTO exam_sessions(exam_id, student_id, paper_id, expires_at) VALUES ($1, $2, $3, now() + interval '1 minute')`, [keys.exam, keys.student, keys.paper], '23505');
    await rejected(`INSERT INTO exam_sessions(exam_id, student_id, paper_id, expires_at) VALUES ($1, $2, $3, now() + interval '1 minute')`, [keys.exam, keys.teacher, keys.paper], '23503');
  });

  it('chặn câu hỏi khác đề và không trộn đáp án văn bản với lựa chọn', async () => {
    await rejected(`INSERT INTO answers(session_id, paper_id, question_id) VALUES ($1, $2, $3)`, [keys.session, keys.paper, keys.otherQuestion], '23503');
    await rejected(`INSERT INTO answers(session_id, paper_id, question_id) VALUES ($1, $2, $3)`, [keys.session, keys.otherPaper, keys.otherQuestion], '23503');
    await rejected(`INSERT INTO answers(session_id, paper_id, question_id, text_answer, selected_option_ids) VALUES ($1, $2, $3, 'Hà Nội', ARRAY['A'])`, [keys.session, keys.paper, keys.paperBlank]);
    await client.query(`INSERT INTO answers(session_id, paper_id, question_id, text_answer) VALUES ($1, $2, $3, 'Hà Nội')`, [keys.session, keys.paper, keys.paperBlank]);
    await rejected(`INSERT INTO answers(session_id, paper_id, question_id) VALUES ($1, $2, $3)`, [keys.session, keys.paper, keys.paperBlank], '23505');
  });

  it('lịch công bố, giờ kết thúc và metadata công bố kết quả phải nhất quán', async () => {
    await rejected(`UPDATE exams SET publish_at = start_time + interval '1 minute' WHERE id = $1`, [keys.exam]);
    await rejected(`UPDATE exams SET end_time = start_time WHERE id = $1`, [keys.exam]);
    await rejected(`UPDATE exams SET results_published = true WHERE id = $1`, [keys.exam]);
    await client.query(`UPDATE exams SET status = 'closed', results_published = true, results_published_at = now(), results_published_by = $2 WHERE id = $1`, [keys.exam, keys.teacher]);
  });

  it('bài nộp không được gắn nhầm sinh viên và không vượt điểm tối đa', async () => {
    await client.query(`UPDATE exam_sessions SET status = 'submitted', submitted_at = now(), submit_reason = 'student' WHERE id = $1`, [keys.session]);
    await rejected(`INSERT INTO submissions(session_id, exam_id, student_id) VALUES ($1, $2, $3)`, [keys.session, keys.exam, keys.teacher], '23503');
    const submission = await insert(`INSERT INTO submissions(session_id, exam_id, student_id) VALUES ($1, $2, $3) RETURNING id`, [keys.session, keys.exam, keys.student]);
    await rejected(`INSERT INTO submissions(session_id, exam_id, student_id) VALUES ($1, $2, $3)`, [keys.session, keys.exam, keys.student], '23505');
    await rejected(`INSERT INTO grading_results(submission_id, score, max_score, graded_by) VALUES ($1, 3, 2, 'test-worker')`, [submission]);
    await rejected(`INSERT INTO grading_results(submission_id, score, max_score, graded_by) VALUES ($1, 1, 'NaN', 'test-worker')`, [submission]);
    await client.query(`INSERT INTO grading_results(submission_id, score, max_score, graded_by) VALUES ($1, 1.25, 2, 'test-worker')`, [submission]);
  });
});
