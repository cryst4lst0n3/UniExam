import { afterAll, expect, it } from 'vitest';
import pg from 'pg';

/**
 * Run against the complete Python stack through its public website, including
 * Nginx, both APIs, PostgreSQL and the real asynchronous grading worker.
 * Credentials are supplied by the caller; no demo password is assumed.
 * TEST_DATABASE_URL enables teardown of this run's uniquely owned data only.
 */
const WEB = (process.env.E2E_WEB_URL ?? 'http://localhost:8081').replace(/\/$/, '');
const RUN = `web_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
const SUBJECT = `E2E ${RUN}`;
const PASSWORD = `Test@${RUN}`;
const RESET_PASSWORD = `Changed@${RUN}`;
const users: Array<{ id: string; username: string }> = [];

type ResponseData = { status: number; body: any };
type RequestOptions = { token?: string; body?: unknown };

async function call(prefix: '/api' | '/exam-api', method: string, path: string, options: RequestOptions = {}): Promise<ResponseData> {
  const headers: Record<string, string> = {};
  if (options.token) headers.Authorization = `Bearer ${options.token}`;
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await fetch(`${WEB}${prefix}${path}`, {
    method, headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
    signal: AbortSignal.timeout(10_000)
  });
  const raw = await response.text();
  let body: any;
  try { body = raw ? JSON.parse(raw) : undefined; } catch { body = undefined; }
  return { status: response.status, body };
}

const pub = (method: string, path: string, options?: RequestOptions) => call('/api', method, path, options);
const exam = (method: string, path: string, options?: RequestOptions) => call('/exam-api', method, path, options);

function ok(response: ResponseData, status = 200): any {
  // Do not include entire successful responses in errors: logins contain tokens.
  expect(response.status, response.body?.error?.message ?? `HTTP ${response.status}`).toBe(status);
  return response.body;
}

async function login(username: string, password: string): Promise<string> {
  return ok(await pub('POST', '/auth/login', { body: { username, password } })).token;
}

async function waitUntil<T>(label: string, check: () => Promise<T | false>, timeout = 30_000): Promise<T> {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const result = await check();
    if (result) return result;
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  throw new Error(`Hết thời gian chờ: ${label}`);
}

afterAll(async () => {
  if (!users.length) return;
  const url = process.env.TEST_DATABASE_URL;
  if (!url) {
    console.warn(`Chưa đặt TEST_DATABASE_URL: giữ dữ liệu kiểm thử có tiền tố ${RUN}.`);
    return;
  }
  const client = new pg.Client({ connectionString: url.replace('postgresql+psycopg://', 'postgresql://'), connectionTimeoutMillis: 5000 });
  await client.connect();
  try {
    await client.query('BEGIN');
    await client.query("SET LOCAL lock_timeout = '5s'");
    const ids = users.map((user) => user.id);
    const found = await client.query('SELECT id, username FROM users WHERE id=ANY($1::uuid[]) FOR UPDATE', [ids]);
    if (found.rows.length !== users.length || found.rows.some((row) => !row.username.startsWith(`${RUN}_`))) {
      throw new Error('Từ chối dọn dữ liệu: database hoặc chủ sở hữu của lượt kiểm thử không khớp');
    }
    // Every predicate follows ownership of the new users created by this run.
    // No existing account, exam or volume is removed.
    await client.query('DELETE FROM grading_results WHERE submission_id IN (SELECT id FROM submissions WHERE exam_id IN (SELECT id FROM exams WHERE owner_id=ANY($1::uuid[])))', [ids]);
    await client.query('DELETE FROM submissions WHERE exam_id IN (SELECT id FROM exams WHERE owner_id=ANY($1::uuid[]))', [ids]);
    await client.query('DELETE FROM answers WHERE session_id IN (SELECT id FROM exam_sessions WHERE exam_id IN (SELECT id FROM exams WHERE owner_id=ANY($1::uuid[])))', [ids]);
    await client.query('DELETE FROM exam_sessions WHERE exam_id IN (SELECT id FROM exams WHERE owner_id=ANY($1::uuid[]))', [ids]);
    await client.query('DELETE FROM exam_audience WHERE exam_id IN (SELECT id FROM exams WHERE owner_id=ANY($1::uuid[]))', [ids]);
    await client.query('DELETE FROM exams WHERE owner_id=ANY($1::uuid[])', [ids]);
    await client.query('DELETE FROM exam_paper_questions WHERE paper_id IN (SELECT id FROM exam_papers WHERE owner_id=ANY($1::uuid[]))', [ids]);
    await client.query('DELETE FROM exam_papers WHERE owner_id=ANY($1::uuid[])', [ids]);
    await client.query('DELETE FROM questions WHERE owner_id=ANY($1::uuid[])', [ids]);
    await client.query('DELETE FROM users WHERE id=ANY($1::uuid[])', [ids]);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    await client.end();
  }
});

it('website Python: quản lý tài khoản → soạn đề → hẹn giờ → làm bài → worker chấm → công bố sớm', async () => {
  const adminName = process.env.E2E_ADMIN_USERNAME;
  const adminPassword = process.env.E2E_ADMIN_PASSWORD;
  if (!adminName || !adminPassword) throw new Error('Đặt E2E_ADMIN_USERNAME và E2E_ADMIN_PASSWORD của quản trị viên trước khi chạy.');
  expect((await fetch(WEB, { signal: AbortSignal.timeout(10_000) })).status).toBe(200);
  ok(await pub('GET', '/health'));
  ok(await exam('GET', '/health'));
  const admin = await login(adminName, adminPassword);
  const status = ok(await pub('GET', '/admin/system-status', { token: admin }));
  expect(status.overall).toBe('ok');
  expect(status.services).toHaveLength(5);

  const makeUser = async (suffix: string, role: 'teacher' | 'student') => {
    const username = `${RUN}_${suffix}`;
    const created = ok(await pub('POST', '/admin/users', { token: admin, body: {
      username, fullName: `Kiểm thử ${suffix}`, email: null, role, password: PASSWORD
    } }), 201);
    users.push({ id: created.id, username });
    expect(created.passwordHash).toBeUndefined();
    return { ...created, token: await login(username, PASSWORD) };
  };
  const teacher = await makeUser('gv', 'teacher');
  const sv1 = await makeUser('sv1', 'student');
  const sv2 = await makeUser('sv2', 'student');
  expect((await pub('GET', '/teacher/questions', { token: sv1.token })).status).toBe(403);
  expect((await pub('GET', '/admin/users', { token: teacher.token })).status).toBe(403);
  expect((await exam('POST', '/grading/claim', { body: { workerId: RUN } })).status).toBe(401);
  ok(await pub('PUT', `/admin/users/${sv2.id}`, { token: admin, body: { password: RESET_PASSWORD, email: `${RUN}@example.edu.vn` } }));
  expect((await pub('POST', '/auth/login', { body: { username: sv2.username, password: PASSWORD } })).status).toBe(401);
  sv2.token = await login(sv2.username, RESET_PASSWORD);
  const searched = ok(await pub('GET', `/admin/users?q=${encodeURIComponent(`${RUN}@example.edu.vn`)}`, { token: admin }));
  expect(searched.items.map((user: any) => user.id)).toEqual([sv2.id]);
  ok(await pub('POST', `/admin/users/${sv1.id}/lock`, { token: admin }));
  expect((await pub('GET', '/student/exams', { token: sv1.token })).status).toBe(401);
  expect((await pub('POST', '/auth/login', { body: { username: sv1.username, password: PASSWORD } })).status).toBe(403);
  ok(await pub('POST', `/admin/users/${sv1.id}/unlock`, { token: admin }));
  sv1.token = await login(sv1.username, PASSWORD);

  const mcBody = {
    subject: SUBJECT, chapter: 'Chương 1', topic: 'Tích hợp', difficulty: 'easy', type: 'multiple_choice',
    content: 'Chọn hai số chẵn', options: [{ id: 'A', text: '2' }, { id: 'B', text: '3' }, { id: 'C', text: '4' }],
    correctOptionIds: ['A', 'C'], points: 2
  };
  const mc = ok(await pub('POST', '/teacher/questions', { token: teacher.token, body: mcBody }), 201);
  const blank = ok(await pub('POST', '/teacher/questions', { token: teacher.token, body: {
    subject: SUBJECT, chapter: 'Chương 2', topic: 'Tích hợp', difficulty: 'medium', type: 'fill_blank',
    content: 'Thủ đô Việt Nam là ___', options: [], correctOptionIds: ['Hà Nội', 'Hanoi'], points: 3
  } }), 201);
  const preview = ok(await pub('POST', '/teacher/papers/auto-preview', { token: teacher.token, body: {
    subject: SUBJECT, rules: [{ chapter: '', topic: '', difficulty: '', count: 2 }]
  } }));
  expect(new Set(preview.questions.map((question: any) => question.id))).toEqual(new Set([mc.id, blank.id]));
  expect(preview.totalPoints).toBe(5);
  const paper = ok(await pub('POST', '/teacher/papers', { token: teacher.token, body: {
    title: `Đề ${RUN}`, subject: SUBJECT, description: 'Đề hỗn hợp qua giao diện web', questionIds: [mc.id, blank.id]
  } }), 201);
  ok(await pub('PUT', `/teacher/questions/${mc.id}`, { token: teacher.token, body: { ...mcBody, content: 'Đã sửa ngân hàng', correctOptionIds: ['B'], points: 9 } }));
  const fixed = ok(await pub('GET', `/teacher/papers/${paper.paper.id}`, { token: teacher.token }));
  expect(fixed.questions[0].content).toBe('Chọn hai số chẵn');
  expect(fixed.totalPoints).toBe(5);

  const now = Date.now();
  const start = now + 12_000;
  const end = start + 10 * 60_000;
  const scheduled = ok(await pub('POST', '/teacher/exams', { token: teacher.token, body: {
    title: `Kỳ thi ${RUN}`, subject: SUBJECT, description: 'Luồng Python đầy đủ', paperId: paper.paper.id,
    publishAt: new Date(now + 4_000).toISOString(), startTime: new Date(start).toISOString(), endTime: new Date(end).toISOString(),
    durationMinutes: 5, questionCount: 2
  } }), 201);
  const examId = scheduled.id;
  ok(await pub('PUT', `/teacher/exams/${examId}/audience`, { token: teacher.token, body: { usernames: [sv1.username, sv2.username] } }));
  expect(ok(await pub('POST', `/teacher/exams/${examId}/validate`, { token: teacher.token }))).toEqual({ valid: true, issues: [] });
  ok(await pub('POST', `/teacher/exams/${examId}/publish`, { token: teacher.token }));
  expect(ok(await pub('GET', '/student/exams', { token: sv1.token })).items.some((item: any) => item.id === examId)).toBe(false);
  expect((await pub('GET', `/student/exams/${examId}`, { token: sv1.token })).status).toBe(404);
  expect((await exam('POST', '/exam-sessions', { token: sv1.token, body: { examId } })).status).toBe(404);
  await waitUntil('hiển thị kỳ thi đúng giờ công bố', async () => {
    const items = ok(await pub('GET', '/student/exams', { token: sv1.token })).items;
    return items.find((item: any) => item.id === examId) || false;
  });
  const detail = ok(await pub('GET', `/student/exams/${examId}`, { token: sv1.token }));
  expect(detail.exam.canStart).toBe(false);
  expect(JSON.stringify(detail)).not.toMatch(/paperId|correctOptionIds|acceptedAnswers/);
  expect((await exam('POST', '/exam-sessions', { token: sv1.token, body: { examId } })).body?.error?.code).toBe('NOT_STARTED');
  await waitUntil('mở làm bài đúng giờ bắt đầu', async () => {
    const data = ok(await pub('GET', `/student/exams/${examId}`, { token: sv1.token }));
    return data.exam.canStart ? true : false;
  });

  const submissions: string[] = [];
  for (const [index, student] of [sv1, sv2].entries()) {
    const started = ok(await exam('POST', '/exam-sessions', { token: student.token, body: { examId } }), 201);
    const sessionId = started.session.id;
    const resumed = ok(await exam('POST', '/exam-sessions', { token: student.token, body: { examId } }));
    expect(resumed.resumed).toBe(true);
    expect(resumed.session.id).toBe(sessionId);
    const loaded = ok(await exam('GET', `/exam-sessions/${sessionId}`, { token: student.token }));
    expect(loaded.questions).toHaveLength(2);
    expect(JSON.stringify(loaded.questions)).not.toMatch(/correctOptionIds|acceptedAnswers/);
    expect(loaded.questions[0].allowMultiple).toBe(true);
    for (const question of loaded.questions) {
      const selected = question.type === 'fill_blank' ? (index === 0 ? ['  HÀ   NỘI  '] : ['Huế']) : (index === 0 ? ['A', 'C'] : ['B']);
      ok(await exam('PUT', `/exam-sessions/${sessionId}/answers/${question.id}`, { token: student.token, body: { selectedOptionIds: selected } }));
      ok(await exam('PUT', `/exam-sessions/${sessionId}/answers/${question.id}`, { token: student.token, body: { flagged: true } }));
    }
    expect((await exam('PUT', `/exam-sessions/${sessionId}/answers/${loaded.questions[0].id}`, { token: student.token, body: { selectedOptionIds: ['Z'] } })).status).toBe(422);
    const saved = ok(await exam('GET', `/exam-sessions/${sessionId}`, { token: student.token }));
    expect(saved.answers[loaded.questions[0].id].selectedOptionIds).toEqual(index === 0 ? ['A', 'C'] : ['B']);
    expect(saved.answers[loaded.questions[1].id].flagged).toBe(true);
    const submitted = ok(await exam('POST', `/exam-sessions/${sessionId}/submit`, { token: student.token }));
    expect(submitted).toMatchObject({ alreadySubmitted: false, total: 2, answered: 2, unanswered: 0 });
    submissions.push(submitted.submissionId);
    const duplicate = ok(await exam('POST', `/exam-sessions/${sessionId}/submit`, { token: student.token }));
    expect(duplicate).toMatchObject({ alreadySubmitted: true, submissionId: submitted.submissionId });
    expect((await exam('PUT', `/exam-sessions/${sessionId}/answers/${loaded.questions[0].id}`, { token: student.token, body: { selectedOptionIds: [] } })).status).toBe(409);
  }
  const graded = await waitUntil('worker thật chấm cả hai bài', async () => {
    const results = ok(await pub('GET', `/teacher/exam-results/${examId}`, { token: teacher.token }));
    return results.stats.graded === 2 ? results : false;
  });
  expect(graded.stats).toMatchObject({ audience: 2, submitted: 2, graded: 2, averageScore: 2.5 });
  expect(graded.publication).toEqual({ canPublish: true, early: true });
  expect(Date.now()).toBeLessThan(end);
  for (const student of [sv1, sv2]) {
    const hidden = ok(await pub('GET', `/student/results/${examId}`, { token: student.token }));
    expect(hidden.item).toMatchObject({ status: 'graded', score: null, maxScore: null });
    expect(hidden.review).toBeNull();
  }
  const teacherReview = ok(await pub('GET', `/teacher/exam-results/${examId}/submissions/${submissions[0]}`, { token: teacher.token }));
  expect(teacherReview.result).toEqual({ score: 5, maxScore: 5 });
  expect(teacherReview.questions.map((question: any) => question.correct)).toEqual([true, true]);
  expect((await pub('POST', `/teacher/exam-results/${examId}/publish`, { token: teacher.token, body: {} })).status).toBe(422);
  ok(await pub('POST', `/teacher/exam-results/${examId}/publish`, { token: teacher.token, body: { confirm: true } }));
  expect(ok(await pub('GET', `/teacher/exams/${examId}`, { token: teacher.token })).exam).toMatchObject({ status: 'closed', resultsPublished: true });
  for (const [index, student] of [sv1, sv2].entries()) {
    const visible = ok(await pub('GET', `/student/results/${examId}`, { token: student.token }));
    expect(visible.item).toMatchObject({ status: 'published', score: index === 0 ? 5 : 0, maxScore: 5 });
    expect(visible.review.result).toEqual({ score: index === 0 ? 5 : 0, maxScore: 5 });
    expect(visible.review.questions[1].correctOptionIds).toEqual(['Hà Nội', 'Hanoi']);
    expect(visible.review.questions[1].earned).toBe(index === 0 ? 3 : 0);
    expect(ok(await pub('GET', '/student/results', { token: student.token })).items.find((item: any) => item.examId === examId).score).toBe(index === 0 ? 5 : 0);
  }
});
