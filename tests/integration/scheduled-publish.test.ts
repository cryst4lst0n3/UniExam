import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/**
 * Chạy khi có TEST_DATABASE_URL trỏ tới PostgreSQL dùng cho kiểm thử.
 * Mọi dữ liệu nằm trong schema riêng và được xóa sau khi kiểm tra.
 * npm exec -- vitest run tests/integration/scheduled-publish.test.ts
 */
describe.skipIf(!process.env.TEST_DATABASE_URL)('hẹn giờ công bố với PostgreSQL thật', () => {
  const schema = `uniexam_schedule_test_${randomUUID().replaceAll('-', '')}`;
  const originalUrl = process.env.DATABASE_URL;
  let admin: pg.Client;
  let createdSchema = false;
  let db: typeof import('@uniexam/db');
  let exams: typeof import('../../services/public-api/src/modules/exams/exams.repository');
  let examService: typeof import('../../services/public-api/src/modules/exams/exams.service');
  let students: typeof import('../../services/public-api/src/modules/student-exams/student-exams.repository');
  let sessions: typeof import('../../services/private-api/src/modules/exam-sessions/exam-sessions.service');
  let teacherId: string;
  let studentId: string;
  let paperId: string;

  beforeAll(async () => {
    admin = new pg.Client({ connectionString: process.env.TEST_DATABASE_URL, connectionTimeoutMillis: 5000 });
    await admin.connect();
    await admin.query(`CREATE SCHEMA "${schema}"`);
    createdSchema = true;
    const url = new URL(process.env.TEST_DATABASE_URL!);
    url.searchParams.set('options', `-csearch_path=${schema}`);
    process.env.DATABASE_URL = url.toString();
    db = await import('@uniexam/db');
    await db.migrate();
    exams = await import('../../services/public-api/src/modules/exams/exams.repository');
    examService = await import('../../services/public-api/src/modules/exams/exams.service');
    students = await import('../../services/public-api/src/modules/student-exams/student-exams.repository');
    sessions = await import('../../services/private-api/src/modules/exam-sessions/exam-sessions.service');
    teacherId = (await db.queryOne<{ id: string }>(`INSERT INTO users (username, full_name, password_hash, role) VALUES ('gv_test', 'Giáo viên', 'unused', 'teacher') RETURNING id`))!.id;
    studentId = (await db.queryOne<{ id: string }>(`INSERT INTO users (username, full_name, password_hash, role) VALUES ('sv_test', 'Sinh viên', 'unused', 'student') RETURNING id`))!.id;
    paperId = (await db.queryOne<{ id: string }>(`INSERT INTO exam_papers (owner_id, title, subject) VALUES ($1, 'Đề kiểm thử', 'Toán') RETURNING id`, [teacherId]))!.id;
    await db.query(`INSERT INTO exam_paper_questions (paper_id, position, type, content, options, correct_option_ids, points, difficulty)
      VALUES ($1, 1, 'fill_blank', '1 + 1 = ___', '[]', ARRAY['2', 'hai'], 1, 'easy'),
             ($1, 2, 'multiple_choice', '2 + 2 = ?', '[{"id":"A","text":"4"},{"id":"B","text":"5"}]', ARRAY['A'], 1, 'easy')`, [paperId]);
  }, 15000);

  afterAll(async () => {
    if (db) await db.closePool();
    try {
      if (createdSchema) await admin.query(`DROP SCHEMA "${schema}" CASCADE`);
    } finally {
      if (admin) await admin.end();
      if (originalUrl === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = originalUrl;
    }
  });

  async function create(scheduled = true) {
    const { createExamBody } = await import('../../services/public-api/src/modules/exams/exams.dto');
    const now = Date.now();
    const exam = await exams.insert(teacherId, createExamBody.parse({
      title: 'Kiểm thử hẹn giờ', subject: 'Toán', paperId,
      publishAt: scheduled ? new Date(now + 3600_000).toISOString() : null,
      startTime: new Date(now + 7200_000).toISOString(), endTime: new Date(now + 10800_000).toISOString(),
      durationMinutes: 60, questionCount: 2
    }));
    await exams.replaceAudience(exam.id, [studentId]);
    await examService.publish({ id: teacherId, username: 'gv_test', name: 'Giáo viên', role: 'teacher' }, exam.id);
    return exam.id;
  }

  it('đề kết hợp điền khuyết và trắc nghiệm đủ điều kiện phát hành', async () => {
    expect(await exams.paperStats(paperId)).toEqual({ questionCount: 2, incompleteCount: 0 });
    const id = await create();
    expect((await exams.findById(id))?.status).toBe('published');
  });

  it('ẩn khỏi cả danh sách và đường dẫn trực tiếp trước giờ công bố', async () => {
    const id = await create();
    expect((await students.listForStudent(studentId)).some((exam) => exam.id === id)).toBe(false);
    expect(await students.findForStudent(studentId, id)).toBeNull();
  });

  it('tự hiển thị sau giờ công bố mà không cần chạy job hay phát hành lại', async () => {
    const id = await create();
    await db.query(`UPDATE exams SET publish_at = now() - interval '1 second' WHERE id = $1`, [id]);
    expect((await students.listForStudent(studentId)).some((exam) => exam.id === id)).toBe(true);
    expect((await students.findForStudent(studentId, id))?.id).toBe(id);
    expect(await students.findForStudent(randomUUID(), id)).toBeNull();
  });

  it('giữ cách công bố ngay và đọc lại được lịch trong danh sách giáo viên', async () => {
    const id = await create(false);
    expect((await students.findForStudent(studentId, id))?.publishAt).toBeNull();
    const scheduledId = await create();
    const list = await exams.list({ page: 1, pageSize: 100 }, teacherId);
    expect(list.items.find((exam) => exam.id === scheduledId)?.publishAt).toBeInstanceOf(Date);
  });

  it('khóa API làm bài trước công bố; sau công bố vẫn chờ giờ bắt đầu', async () => {
    const id = await create();
    const student = { id: studentId, username: 'sv_test', name: 'Sinh viên', role: 'student' as const };
    await expect(sessions.start(student, id)).rejects.toMatchObject({ status: 404 });
    await db.query(`UPDATE exams SET publish_at = now() - interval '1 second' WHERE id = $1`, [id]);
    await expect(sessions.start(student, id)).rejects.toMatchObject({ status: 409, code: 'NOT_STARTED' });
    await db.query(`UPDATE exams SET publish_at = now() - interval '2 minutes', start_time = now() - interval '1 minute' WHERE id = $1`, [id]);
    const started = await sessions.start(student, id);
    const payload = await sessions.get(student, started.session.id);
    expect(payload.questions).toHaveLength(2);
    expect(JSON.stringify(payload.questions)).not.toContain('correctOptionIds');
  });
});
