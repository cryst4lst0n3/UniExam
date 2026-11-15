import { beforeAll, describe, expect, it } from 'vitest';
import { login, priv, pub, sleep, waitFor } from './helpers';

/**
 * Luồng đầy đủ trên hệ thống thật: soạn đề -> phát hành -> thi -> nộp -> chấm -> công bố.
 * Yêu cầu: hệ thống đang chạy và đã nạp dữ liệu mẫu (make up && make seed).
 * Nên đặt LIFECYCLE_INTERVAL_MS=1000 và GRADING_POLL_MS=500 để test chạy nhanh.
 */
const RUN = Date.now().toString(36);
const SUBJECT = `E2E-${RUN}`;
const START_DELAY_MS = 8_000;
const WINDOW_MS = 61_000; // khung giờ phải >= thời lượng 1 phút

const t = {} as { admin: string; teacher: string; sv1: string; sv2: string; sv3: string };
const ctx = {} as {
  questionIds: string[];
  paperId: string;
  examId: string;
  startAt: number;
  qs: Array<{ id: string; position: number; allowMultiple: boolean }>;
  session1: string;
  session2: string;
  submission1: string;
};

beforeAll(async () => {
  [t.admin, t.teacher, t.sv1, t.sv2, t.sv3] = await Promise.all([
    login('admin', 'Admin@12345'),
    login('gv01', 'Teacher@12345'),
    login('sv001', 'Student@12345'),
    login('sv002', 'Student@12345'),
    login('sv003', 'Student@12345')
  ]);
});

describe('xác thực và phân quyền', () => {
  it('sai mật khẩu bị từ chối', async () => {
    const res = await pub('POST', '/auth/login', { body: { username: 'sv001', password: 'sai-mat-khau' } });
    expect(res.status).toBe(401);
  });

  it('không có token -> 401', async () => {
    expect((await pub('GET', '/student/exams')).status).toBe(401);
  });

  it('mỗi vai trò chỉ vào được API của mình', async () => {
    expect((await pub('GET', '/teacher/questions', { token: t.sv1 })).status).toBe(403);
    expect((await pub('GET', '/admin/users', { token: t.sv1 })).status).toBe(403);
    expect((await pub('GET', '/admin/users', { token: t.teacher })).status).toBe(403);
    expect((await pub('GET', '/student/exams', { token: t.teacher })).status).toBe(403);
    expect((await priv('POST', '/exam-sessions', { token: t.teacher, body: { examId: crypto.randomUUID() } })).status).toBe(403);
  });

  it('cổng chấm bài chỉ nhận khóa nội bộ', async () => {
    expect((await priv('POST', '/grading/claim')).status).toBe(401);
    expect((await priv('POST', '/grading/claim', { token: t.admin })).status).toBe(401);
  });
});

describe('quản trị tài khoản (UC03A)', () => {
  it('khóa tài khoản chặn đăng nhập, mở khóa dùng lại được, không tự khóa mình', async () => {
    const username = `e2e_${RUN}`;
    const created = await pub('POST', '/admin/users', {
      token: t.admin,
      body: { username, fullName: 'E2E User', role: 'student', password: 'Matkhau@123' }
    });
    expect(created.status).toBe(201);
    const id = created.body.id as string;

    expect((await pub('POST', `/admin/users/${id}/lock`, { token: t.admin })).status).toBe(200);
    expect((await pub('POST', '/auth/login', { body: { username, password: 'Matkhau@123' } })).status).toBe(403);

    expect((await pub('POST', `/admin/users/${id}/unlock`, { token: t.admin })).status).toBe(200);
    expect(await login(username, 'Matkhau@123')).toBeTruthy();

    const me = await pub('GET', '/auth/me', { token: t.admin });
    expect((await pub('POST', `/admin/users/${me.body.id}/lock`, { token: t.admin })).status).toBe(409);

    const promoted = await pub('PUT', `/admin/users/${id}`, { token: t.admin, body: { role: 'teacher' } });
    expect(promoted.body.role).toBe('teacher');
  });

  it('trạng thái hệ thống báo database, public-api, private-api hoạt động', async () => {
    const res = await pub('GET', '/admin/system-status', { token: t.admin });
    expect(res.status).toBe(200);
    const byName = Object.fromEntries(res.body.services.map((s: any) => [s.name, s.status]));
    expect(byName).toMatchObject({ database: 'up', 'public-api': 'up', 'private-api': 'up' });
    expect(Object.keys(byName).sort()).toEqual(['database', 'frontend', 'grading-worker', 'private-api', 'public-api']);
  });
});

describe('soạn đề thi (UC02A, UC02B)', () => {
  it('thêm câu hỏi: kiểm tra dữ liệu hợp lệ', async () => {
    const base = { subject: SUBJECT, chapter: 'C1', topic: 'T1', difficulty: 'easy', content: 'Câu hỏi', points: 1 };
    const opts = [
      { id: 'A', text: 'a' },
      { id: 'B', text: 'b' },
      { id: 'C', text: 'c' },
      { id: 'D', text: 'd' }
    ];
    const bad = await pub('POST', '/teacher/questions', { token: t.teacher, body: { ...base, options: opts, correctOptionIds: [] } });
    expect(bad.status).toBe(400);
    const zero = await pub('POST', '/teacher/questions', { token: t.teacher, body: { ...base, options: opts, correctOptionIds: ['A'], points: 0 } });
    expect(zero.status).toBe(400);

    const defs = [
      { correctOptionIds: ['A'], points: 1 },
      { correctOptionIds: ['A', 'C'], points: 2 },
      { correctOptionIds: ['B'], points: 1 },
      { correctOptionIds: ['D'], points: 1.5 }
    ];
    ctx.questionIds = [];
    for (const [i, d] of defs.entries()) {
      const res = await pub('POST', '/teacher/questions', {
        token: t.teacher,
        body: { ...base, content: `Câu ${i + 1}`, options: opts, ...d }
      });
      expect(res.status).toBe(201);
      ctx.questionIds.push(res.body.id);
    }
  });

  it('tìm và lọc câu hỏi; giáo viên khác không thấy', async () => {
    const mine = await pub('GET', `/teacher/questions?subject=${SUBJECT}&difficulty=easy`, { token: t.teacher });
    expect(mine.body.total).toBe(4);
    const search = await pub('GET', `/teacher/questions?subject=${SUBJECT}&q=${encodeURIComponent('Câu 3')}`, { token: t.teacher });
    expect(search.body.total).toBe(1);
    const filters = await pub('GET', '/teacher/questions/filters', { token: t.teacher });
    expect(filters.body.subjects).toContain(SUBJECT);
  });

  it('tạo đề thi: kiểm tra đủ số câu, lưu bản chụp cố định', async () => {
    const wrongCount = await pub('POST', '/teacher/papers', {
      token: t.teacher,
      body: { title: 'Đề lỗi', subject: SUBJECT, questionIds: ctx.questionIds, expectedCount: 5 }
    });
    expect(wrongCount.status).toBe(422);

    const res = await pub('POST', '/teacher/papers', {
      token: t.teacher,
      body: { title: `Đề ${RUN}`, subject: SUBJECT, questionIds: ctx.questionIds, expectedCount: 4 }
    });
    expect(res.status).toBe(201);
    ctx.paperId = res.body.paper.id;
    expect(res.body.questions).toHaveLength(4);
    expect(res.body.totalPoints).toBe(5.5);

    // Sửa câu hỏi trong ngân hàng không được đổi đề đã lưu.
    await pub('PUT', `/teacher/questions/${ctx.questionIds[0]}`, {
      token: t.teacher,
      body: {
        subject: SUBJECT, chapter: 'C1', topic: 'T1', difficulty: 'easy', content: 'ĐÃ SỬA', points: 9,
        options: [{ id: 'A', text: 'a' }, { id: 'B', text: 'b' }], correctOptionIds: ['B']
      }
    });
    const again = await pub('GET', `/teacher/papers/${ctx.paperId}`, { token: t.teacher });
    expect(again.body.questions[0].content).toBe('Câu 1');
    expect(again.body.totalPoints).toBe(5.5);
  });

  it('tạo đề tự động theo điều kiện: báo thiếu câu khi không đủ', async () => {
    const ok = await pub('POST', '/teacher/papers/auto-preview', {
      token: t.teacher,
      body: { subject: SUBJECT, rules: [{ chapter: 'C1', count: 3 }] }
    });
    expect(ok.status).toBe(200);
    expect(ok.body.questions).toHaveLength(3);
    const tooMany = await pub('POST', '/teacher/papers/auto-preview', {
      token: t.teacher,
      body: { subject: SUBJECT, rules: [{ difficulty: 'hard', count: 1 }] }
    });
    expect(tooMany.status).toBe(422);
  });
});

describe('quản lý kỳ thi (UC02C)', () => {
  it('lưu nháp -> kiểm tra phát hiện thiếu đối tượng -> phát hành', async () => {
    ctx.startAt = Date.now() + START_DELAY_MS;
    const res = await pub('POST', '/teacher/exams', {
      token: t.teacher,
      body: {
        title: `Kỳ thi ${RUN}`,
        subject: SUBJECT,
        paperId: ctx.paperId,
        startTime: new Date(ctx.startAt).toISOString(),
        endTime: new Date(ctx.startAt + WINDOW_MS).toISOString(),
        durationMinutes: 1,
        questionCount: 4
      }
    });
    expect(res.status).toBe(201);
    expect(res.body.status).toBe('draft');
    ctx.examId = res.body.id;

    const check1 = await pub('POST', `/teacher/exams/${ctx.examId}/validate`, { token: t.teacher });
    expect(check1.body.valid).toBe(false);
    expect(check1.body.issues.map((i: any) => i.field)).toContain('audience');
    expect((await pub('POST', `/teacher/exams/${ctx.examId}/publish`, { token: t.teacher })).status).toBe(422);

    const unknown = await pub('PUT', `/teacher/exams/${ctx.examId}/audience`, { token: t.teacher, body: { usernames: ['khong-ton-tai'] } });
    expect(unknown.status).toBe(422);
    const aud = await pub('PUT', `/teacher/exams/${ctx.examId}/audience`, { token: t.teacher, body: { usernames: ['sv001', 'sv002'] } });
    expect(aud.body.audience).toHaveLength(2);

    const check2 = await pub('POST', `/teacher/exams/${ctx.examId}/validate`, { token: t.teacher });
    expect(check2.body).toEqual({ valid: true, issues: [] });

    const published = await pub('POST', `/teacher/exams/${ctx.examId}/publish`, { token: t.teacher });
    expect(published.status).toBe(200);
    expect(published.body.status).toBe('published');
  });

  it('đã phát hành thì không sửa, không phát hành lại, không xóa', async () => {
    expect((await pub('PUT', `/teacher/exams/${ctx.examId}`, { token: t.teacher, body: { title: 'đổi' } })).status).toBe(409);
    expect((await pub('POST', `/teacher/exams/${ctx.examId}/publish`, { token: t.teacher })).status).toBe(409);
    expect((await pub('DELETE', `/teacher/exams/${ctx.examId}`, { token: t.teacher })).status).toBe(409);
    expect((await pub('DELETE', `/teacher/papers/${ctx.paperId}`, { token: t.teacher })).status).toBe(409);
  });

  it('kỳ thi nháp thiếu quyền sở hữu: giáo viên khác bị từ chối', async () => {
    const other = await pub('POST', '/admin/users', {
      token: t.admin,
      body: { username: `gv_${RUN}`, fullName: 'GV khác', role: 'teacher', password: 'Matkhau@123' }
    });
    expect(other.status).toBe(201);
    const otherToken = await login(`gv_${RUN}`, 'Matkhau@123');
    expect((await pub('GET', `/teacher/exams/${ctx.examId}`, { token: otherToken })).status).toBe(403);
    expect((await pub('GET', `/teacher/exam-results/${ctx.examId}`, { token: otherToken })).status).toBe(403);
  });
});

describe('sinh viên làm bài (UC01A, UC01B, UC01C)', () => {
  it('danh sách và chi tiết chỉ cho sinh viên thuộc đối tượng, không lộ đề hay đáp án', async () => {
    const list1 = await pub('GET', '/student/exams', { token: t.sv1 });
    const mine = list1.body.items.find((e: any) => e.id === ctx.examId);
    expect(mine).toBeTruthy();
    expect(mine.questionCount).toBe(4);
    expect(mine.canStart).toBe(false);
    expect(JSON.stringify(list1.body)).not.toMatch(/paperId|correct|options/i);

    const list3 = await pub('GET', '/student/exams', { token: t.sv3 });
    expect(list3.body.items.find((e: any) => e.id === ctx.examId)).toBeUndefined();
    expect((await pub('GET', `/student/exams/${ctx.examId}`, { token: t.sv3 })).status).toBe(404);

    const detail = await pub('GET', `/student/exams/${ctx.examId}`, { token: t.sv1 });
    expect(detail.status).toBe(200);
    expect(JSON.stringify(detail.body)).not.toMatch(/paperId|correct/i);
  });

  it('chưa đến giờ thì không bắt đầu được; không thuộc đối tượng thì 404', async () => {
    const early = await priv('POST', '/exam-sessions', { token: t.sv1, body: { examId: ctx.examId } });
    expect(early.status).toBe(409);
    expect(early.body.error.code).toBe('NOT_STARTED');
    expect((await priv('POST', '/exam-sessions', { token: t.sv3, body: { examId: ctx.examId } })).status).toBe(404);
  });

  it('đến giờ: bắt đầu, tải đề không có đáp án đúng', async () => {
    await sleep(Math.max(0, ctx.startAt - Date.now() + 500));
    const started = await priv('POST', '/exam-sessions', { token: t.sv1, body: { examId: ctx.examId } });
    expect(started.status).toBe(201);
    ctx.session1 = started.body.session.id;

    const again = await priv('POST', '/exam-sessions', { token: t.sv1, body: { examId: ctx.examId } });
    expect(again.status).toBe(200);
    expect(again.body.session.id).toBe(ctx.session1);

    const s = await priv('GET', `/exam-sessions/${ctx.session1}`, { token: t.sv1 });
    expect(s.status).toBe(200);
    expect(s.body.questions).toHaveLength(4);
    expect(s.raw).not.toContain('correctOptionIds');
    expect(s.body.questions.map((q: any) => q.content)).toEqual(['Câu 1', 'Câu 2', 'Câu 3', 'Câu 4']);
    expect(s.body.questions.map((q: any) => q.allowMultiple)).toEqual([false, true, false, false]);
    ctx.qs = s.body.questions;

    const expiresIn = new Date(s.body.session.expiresAt).getTime() - new Date(s.body.serverTime).getTime();
    expect(expiresIn).toBeGreaterThan(0);
    expect(expiresIn).toBeLessThanOrEqual(60_500);
  });

  it('sinh viên khác không đọc được phiên của người khác', async () => {
    expect((await priv('GET', `/exam-sessions/${ctx.session1}`, { token: t.sv2 })).status).toBe(404);
  });

  it('tự lưu đáp án và đánh dấu xem lại; từ chối lựa chọn sai', async () => {
    const [q1, q2, q3, q4] = ctx.qs;
    const save = (qid: string, body: unknown) =>
      priv('PUT', `/exam-sessions/${ctx.session1}/answers/${qid}`, { token: t.sv1, body });

    expect((await save(q1.id, { selectedOptionIds: ['A'] })).status).toBe(200); // đúng
    expect((await save(q2.id, { selectedOptionIds: ['A', 'C'] })).status).toBe(200); // đúng
    expect((await save(q3.id, { selectedOptionIds: ['A'] })).status).toBe(200); // sai
    expect((await save(q4.id, { flagged: true })).status).toBe(200); // bỏ trống, đánh dấu

    expect((await save(q1.id, { selectedOptionIds: ['Z'] })).status).toBe(422);
    expect((await save(crypto.randomUUID(), { selectedOptionIds: ['A'] })).status).toBe(404);
    expect((await save(q1.id, {})).status).toBe(400);

    const s = await priv('GET', `/exam-sessions/${ctx.session1}`, { token: t.sv1 });
    expect(s.body.answers[q1.id]).toEqual({ selectedOptionIds: ['A'], flagged: false });
    expect(s.body.answers[q4.id]).toEqual({ selectedOptionIds: [], flagged: true });
  });

  it('nộp bài: chốt đáp án, chuyển chờ chấm, không nộp/sửa lại được', async () => {
    const res = await priv('POST', `/exam-sessions/${ctx.session1}/submit`, { token: t.sv1 });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ total: 4, answered: 3, unanswered: 1, status: 'pending_grading', alreadySubmitted: false });
    ctx.submission1 = res.body.submissionId;

    const dup = await priv('POST', `/exam-sessions/${ctx.session1}/submit`, { token: t.sv1 });
    expect(dup.body).toMatchObject({ alreadySubmitted: true, submissionId: ctx.submission1 });

    const edit = await priv('PUT', `/exam-sessions/${ctx.session1}/answers/${ctx.qs[0].id}`, { token: t.sv1, body: { selectedOptionIds: ['B'] } });
    expect(edit.status).toBe(409);
    expect(edit.body.error.code).toBe('SESSION_LOCKED');

    const restart = await priv('POST', '/exam-sessions', { token: t.sv1, body: { examId: ctx.examId } });
    expect(restart.body.error.code).toBe('ALREADY_SUBMITTED');

    const after = await priv('GET', `/exam-sessions/${ctx.session1}`, { token: t.sv1 });
    expect(after.body.session.status).toBe('submitted');
    expect(after.body.questions).toEqual([]);
  });

  it('sinh viên thứ hai làm dở và không nộp (để hệ thống tự nộp khi hết giờ)', async () => {
    const started = await priv('POST', '/exam-sessions', { token: t.sv2, body: { examId: ctx.examId } });
    expect(started.status).toBe(201);
    ctx.session2 = started.body.session.id;
    const s = await priv('GET', `/exam-sessions/${ctx.session2}`, { token: t.sv2 });
    const q1 = s.body.questions[0];
    expect((await priv('PUT', `/exam-sessions/${ctx.session2}/answers/${q1.id}`, { token: t.sv2, body: { selectedOptionIds: ['A'] } })).status).toBe(200);
  });
});

describe('chấm bài và công bố kết quả (UC04A, UC01D, UC02D)', () => {
  const rowOf = async (username: string) => {
    const res = await pub('GET', `/teacher/exam-results/${ctx.examId}`, { token: t.teacher });
    return { res, row: res.body.rows.find((r: any) => r.username === username) };
  };

  it('worker chấm bài đã nộp, giáo viên thấy điểm', async () => {
    const row = await waitFor('bài của sv001 được chấm', async () => {
      const { row } = await rowOf('sv001');
      return row?.submissionStatus === 'graded' ? row : false;
    });
    expect(row.score).toBe(3); // 1 + 2 + 0 + 0
    expect(row.maxScore).toBe(5.5);
  });

  it('sinh viên chưa thấy điểm khi chưa công bố', async () => {
    const list = await pub('GET', '/student/results', { token: t.sv1 });
    const item = list.body.items.find((i: any) => i.examId === ctx.examId);
    expect(item.status).toBe('graded');
    expect(item.score).toBeNull();
    expect(item.maxScore).toBeNull();
    const detail = await pub('GET', `/student/results/${ctx.examId}`, { token: t.sv1 });
    expect(detail.body.review).toBeNull();
    expect(detail.raw).not.toMatch(/correctOptionIds/);
  });

  it('chưa hết giờ và còn thí sinh chưa hoàn thành thì chưa công bố được', async () => {
    const res = await pub('POST', `/teacher/exam-results/${ctx.examId}/publish`, { token: t.teacher, body: { confirm: true } });
    expect(res.status).toBe(409);
    expect(['EXAM_NOT_CLOSED', 'EXAM_IN_PROGRESS']).toContain(res.body.error.code);
  });

  it('giáo viên mở bài làm của sinh viên để kiểm tra', async () => {
    const detail = await pub('GET', `/teacher/exam-results/${ctx.examId}/submissions/${ctx.submission1}`, { token: t.teacher });
    expect(detail.status).toBe(200);
    expect(detail.body.result).toEqual({ score: 3, maxScore: 5.5 });
    expect(detail.body.questions.map((q: any) => q.correct)).toEqual([true, true, false, false]);
    expect(detail.body.questions[2]).toMatchObject({ selectedOptionIds: ['A'], correctOptionIds: ['B'], earned: 0 });
  });

  it('hết giờ: hệ thống khóa bài, tự nộp, rồi kỳ thi tự đóng', async () => {
    const row = await waitFor(
      'bài của sv002 được tự nộp và chấm',
      async () => {
        const { row } = await rowOf('sv002');
        return row?.submissionStatus === 'graded' ? row : false;
      },
      90_000
    );
    expect(row.submitReason).toBe('timeout');
    expect(row.score).toBe(1); // chỉ đúng câu 1
    expect(row.maxScore).toBe(5.5);

    await waitFor('kỳ thi đóng', async () => {
      const res = await pub('GET', `/teacher/exams/${ctx.examId}`, { token: t.teacher });
      return res.body.exam.status === 'closed';
    });

    const late = await priv('PUT', `/exam-sessions/${ctx.session2}/answers/${ctx.qs[0].id}`, { token: t.sv2, body: { selectedOptionIds: ['B'] } });
    expect(late.status).toBe(409);
  });

  it('công bố cần xác nhận; sau đó sinh viên mới xem được điểm', async () => {
    const noConfirm = await pub('POST', `/teacher/exam-results/${ctx.examId}/publish`, { token: t.teacher, body: {} });
    expect(noConfirm.status).toBe(400);

    const stats = (await rowOf('sv001')).res.body.stats;
    expect(stats).toMatchObject({ audience: 2, submitted: 2, graded: 2, averageScore: 2 });

    const ok = await pub('POST', `/teacher/exam-results/${ctx.examId}/publish`, { token: t.teacher, body: { confirm: true } });
    expect(ok.status).toBe(200);
    const again = await pub('POST', `/teacher/exam-results/${ctx.examId}/publish`, { token: t.teacher, body: { confirm: true } });
    expect(again.status).toBe(409);

    const list = await pub('GET', '/student/results', { token: t.sv1 });
    const item = list.body.items.find((i: any) => i.examId === ctx.examId);
    expect(item).toMatchObject({ status: 'published', score: 3, maxScore: 5.5 });

    const detail = await pub('GET', `/student/results/${ctx.examId}`, { token: t.sv1 });
    expect(detail.body.review.questions).toHaveLength(4);
    expect(detail.body.review.questions[2]).toMatchObject({ correctOptionIds: ['B'], correct: false });

    const other = await pub('GET', '/student/results', { token: t.sv2 });
    expect(other.body.items.find((i: any) => i.examId === ctx.examId)).toMatchObject({ status: 'published', score: 1 });
  });
});
