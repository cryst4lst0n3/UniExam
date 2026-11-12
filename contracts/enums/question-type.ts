/** Hiện chỉ hỗ trợ trắc nghiệm; thêm loại mới cần thêm grader tương ứng trong grading-worker. */
export const QUESTION_TYPES = ['multiple_choice'] as const;
export type QuestionType = (typeof QUESTION_TYPES)[number];

export const DIFFICULTIES = ['easy', 'medium', 'hard'] as const;
export type Difficulty = (typeof DIFFICULTIES)[number];
