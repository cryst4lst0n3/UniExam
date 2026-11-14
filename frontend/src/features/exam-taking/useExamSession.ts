import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { sessionApi } from '../../entities/submission/api';
import type { SavedAnswer, SessionPayload, SubmitResult } from '../../entities/submission/types';
import { Autosaver, type SaveStatus } from './autosave';

const EMPTY: SavedAnswer = { selectedOptionIds: [], flagged: false };

/**
 * Trạng thái của một phiên làm bài: tải đề, giữ đáp án cục bộ, tự lưu, đồng hồ theo giờ server, nộp bài.
 * Đáp án luôn cập nhật ngay trên giao diện; việc lưu lên server chạy nền qua Autosaver.
 */
export function useExamSession(sessionId: string) {
  const [payload, setPayload] = useState<SessionPayload>();
  const [answers, setAnswers] = useState<Record<string, SavedAnswer>>({});
  const [error, setError] = useState<Error>();
  const [loading, setLoading] = useState(true);
  const [saveStatus, setSaveStatus] = useState<SaveStatus>('idle');
  /** serverTime - Date.now() tại lúc tải: bù lệch đồng hồ giữa máy sinh viên và server. */
  const [offsetMs, setOffsetMs] = useState(0);

  const load = useCallback(async () => {
    const data = await sessionApi.get(sessionId);
    setPayload(data);
    setAnswers(data.answers);
    setOffsetMs(Date.parse(data.serverTime) - Date.now());
    return data;
  }, [sessionId]);

  const loadRef = useRef(load);
  loadRef.current = load;

  const saver = useMemo(
    () =>
      new Autosaver({
        save: (questionId, patch) => sessionApi.saveAnswer(sessionId, questionId, patch),
        onStatus: setSaveStatus,
        // Server báo đã khóa: tải lại để hiển thị trạng thái đã nộp/hết giờ.
        onLocked: () => void loadRef.current().catch(() => undefined)
      }),
    [sessionId]
  );

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    load()
      .catch((e: unknown) => !cancelled && setError(e instanceof Error ? e : new Error(String(e))))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [load]);

  useEffect(() => () => saver.dispose(), [saver]);

  const answerOf = useCallback((questionId: string): SavedAnswer => answers[questionId] ?? EMPTY, [answers]);

  const update = useCallback(
    (questionId: string, patch: Partial<SavedAnswer>) => {
      setAnswers((prev) => ({ ...prev, [questionId]: { ...(prev[questionId] ?? EMPTY), ...patch } }));
      saver.enqueue(questionId, patch);
    },
    [saver]
  );

  const select = useCallback(
    (questionId: string, optionId: string, allowMultiple: boolean) => {
      const current = answers[questionId]?.selectedOptionIds ?? [];
      const next = allowMultiple
        ? current.includes(optionId)
          ? current.filter((id) => id !== optionId)
          : [...current, optionId]
        : [optionId];
      update(questionId, { selectedOptionIds: next });
    },
    [answers, update]
  );

  const clear = useCallback((questionId: string) => update(questionId, { selectedOptionIds: [] }), [update]);
  const fillBlank = useCallback((questionId: string, text: string) => update(questionId, { selectedOptionIds: text ? [text] : [] }), [update]);
  const toggleFlag = useCallback((questionId: string) => update(questionId, { flagged: !answerOf(questionId).flagged }), [answerOf, update]);

  /** Lưu nốt đáp án còn chờ rồi nộp. Ném lỗi nếu chưa lưu hết để sinh viên thử lại thay vì mất đáp án. */
  const submit = useCallback(async (): Promise<SubmitResult> => {
    const saved = await saver.flush();
    if (!saved) throw new Error('Chưa lưu được đáp án mới nhất. Hãy kiểm tra kết nối mạng rồi thử nộp lại.');
    const result = await sessionApi.submit(sessionId);
    await load();
    return result;
  }, [saver, sessionId, load]);

  /** Hết giờ: server tự nộp khi tải lại phiên. */
  const expire = useCallback(() => {
    void saver
      .flush()
      .then(() => load())
      .catch(() => undefined);
  }, [saver, load]);

  const counts = useMemo(() => {
    const questions = payload?.questions ?? [];
    const answered = questions.filter((q) => answers[q.id]?.selectedOptionIds.some((value) => value.trim().length > 0)).length;
    const flagged = questions.filter((q) => answers[q.id]?.flagged).length;
    return { total: questions.length, answered, unanswered: questions.length - answered, flagged };
  }, [payload, answers]);

  return { payload, loading, error, saveStatus, offsetMs, answerOf, select, fillBlank, clear, toggleFlag, submit, expire, counts };
}
