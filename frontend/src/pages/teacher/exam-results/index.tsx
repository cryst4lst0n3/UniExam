import type { SubmissionStatus } from '@uniexam/contracts';
import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { examResultApi } from '../../../entities/submission/api';
import { ReviewList } from '../../../entities/submission/ReviewList';
import type { ResultRow } from '../../../entities/submission/types';
import { PublishResults } from '../../../features/publish-results';
import { examStatusLabel, formatDateTime, formatScore, submissionStatusLabel, useAsync } from '../../../shared/lib';
import { Alert, Badge, Button, Card, ErrorAlert, Modal, PageHeader, Spinner, type BadgeTone } from '../../../shared/ui';
import type { ExamStatus } from '@uniexam/contracts';

const TONE: Record<SubmissionStatus, BadgeTone> = { pending_grading: 'gray', grading: 'blue', graded: 'green', failed: 'red' };

/** UC02D: trang "Kết quả kỳ thi" (chọn kỳ thi) và chi tiết kết quả từng kỳ. */
export default function ExamResultsPage() {
  const { examId } = useParams();
  return examId ? <ResultsOfExam examId={examId} /> : <ExamPicker />;
}

function ExamPicker() {
  const { data, error, loading } = useAsync(() => examResultApi.exams(), []);
  return (
    <>
      <PageHeader title="Kết quả kỳ thi" />
      <ErrorAlert error={error} />
      <Card>
        {loading && !data ? (
          <Spinner />
        ) : data && data.items.length === 0 ? (
          <div className="muted">Chưa có kỳ thi nào được phát hành.</div>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Kỳ thi</th>
                  <th>Môn học</th>
                  <th>Trạng thái</th>
                  <th>Đã nộp</th>
                  <th>Đã chấm</th>
                  <th>Công bố</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {data?.items.map((e) => (
                  <tr key={e.id}>
                    <td>{e.title}</td>
                    <td>{e.subject}</td>
                    <td>{examStatusLabel[e.status as ExamStatus] ?? e.status}</td>
                    <td>
                      {e.submittedCount}/{e.audienceCount}
                    </td>
                    <td>
                      {e.gradedCount}/{e.submittedCount}
                    </td>
                    <td>{e.resultsPublished ? <Badge tone="green">Đã công bố</Badge> : <Badge>Chưa</Badge>}</td>
                    <td className="actions">
                      <Link to={`/teacher/exam-results/${e.id}`}>Xem kết quả</Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </>
  );
}

function ResultsOfExam({ examId }: { examId: string }) {
  const { data, error, loading, reload } = useAsync(() => examResultApi.results(examId), [examId]);
  const [viewing, setViewing] = useState<ResultRow | null>(null);

  if (loading && !data) return <Spinner />;
  if (error || !data) {
    return (
      <>
        <PageHeader title="Kết quả kỳ thi" />
        <ErrorAlert error={error} />
        <Link to="/teacher/exam-results">← Về danh sách kỳ thi</Link>
      </>
    );
  }

  const { exam, rows, stats } = data;
  const ungraded = stats.submitted - stats.graded;
  const blockedReason =
    exam.status !== 'closed' ? 'Chỉ công bố được khi kỳ thi đã đóng (hết giờ và mọi bài đã nộp)' : ungraded > 0 ? `Còn ${ungraded} bài chưa chấm xong` : undefined;

  return (
    <>
      <PageHeader title={exam.title}>
        <Button onClick={reload}>Làm mới</Button>
        <PublishResults examId={examId} published={exam.resultsPublished} blockedReason={blockedReason} onPublished={reload} />
      </PageHeader>

      {!exam.resultsPublished && blockedReason && <Alert kind="info">{blockedReason}.</Alert>}

      <Card>
        <div className="row" style={{ gap: 28 }}>
          <Stat label="Đối tượng dự thi" value={stats.audience} />
          <Stat label="Đã vào thi" value={stats.started} />
          <Stat label="Đã nộp" value={stats.submitted} />
          <Stat label="Đã chấm" value={stats.graded} />
          <Stat label="Điểm trung bình" value={stats.averageScore === null ? '—' : formatScore(stats.averageScore)} />
        </div>
      </Card>

      <Card>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Mã SV</th>
                <th>Họ tên</th>
                <th>Nộp lúc</th>
                <th>Trạng thái chấm</th>
                <th>Điểm</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.studentId}>
                  <td>{r.username}</td>
                  <td>{r.fullName}</td>
                  <td>
                    {formatDateTime(r.submittedAt)}
                    {r.submitReason === 'timeout' && <div className="muted small">Hết giờ, hệ thống tự nộp</div>}
                  </td>
                  <td>
                    {r.submissionStatus ? (
                      <Badge tone={TONE[r.submissionStatus]}>{submissionStatusLabel[r.submissionStatus]}</Badge>
                    ) : r.sessionStatus === 'in_progress' ? (
                      <Badge tone="amber">Đang làm bài</Badge>
                    ) : (
                      <span className="muted">Chưa làm bài</span>
                    )}
                  </td>
                  <td>{r.score !== null ? `${formatScore(r.score)}/${formatScore(r.maxScore)}` : '—'}</td>
                  <td className="actions">
                    {r.submissionId && (
                      <Button small onClick={() => setViewing(r)}>
                        Xem bài làm
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
      <p>
        <Link to="/teacher/exam-results">← Về danh sách kỳ thi</Link>
      </p>

      {viewing && viewing.submissionId && <SubmissionView examId={examId} row={viewing} onClose={() => setViewing(null)} />}
    </>
  );
}

function Stat({ label, value }: { label: string; value: number | string }) {
  return (
    <div>
      <div className="muted small">{label}</div>
      <div style={{ fontSize: 22, fontWeight: 700 }}>{value}</div>
    </div>
  );
}

function SubmissionView({ examId, row, onClose }: { examId: string; row: ResultRow; onClose: () => void }) {
  const { data, error, loading } = useAsync(() => examResultApi.submission(examId, row.submissionId!), [examId, row.submissionId]);
  return (
    <Modal title={`Bài làm của ${row.fullName} (${row.username})`} onClose={onClose} wide footer={<Button onClick={onClose}>Đóng</Button>}>
      <ErrorAlert error={error} />
      {loading && !data ? (
        <Spinner />
      ) : (
        data && (
          <div className="stack">
            {data.result ? (
              <div className="score">
                {formatScore(data.result.score)} / {formatScore(data.result.maxScore)}
              </div>
            ) : (
              <Alert kind="info">Bài chưa được chấm xong.</Alert>
            )}
            <ReviewList review={data} />
          </div>
        )
      )}
    </Modal>
  );
}
