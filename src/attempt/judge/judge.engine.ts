const parseConfig = (config: any) => {
  if (typeof config === 'string') {
    try {
      return JSON.parse(config);
    } catch {
      return null;
    }
  }

  return config;
};

const normalizeValue = (value: unknown): string =>
  String(value ?? '')
    .trim()
    .toLowerCase();

const correctOptionsOf = (config: any): string[] =>
  (Array.isArray(config?.correctIndexes) ? config.correctIndexes : [])
    .map((index: number) => config.options?.[index])
    .filter((option: unknown) => option != null)
    .map(normalizeValue);

// Loose form for answers marked on meaning: no case, punctuation, currency signs or leading article.
const looseValue = (value: unknown): string =>
  normalizeValue(value)
    .replace(/[£$€]/g, '')
    .replace(/[^\p{L}\p{N}.\s]|\.(?!\d)/gu, ' ')
    .replace(/^(the|a|an)\s+/, '')
    .replace(/\s+/g, ' ')
    .trim();

const editDistance = (a: string, b: string): number => {
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    const current = [i];
    for (let j = 1; j <= b.length; j += 1) {
      current[j] = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    previous = current;
  }
  return previous[b.length];
};

// Small spelling slips pass; numbers must match exactly, since a wrong number is a wrong answer.
export const closeEnough = (studentAnswer: string, expected: string): boolean => {
  const student = looseValue(studentAnswer);
  const answer = looseValue(expected);
  if (!student) return false;
  if (student === answer) return true;
  if (/\d/.test(student) || /\d/.test(answer)) return false;
  const allowed = answer.length >= 8 ? 2 : answer.length >= 4 ? 1 : 0;
  return editDistance(student, answer) <= allowed;
};

export const gapResults = (config: any, studentData: any): boolean[] => {
  const parsedConfig = parseConfig(config);
  const expected = Array.isArray(parsedConfig?.gapAnswers)
    ? parsedConfig.gapAnswers
    : [];
  const answers = Array.isArray(studentData) ? studentData : [];
  return expected.map((entry: unknown, index: number) => {
    const student = answers[index];
    if (typeof student !== 'string') return false;
    const alternatives = String(entry ?? '')
      .split(' / ')
      .map((part) => part.trim())
      .filter(Boolean);
    return alternatives.some((alternative) =>
      parsedConfig?.ignoreSpelling
        ? closeEnough(student, alternative)
        : normalizeValue(student) === normalizeValue(alternative),
    );
  });
};

const extractMatchingPairsFromConfig = (config: any): string[] => {
  if (Array.isArray(config?.pairs)) {
    return config.pairs
      .filter((pair: any) => pair?.left && pair?.right)
      .map(
        (pair: any) =>
          `${normalizeValue(pair.left)}::${normalizeValue(pair.right)}`,
      );
  }

  const leftItems = Array.isArray(config?.leftItems) ? config.leftItems : [];
  const rightItems = Array.isArray(config?.rightItems) ? config.rightItems : [];
  const matches = config?.matches ?? {};

  return leftItems
    .map((left: any, leftIndex: number) => {
      const rightIndex = matches[String(leftIndex)] ?? matches[leftIndex];

      if (typeof rightIndex !== 'number') return null;

      const rightRaw = rightItems[rightIndex];
      const right =
        typeof rightRaw === 'string'
          ? rightRaw
          : typeof rightRaw?.value === 'string'
            ? rightRaw.value
            : '';

      if (!left || !right) return null;

      return `${normalizeValue(left)}::${normalizeValue(right)}`;
    })
    .filter((pair: any) => Boolean(pair));
};

const extractWordBoxAnswersFromConfig = (config: any): string[] => {
  if (Array.isArray(config?.sentences)) {
    return config.sentences.map((sentence: any) => {
      if (typeof sentence === 'string') return '';
      return normalizeValue(sentence?.answer);
    });
  }

  if (Array.isArray(config?.items)) {
    return config.items.map((item: any) => normalizeValue(item?.word));
  }

  return [];
};

export const judgeAnswer = (
  type: string,
  config: any,
  studentData: any,
): boolean => {
  const parsedConfig = parseConfig(config);

  if (!parsedConfig) return false;

  switch (type) {
    case 'TRUE_FALSE': // stored like an MCQ: options ["TRUE","FALSE"] + correctIndex
    case 'MCQ': {
      const keys = correctOptionsOf(parsedConfig);
      if (keys.length > 1) {
        // "Choose 2 answers": every correct option and nothing else.
        if (!Array.isArray(studentData)) return false;
        const chosen = new Set(studentData.map(normalizeValue));
        return chosen.size === keys.length && keys.every((key) => chosen.has(key));
      }
      if (typeof studentData !== 'string') return false;

      const correctOption = parsedConfig.options?.[parsedConfig.correctIndex];

      return (
        studentData.trim().toLowerCase() ===
        String(correctOption).trim().toLowerCase()
      );
    }

    case 'GAP_FILL': {
      if (typeof studentData !== 'string') return false;

      const correctAnswer =
        parsedConfig.answer ??
        parsedConfig.correctAnswer ??
        parsedConfig.options?.[parsedConfig.correctIndex];

      return (
        studentData.trim().toLowerCase() ===
        String(correctAnswer).trim().toLowerCase()
      );
    }

    case 'QUESTION_ANSWER': {
      if (
        Array.isArray(parsedConfig.gapAnswers) &&
        parsedConfig.gapAnswers.length > 1
      ) {
        if (!Array.isArray(studentData)) return false;
        const results = gapResults(parsedConfig, studentData);
        return results.length > 0 && results.every(Boolean);
      }

      if (typeof studentData !== 'string') return false;

      if (!parsedConfig.answer) return false;

      const accepted = [parsedConfig.answer, ...String(parsedConfig.acceptedAnswers ?? '').split('\n')]
        .map((answer) => String(answer).trim())
        .filter(Boolean);
      return accepted.some((answer) =>
        parsedConfig.ignoreSpelling
          ? closeEnough(studentData, answer)
          : normalizeValue(studentData) === normalizeValue(answer),
      );
    }

    case 'MATCHING': {
      if (!Array.isArray(studentData)) {
        return false;
      }

      const result = judgeMatchingAnswer(parsedConfig, studentData);

      return result.isCorrect;
    }

    case 'ORDERING': {
      // Student submits the item texts in their chosen order.
      if (!Array.isArray(studentData)) return false;

      const correctItems = Array.isArray(parsedConfig.items)
        ? parsedConfig.items
        : [];
      if (correctItems.length === 0) return false;
      if (studentData.length !== correctItems.length) return false;

      // Correct only if every position matches the stored order exactly.
      return correctItems.every(
        (item: any, index: number) =>
          normalizeValue(studentData[index]) === normalizeValue(item),
      );
    }

    case 'WORD_BOX_MATCH': {
      if (!Array.isArray(studentData)) return false;

      const expectedAnswers = extractWordBoxAnswersFromConfig(parsedConfig);
      if (expectedAnswers.length === 0) return false;

      const matchedCount = expectedAnswers.reduce(
        (count: number, expected: string, index: number) => {
          if (!expected) return count;

          const studentAnswer = normalizeValue(studentData[index]);
          return studentAnswer && studentAnswer === expected
            ? count + 1
            : count;
        },
        0,
      );

      // Internal judging for word-box: count as correct if at least one sentence is correct.
      return matchedCount > 0;
    }

    default:
      return false;
  }
};

const judgeMatchingAnswer = (
  config: any,
  studentData: unknown[],
): {
  isCorrect: boolean;
  matchedCount: number;
  totalPairs: number;
  percentage: number;
} => {
  const correctPairs = extractMatchingIndexPairsFromConfig(config);

  if (correctPairs.length === 0) {
    return {
      isCorrect: false,
      matchedCount: 0,
      totalPairs: 0,
      percentage: 0,
    };
  }

  const correctSet = new Set(correctPairs);

  const studentPairs = studentData
    .map((item) => normalizeMatchingStudentPair(item))
    .filter((item): item is string => Boolean(item));

  const matchedCount = studentPairs.filter((pair) =>
    correctSet.has(pair),
  ).length;

  const totalPairs = correctPairs.length;

  return {
    isCorrect: matchedCount === totalPairs,
    matchedCount,
    totalPairs,
    percentage: Math.round((matchedCount / totalPairs) * 100),
  };
};

const extractMatchingIndexPairsFromConfig = (config: any): string[] => {
  if (config?.matches && typeof config.matches === 'object') {
    return Object.entries(config.matches)
      .filter(([, rightIndex]) => typeof rightIndex === 'number')
      .map(([leftIndex, rightIndex]) => {
        return `${leftIndex}::${rightIndex}`;
      });
  }

  return [];
};

const normalizeMatchingStudentPair = (value: unknown): string | null => {
  if (typeof value !== 'string') return null;

  const [leftRaw, rightRaw] = value.split('::');

  if (!leftRaw || !rightRaw) return null;

  const leftIndex = leftRaw.split('-')[0];
  const rightIndex = rightRaw.split('-')[0];

  if (leftIndex === undefined || rightIndex === undefined) return null;

  return `${leftIndex}::${rightIndex}`;
};
