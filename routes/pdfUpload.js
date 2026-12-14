const express = require('express');
const router = express.Router();
const multer = require('multer');
const adminAuth = require('../middleware/adminAuth');
const { Op } = require('sequelize');
const { Question, Answer, Test, QuestionTag, QuestionTagMap, Flashcard, FlashcardTagMap, FlashcardTopic, Subject, University } = require('../models');
const { parseLinkedQuestionsFromText, parseMixedUsmleQuestionsFromText } = require('../utils/usmleLinkedQuestions');
const {
  SA_BLOCK_COUNT,
  SA_QUESTIONS_PER_BLOCK,
  SA_TIMER_MINUTES,
  isBlockExamTest,
  getQuestionsPerBlock,
  loadSaBlockQuestionRows,
  countQuestionsInSaBlock
} = require('../utils/usmleSelfAssessment');
const { parseFlashcardsFromText } = require('../utils/parseFlashcardsTxt');
const { extractTxtAnswers, mapAnswersWithCorrect, isValidCorrectIndex, extractQuotedField, normalizeTxt } = require('../utils/txtQuestionAnswers');
const { normalizeTagName, slugifyTag, resolveCanonicalTagsByNames, hasRequiredSubjectAndSystem } = require('../utils/usmleTagNormalize');

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 10 * 1024 * 1024
  },
  fileFilter: (req, file, cb) => {
    if (file.mimetype === 'text/plain' || file.originalname.endsWith('.txt')) {
      cb(null, true);
    } else {
      cb(new Error('Только TXT файлы разрешены'), false);
    }
  }
});

function parseTagNames(raw) {
  if (raw == null) return [];
  return [...new Set(String(raw)
    .split(/[,;|]/)
    .map((s) => normalizeTagName(s.trim()))
    .filter(Boolean))];
}

/** Только фиксированные Subject/System/(ECG) — неизвестные из TXT пропускаются. */
async function findOrCreateTagsByNames(tagNames) {
  return resolveCanonicalTagsByNames(tagNames);
}

async function syncQuestionTagsByModels(questionId, tags) {
  await QuestionTagMap.destroy({ where: { questionId } });
  if (!tags.length) return [];
  for (const tag of tags) {
    await QuestionTagMap.findOrCreate({
      where: { questionId, tagId: tag.id },
      defaults: { questionId, tagId: tag.id }
    });
  }
  return tags.map((t) => ({ id: t.id, name: t.name, slug: t.slug }));
}

async function syncFlashcardTagsByModels(flashcardId, tags) {
  await FlashcardTagMap.destroy({ where: { flashcardId } });
  if (!tags.length) return [];
  for (const tag of tags) {
    await FlashcardTagMap.findOrCreate({
      where: { flashcardId, tagId: tag.id },
      defaults: { flashcardId, tagId: tag.id }
    });
  }
  return tags.map((t) => ({ id: t.id, name: t.name, slug: t.slug }));
}

async function findOrCreateUniFlashcardTopic(universityId, rawName) {
  const name = String(rawName || '').trim();
  if (!name || !universityId) return null;
  let topic = await FlashcardTopic.findOne({
    where: {
      universityId,
      name: { [Op.iLike]: name }
    }
  });
  if (topic) {
    if (!topic.isActive) {
      topic.isActive = true;
      await topic.save();
    }
    return topic;
  }
  try {
    return await FlashcardTopic.create({
      name,
      universityId,
      sortOrder: 0,
      isActive: true
    });
  } catch (error) {
    if (error.name === 'SequelizeUniqueConstraintError') {
      return FlashcardTopic.findOne({
        where: { universityId, name: { [Op.iLike]: name } }
      });
    }
    throw error;
  }
}

async function saveParsedFlashcards(cards, { testId, stepGroup = 'step1' } = {}) {
  const parsedTestId = testId ? parseInt(testId, 10) : null;
  const normalizedStep = ['step1', 'step2', 'step3'].includes(stepGroup) ? stepGroup : 'step1';
  const scopeWhere = {
    programType: 'usmle',
    stepGroup: normalizedStep,
    isActive: true,
    testId: Number.isFinite(parsedTestId) ? parsedTestId : null
  };

  let nextSortOrder = await Flashcard.max('sortOrder', { where: scopeWhere });
  nextSortOrder = Number.isFinite(nextSortOrder) ? nextSortOrder + 1 : 0;

  const savedCards = [];
  let createdCount = 0;
  let updatedCount = 0;

  for (const card of cards) {
    const externalId = card.externalId != null ? String(card.externalId).trim() : '';
    const payload = {
      frontText: card.frontText,
      backText: card.backText,
      keyword: card.keyword || null,
      programType: 'usmle',
      universityId: null,
      subjectId: null,
      topicId: null,
      testId: scopeWhere.testId,
      stepGroup: normalizedStep,
      isFree: false,
      isActive: true
    };

    let row = null;
    let wasUpdated = false;
    if (externalId) {
      row = await Flashcard.findOne({
        where: { ...scopeWhere, externalId }
      });
    }

    if (row) {
      row.frontText = payload.frontText;
      row.backText = payload.backText;
      row.keyword = payload.keyword;
      row.programType = 'usmle';
      await row.save();
      wasUpdated = true;
      updatedCount++;
    } else {
      const sortFromId = externalId && /^\d+$/.test(externalId) ? parseInt(externalId, 10) : null;
      row = await Flashcard.create({
        ...payload,
        externalId: externalId || null,
        frontImageUrl: null,
        backImageUrl: null,
        sortOrder: Number.isFinite(sortFromId) ? sortFromId : nextSortOrder++
      });
      createdCount++;
    }

    let tags = [];
    if (card.topicName) {
      const tagModels = await findOrCreateTagsByNames([card.topicName]);
      tags = await syncFlashcardTagsByModels(row.id, tagModels);
    }

    savedCards.push({
      id: row.id,
      externalId: row.externalId,
      frontText: row.frontText,
      backText: row.backText,
      keyword: row.keyword,
      frontImageUrl: row.frontImageUrl,
      backImageUrl: row.backImageUrl,
      topicName: card.topicName || null,
      tags,
      updated: wasUpdated
    });
  }

  return { cards: savedCards, createdCount, updatedCount };
}

async function saveParsedUniversityFlashcards(cards, {
  universityId,
  subjectId = null,
  isFree = false
} = {}) {
  const uniId = parseInt(universityId, 10);
  const subjId = subjectId ? parseInt(subjectId, 10) : null;
  if (!Number.isFinite(uniId) || uniId <= 0) {
    throw new Error('Укажите университет');
  }

  const scopeWhere = {
    programType: 'university',
    universityId: uniId,
    isActive: true
  };

  let nextSortOrder = await Flashcard.max('sortOrder', { where: scopeWhere });
  nextSortOrder = Number.isFinite(nextSortOrder) ? nextSortOrder + 1 : 0;

  const savedCards = [];
  let createdCount = 0;
  let updatedCount = 0;

  for (const card of cards) {
    const externalId = card.externalId != null ? String(card.externalId).trim() : '';
    const topic = card.topicName
      ? await findOrCreateUniFlashcardTopic(uniId, card.topicName)
      : null;

    const payload = {
      frontText: card.frontText,
      backText: card.backText,
      keyword: card.keyword || null,
      programType: 'university',
      universityId: uniId,
      subjectId: Number.isFinite(subjId) ? subjId : null,
      topicId: topic?.id || null,
      testId: null,
      stepGroup: null,
      isFree: !!isFree,
      isActive: true
    };

    let row = null;
    let wasUpdated = false;
    if (externalId) {
      row = await Flashcard.findOne({
        where: { ...scopeWhere, externalId }
      });
    }

    if (row) {
      Object.assign(row, payload);
      await row.save();
      wasUpdated = true;
      updatedCount++;
    } else {
      const sortFromId = externalId && /^\d+$/.test(externalId) ? parseInt(externalId, 10) : null;
      row = await Flashcard.create({
        ...payload,
        externalId: externalId || null,
        frontImageUrl: null,
        backImageUrl: null,
        sortOrder: Number.isFinite(sortFromId) ? sortFromId : nextSortOrder++
      });
      createdCount++;
    }

    savedCards.push({
      id: row.id,
      externalId: row.externalId,
      frontText: row.frontText,
      backText: row.backText,
      keyword: row.keyword,
      topicName: topic?.name || card.topicName || null,
      topicId: row.topicId,
      subjectId: row.subjectId,
      updated: wasUpdated
    });
  }

  return { cards: savedCards, createdCount, updatedCount };
}

async function handleFlashcardsTxtUpload(req, res) {
  if (!req.file) {
    res.status(400).json({ error: 'TXT файл не загружен' });
    return;
  }

  try {
    const { ensureFlashcardsSchema } = require('../utils/ensureFlashcardsSchema');
    await ensureFlashcardsSchema();
  } catch (e) {
    console.warn('ensureFlashcardsSchema (upload):', e.message);
  }

  const programType = String(req.body.programType || 'usmle').toLowerCase() === 'university'
    ? 'university'
    : 'usmle';

  if (programType === 'university') {
    const universityId = parseInt(req.body.universityId, 10);
    const topicId = req.body.topicId ? parseInt(req.body.topicId, 10) : null;
    const isFree = req.body.isFree === true || req.body.isFree === 'true' || req.body.isFree === '1';

    if (!Number.isFinite(universityId) || universityId <= 0) {
      res.status(400).json({ error: 'Выберите университет' });
      return;
    }
    const uni = await University.findByPk(universityId);
    if (!uni) {
      res.status(404).json({ error: 'Университет не найден' });
      return;
    }

    let defaultTopic = null;
    if (Number.isFinite(topicId) && topicId > 0) {
      const topic = await FlashcardTopic.findByPk(topicId);
      if (!topic || !topic.isActive || Number(topic.universityId) !== universityId) {
        res.status(400).json({ error: 'Предмет карточек не найден для этого университета' });
        return;
      }
      defaultTopic = topic.name;
    }

    const text = req.file.buffer.toString('utf8');
    if (!text || text.trim().length === 0) {
      res.status(400).json({ error: 'TXT файл пуст', message: 'Убедитесь, что файл содержит текст.' });
      return;
    }

    const cards = parseFlashcardsFromText(text, {
      requireTopic: !defaultTopic,
      defaultTopic: defaultTopic || null
    });
    const stats = cards._parseStats || {};
    if (cards.length === 0) {
      let hint = 'Нужны поля "ID", "Front", "Back". Предмет: === Предмет === или выберите предмет по умолчанию.';
      if (stats.idBlocks === 0) {
        hint = 'В файле не найдено ни одного "ID":"...". Проверьте кавычки и формат.';
      } else if (stats.missingFrontBack > 0 && stats.accepted === 0) {
        hint = `Найдено блоков ID: ${stats.idBlocks}, но нет пар Front/Back (можно Q/A).`;
      } else if (stats.missingTopic > 0 && stats.accepted === 0) {
        hint = 'Укажите предметы через === Предмет === или выберите предмет по умолчанию.';
      }
      res.status(400).json({ error: `Не удалось найти flashcards в TXT. ${hint}`, stats });
      return;
    }

    const { cards: savedCards, createdCount, updatedCount } = await saveParsedUniversityFlashcards(cards, {
      universityId,
      subjectId: null,
      isFree
    });
    const parts = [`${savedCards.length} flashcards`];
    if (createdCount) parts.push(`${createdCount} новых`);
    if (updatedCount) parts.push(`${updatedCount} обновлено`);
    res.json({
      message: `Успешно: ${parts.join(', ')}`,
      cards: savedCards,
      createdCount,
      updatedCount
    });
    return;
  }

  const { testId, stepGroup } = req.body;
  if (testId) {
    const test = await Test.findByPk(testId);
    if (!test) {
      res.status(404).json({ error: 'Тест не найден' });
      return;
    }
    if (test.programType !== 'usmle') {
      res.status(400).json({ error: 'Flashcards доступны только для тестов USMLE' });
      return;
    }
  }

  const text = req.file.buffer.toString('utf8');
  if (!text || text.trim().length === 0) {
    res.status(400).json({
      error: 'TXT файл пуст',
      message: 'Убедитесь, что файл содержит текст.'
    });
    return;
  }

  const cards = parseFlashcardsFromText(text, { requireTopic: true });
  const stats = cards._parseStats || {};
  if (cards.length === 0) {
    let hint = 'Нужны поля "ID", "Front", "Back" и тема.';
    if (stats.idBlocks === 0) {
      hint = 'В файле не найдено ни одного "ID":"...". Проверьте кавычки и формат.';
    } else if (stats.missingFrontBack > 0 && stats.accepted === 0) {
      hint = `Найдено блоков ID: ${stats.idBlocks}, но нет пар Front/Back (можно Q/A).`;
    } else if (stats.missingTopic > 0 && stats.accepted === 0) {
      hint = `Найдены карточки (${stats.idBlocks}), но без темы. Добавьте секцию === Topic === или поле "Topic":"...".`;
    }
    res.status(400).json({
      error: `Не удалось найти flashcards в TXT. ${hint}`,
      stats
    });
    return;
  }

  const { cards: savedCards, createdCount, updatedCount } = await saveParsedFlashcards(cards, { testId, stepGroup });
  const parts = [`${savedCards.length} flashcards`];
  if (createdCount) parts.push(`${createdCount} новых`);
  if (updatedCount) parts.push(`${updatedCount} обновлено`);
  res.json({
    message: `Успешно: ${parts.join(', ')}`,
    cards: savedCards,
    createdCount,
    updatedCount
  });
}

async function saveParsedQuestions(testId, questions, { perQuestionTags = false, saBlockIndex = null, asDraft = true } = {}) {
  const { normalizeQuestionText, loadNormalizedTextMap } = require('../utils/questionDuplicates');
  const createdQuestions = [];
  const skippedDuplicates = [];
  const blockIdx = saBlockIndex != null ? parseInt(saBlockIndex, 10) : null;
  const tid = parseInt(testId, 10);
  const existingNorm = await loadNormalizedTextMap(Question, tid);
  const batchNorm = new Set();

  for (const q of questions) {
    const key = normalizeQuestionText(q.text);
    if (key && (existingNorm.has(key) || batchNorm.has(key))) {
      skippedDuplicates.push({
        text: String(q.text || '').slice(0, 240),
        existingId: existingNorm.get(key) || null,
        reason: existingNorm.has(key) ? 'already_in_test' : 'duplicate_in_file'
      });
      continue;
    }

    const payload = {
      text: q.text,
      testId: tid,
      explanation: q.explanation || null,
      isDraft: asDraft !== false
    };
    if (Number.isFinite(blockIdx) && blockIdx >= 1 && blockIdx <= 4) {
      payload.saBlockIndex = blockIdx;
    }
    const question = await Question.create(payload);

    const createdAnswers = [];
    for (const answer of q.answers) {
      const row = await Answer.create({
        text: answer.text,
        isCorrect: answer.isCorrect,
        questionId: question.id
      });
      createdAnswers.push({
        id: row.id,
        text: row.text,
        isCorrect: Boolean(row.isCorrect),
        imageUrl: row.imageUrl || null
      });
    }

    let tags = [];
    if (perQuestionTags) {
      const tagModels = await findOrCreateTagsByNames(q.tagNames || []);
      tags = await syncQuestionTagsByModels(question.id, tagModels);
    }

    if (key) {
      batchNorm.add(key);
      existingNorm.set(key, question.id);
    }

    createdQuestions.push({
      id: question.id,
      text: question.text,
      explanation: question.explanation || null,
      imageUrl: question.imageUrl || null,
      answersCount: createdAnswers.length,
      hasExplanation: Boolean(q.explanation),
      answers: createdAnswers,
      tags
    });
  }
  return { createdQuestions, skippedDuplicates };
}

function buildUploadResultMessage(createdCount, skippedDuplicates, baseLabel) {
  const skipped = Array.isArray(skippedDuplicates) ? skippedDuplicates.length : 0;
  const parts = [];
  if (createdCount > 0) {
    parts.push(`${baseLabel}: ${createdCount}`);
  } else {
    parts.push('Новых вопросов нет');
  }
  if (skipped > 0) {
    parts.push(`пропущено дублей: ${skipped}`);
  }
  if (createdCount > 0) {
    parts.push('Нажмите «Готово», чтобы опубликовать.');
  } else if (skipped > 0) {
    parts.push('Такие вопросы уже есть в тесте — повторная загрузка удалена.');
  }
  return parts.join('. ');
}

async function handleTxtUpload(req, res, parseOptions) {
  if (!req.file) {
    res.status(400).json({ error: 'TXT файл не загружен' });
    return;
  }

  const { testId } = req.body;
  if (!testId) {
    res.status(400).json({ error: 'ID теста обязателен' });
    return;
  }

  const test = await Test.findByPk(testId);
  if (!test) {
    res.status(404).json({ error: 'Тест не найден' });
    return;
  }

  if (parseOptions.requireUsmle && test.programType !== 'usmle') {
    res.status(400).json({ error: 'Загрузка с объяснениями и тегами доступна только для тестов USMLE' });
    return;
  }

  if (parseOptions.requireExplanation) {
    const { syncTestHasExplanations } = require('../utils/syncTestExplanations');
    await syncTestHasExplanations(test.id, true);
  }

  const text = normalizeTxt(req.file.buffer.toString('utf8'));
  if (!text || text.trim().length === 0) {
    res.status(400).json({
      error: 'TXT файл пуст',
      message: 'Убедитесь, что файл содержит текст.'
    });
    return;
  }

  const questions = parseQuestionsFromText(text, parseOptions);
  const stats = questions._parseStats || {};
  if (questions.length === 0) {
    let hint = parseOptions.requireExplanation && parseOptions.requireTags
      ? 'Нужны поля ID, Q, A1–A30, Correct, E, Subject/System/Tags.'
      : parseOptions.requireExplanation
        ? 'Нужны поля ID, Q, A1–A30, Correct и E (объяснение).'
        : 'Нужны поля ID, Q, A1–A30, Correct.';
    if (stats.idBlocks === 0) {
      hint = 'В файле не найдено ни одного "ID":"...". Проверьте кавычки.';
    } else if (stats.missingQ > 0 && stats.accepted === 0) {
      hint = `Найдено блоков ID: ${stats.idBlocks}, но нет поля "Q".`;
    } else if (stats.missingAnswers > 0 && stats.accepted === 0) {
      hint = `Найдено блоков ID: ${stats.idBlocks}, но мало ответов A1/A2… (нужно ≥ 2).`;
    } else if (stats.missingCorrect > 0 && stats.accepted === 0) {
      hint = `Найдено блоков ID: ${stats.idBlocks}, но нет/неверный "Correct".`;
    } else if (stats.missingExplanation > 0 && stats.accepted === 0) {
      hint = `Найдено вопросов без поля "E" (объяснение): ${stats.missingExplanation}.`;
    } else if (stats.missingTags > 0 && stats.accepted === 0) {
      hint = `Найдено вопросов без Subject и System: ${stats.missingTags}. Нужны оба поля.`;
    }
    res.status(400).json({ error: `Не удалось найти вопросы в TXT. ${hint}`, stats });
    return;
  }

  const { createdQuestions, skippedDuplicates } = await saveParsedQuestions(testId, questions, {
    perQuestionTags: Boolean(parseOptions.requireTags || parseOptions.parseTags),
    asDraft: true
  });
  res.json({
    message: buildUploadResultMessage(createdQuestions.length, skippedDuplicates, 'Подготовлено вопросов (черновик)'),
    questions: createdQuestions,
    skippedDuplicates,
    skippedCount: skippedDuplicates.length
  });
}

async function handleLinkedTxtUpload(req, res) {
  if (!req.file) {
    res.status(400).json({ error: 'TXT файл не загружен' });
    return;
  }

  const { testId } = req.body;
  if (!testId) {
    res.status(400).json({ error: 'ID теста обязателен' });
    return;
  }

  const test = await Test.findByPk(testId);
  if (!test) {
    res.status(404).json({ error: 'Тест не найден' });
    return;
  }

  if (test.programType !== 'usmle') {
    res.status(400).json({ error: 'Связанные вопросы доступны только для тестов USMLE' });
    return;
  }

  const { syncTestHasExplanations } = require('../utils/syncTestExplanations');
  await syncTestHasExplanations(test.id, true);

  const text = normalizeTxt(req.file.buffer.toString('utf8'));
  if (!text || text.trim().length === 0) {
    res.status(400).json({
      error: 'TXT файл пуст',
      message: 'Убедитесь, что файл содержит текст.'
    });
    return;
  }

  const questions = parseLinkedQuestionsFromText(text, {
    requireExplanation: true,
    requireTags: true,
    parseTags: true
  });

  if (questions.length === 0) {
    res.status(400).json({
      error: 'Не удалось найти связанные вопросы в TXT. Проверьте формат: GroupID, ID, Q, A1–A30, Correct, E, Subject, System.'
    });
    return;
  }

  const { createdQuestions, skippedDuplicates } = await saveParsedQuestions(testId, questions, {
    perQuestionTags: true,
    asDraft: true
  });

  res.json({
    message: buildUploadResultMessage(createdQuestions.length, skippedDuplicates, 'Подготовлено связанных USMLE вопросов (черновик)'),
    questions: createdQuestions,
    skippedDuplicates,
    skippedCount: skippedDuplicates.length
  });
}

async function handleMixedTxtUpload(req, res) {
  if (!req.file) {
    res.status(400).json({ error: 'TXT файл не загружен' });
    return;
  }

  const { testId } = req.body;
  if (!testId) {
    res.status(400).json({ error: 'ID теста обязателен' });
    return;
  }

  const test = await Test.findByPk(testId);
  if (!test) {
    res.status(404).json({ error: 'Тест не найден' });
    return;
  }

  if (test.programType !== 'usmle') {
    res.status(400).json({ error: 'Смешанная загрузка доступна только для тестов USMLE' });
    return;
  }

  const { syncTestHasExplanations } = require('../utils/syncTestExplanations');
  await syncTestHasExplanations(test.id, true);

  const text = normalizeTxt(req.file.buffer.toString('utf8'));
  if (!text || text.trim().length === 0) {
    res.status(400).json({
      error: 'TXT файл пуст',
      message: 'Убедитесь, что файл содержит текст.'
    });
    return;
  }

  const questions = parseMixedUsmleQuestionsFromText(text);
  const stats = questions._parseStats || {};

  if (questions.length === 0) {
    let hint = 'Нужны поля ID, Q, A1–A30, Correct, E, Subject/System/Tags. Для связанных — ещё GroupID.';
    if (stats.idBlocks === 0) {
      hint = 'В файле не найдено ни одного "ID":"...". Проверьте кавычки.';
    } else if (stats.missingQ > 0 && stats.accepted === 0) {
      hint = `Найдено блоков ID: ${stats.idBlocks}, но нет поля "Q".`;
    } else if (stats.missingAnswers > 0 && stats.accepted === 0) {
      hint = `Найдено блоков ID: ${stats.idBlocks}, но мало ответов A1/A2… (нужно ≥ 2).`;
    } else if (stats.missingCorrect > 0 && stats.accepted === 0) {
      hint = `Найдено блоков ID: ${stats.idBlocks}, но нет/неверный "Correct".`;
    } else if (stats.missingExplanation > 0 && stats.accepted === 0) {
      hint = `Найдено вопросов без поля "E" (объяснение): ${stats.missingExplanation}.`;
    } else if (stats.missingTags > 0 && stats.accepted === 0) {
      hint = `Найдено вопросов без Subject и System: ${stats.missingTags}. Нужны оба поля.`;
    }
    res.status(400).json({ error: `Не удалось найти вопросы в TXT. ${hint}`, stats });
    return;
  }

  const { createdQuestions, skippedDuplicates } = await saveParsedQuestions(testId, questions, {
    perQuestionTags: true,
    asDraft: true
  });

  res.json({
    message: buildUploadResultMessage(
      createdQuestions.length,
      skippedDuplicates,
      `Подготовлено вопросов (связанных: ${stats.linked || 0}, одиночных: ${stats.singles || 0})`
    ),
    linkedCount: stats.linked || 0,
    singlesCount: stats.singles || 0,
    questions: createdQuestions,
    skippedDuplicates,
    skippedCount: skippedDuplicates.length
  });
}

router.post('/upload-pdf', adminAuth, upload.single('pdf'), async (req, res) => {
  try {
    await handleTxtUpload(req, res, { requireExplanation: false, parseTags: false });
  } catch (error) {
    console.error('Ошибка загрузки TXT:', error);
    res.status(500).json({ error: error.message || 'Ошибка обработки TXT файла' });
  }
});

router.post('/upload-txt-explained', adminAuth, upload.single('pdf'), async (req, res) => {
  try {
    await handleTxtUpload(req, res, {
      requireExplanation: true,
      requireTags: true,
      requireUsmle: true,
      parseTags: true
    });
  } catch (error) {
    console.error('Ошибка загрузки TXT с объяснениями:', error);
    res.status(500).json({ error: error.message || 'Ошибка обработки TXT файла' });
  }
});

/** Обычные вопросы: TXT с объяснениями, без тегов */
router.post('/upload-txt-explanations', adminAuth, upload.single('pdf'), async (req, res) => {
  try {
    await handleTxtUpload(req, res, {
      requireExplanation: true,
      requireTags: false,
      requireUsmle: false,
      parseTags: false
    });
  } catch (error) {
    console.error('Ошибка загрузки TXT с объяснениями (обычные):', error);
    res.status(500).json({ error: error.message || 'Ошибка обработки TXT файла' });
  }
});

router.post('/upload-txt-flashcards', adminAuth, upload.single('pdf'), async (req, res) => {
  try {
    await handleFlashcardsTxtUpload(req, res);
  } catch (error) {
    console.error('Ошибка загрузки TXT flashcards:', error);
    res.status(500).json({ error: error.message || 'Ошибка обработки TXT flashcards' });
  }
});

router.post('/upload-txt-linked', adminAuth, upload.single('pdf'), async (req, res) => {
  try {
    await handleLinkedTxtUpload(req, res);
  } catch (error) {
    console.error('Ошибка загрузки связанных USMLE вопросов:', error);
    res.status(500).json({ error: error.message || 'Ошибка обработки TXT файла' });
  }
});

router.post('/upload-txt-mixed', adminAuth, upload.single('pdf'), async (req, res) => {
  try {
    await handleMixedTxtUpload(req, res);
  } catch (error) {
    console.error('Ошибка смешанной загрузки USMLE вопросов:', error);
    res.status(500).json({ error: error.message || 'Ошибка обработки TXT файла' });
  }
});

/**
 * Self-Assessment / NBME: TXT в конкретный блок (1–4).
 * В блок можно загрузить сколько угодно вопросов; на попытке студенту выдаётся
 * случайные 40 (SA) или 50 (NBME).
 * Body: testId, blockIndex, replace=1|0
 */
async function handleSaBlockTxtUpload(req, res) {
  if (!req.file) {
    res.status(400).json({ error: 'TXT файл не загружен' });
    return;
  }

  const testId = parseInt(req.body.testId, 10);
  const blockIndex = parseInt(req.body.blockIndex, 10);
  const replace = req.body.replace === true || req.body.replace === 'true' || req.body.replace === '1';

  if (!Number.isFinite(testId) || testId <= 0) {
    res.status(400).json({ error: 'ID теста обязателен' });
    return;
  }
  if (!Number.isFinite(blockIndex) || blockIndex < 1 || blockIndex > SA_BLOCK_COUNT) {
    res.status(400).json({ error: `blockIndex должен быть от 1 до ${SA_BLOCK_COUNT}` });
    return;
  }

  const test = await Test.findByPk(testId);
  if (!test) {
    res.status(404).json({ error: 'Тест не найден' });
    return;
  }
  if (test.programType !== 'usmle' || !isBlockExamTest(test)) {
    res.status(400).json({ error: 'Загрузка по блокам доступна только для Self-Assessment / NBME тестов USMLE' });
    return;
  }

  const perAttempt = getQuestionsPerBlock(test);
  const { syncTestHasExplanations } = require('../utils/syncTestExplanations');
  await syncTestHasExplanations(test.id, true);

  const text = normalizeTxt(req.file.buffer.toString('utf8'));
  if (!text || text.trim().length === 0) {
    res.status(400).json({ error: 'TXT файл пуст' });
    return;
  }

  // Self-Assessment: только Q / ответы / объяснение — Subject/System не обязательны
  const parsed = parseMixedUsmleQuestionsFromText(text, {
    requireTags: false,
    parseTags: false
  });
  if (!parsed.length) {
    res.status(400).json({
      error: 'Не удалось найти вопросы в TXT. Нужны ID, Q, A1–A30, Correct, E (для связанных — GroupID).'
    });
    return;
  }

  // Замена старых вопросов блока — только при «Готово», не при загрузке черновика
  const replacePending = Boolean(replace);

  const { createdQuestions, skippedDuplicates } = await saveParsedQuestions(testId, parsed, {
    perQuestionTags: false,
    saBlockIndex: blockIndex,
    asDraft: true
  });

  const poolCount = await countQuestionsInSaBlock(Question, testId, blockIndex, perAttempt);

  res.json({
    message: buildUploadResultMessage(
      createdQuestions.length,
      skippedDuplicates,
      `Block #${blockIndex}: подготовлено вопросов (черновик)`
    ),
    blockIndex,
    poolCount,
    questionsPerAttempt: perAttempt,
    questionsPerBlock: perAttempt,
    timerMinutes: SA_TIMER_MINUTES,
    replacePending,
    questions: createdQuestions,
    skippedDuplicates,
    skippedCount: skippedDuplicates.length
  });
}

router.post('/upload-txt-sa-block', adminAuth, upload.single('pdf'), async (req, res) => {
  try {
    await handleSaBlockTxtUpload(req, res);
  } catch (error) {
    console.error('Ошибка загрузки SA блока:', error);
    res.status(500).json({ error: error.message || 'Ошибка обработки TXT файла' });
  }
});

async function destroyDraftQuestionsByIds(ids) {
  if (!ids.length) return 0;
  const { Favorite } = require('../models');
  const { deleteQuestionImageFile } = require('../utils/questionImages');
  const rows = await Question.findAll({
    where: { id: { [Op.in]: ids }, isDraft: true },
    include: [{ model: Answer, as: 'Answers' }]
  });
  for (const q of rows) {
    if (q.imageUrl) deleteQuestionImageFile(q.imageUrl);
    if (q.explanationImageUrl) deleteQuestionImageFile(q.explanationImageUrl);
    for (const a of q.Answers || []) {
      if (a.imageUrl) deleteQuestionImageFile(a.imageUrl);
    }
  }
  const draftIds = rows.map((q) => q.id);
  if (!draftIds.length) return 0;
  await Favorite.destroy({ where: { questionId: { [Op.in]: draftIds } } }).catch(() => {});
  await Answer.destroy({ where: { questionId: { [Op.in]: draftIds } } });
  await QuestionTagMap.destroy({ where: { questionId: { [Op.in]: draftIds } } });
  await Question.destroy({ where: { id: { [Op.in]: draftIds }, isDraft: true } });
  return draftIds.length;
}

/** Опубликовать черновики после кнопки «Готово» */
router.post('/upload-finalize', adminAuth, async (req, res) => {
  try {
    const questionIds = Array.isArray(req.body?.questionIds)
      ? [...new Set(req.body.questionIds.map((id) => parseInt(id, 10)).filter((n) => Number.isFinite(n) && n > 0))]
      : [];
    if (!questionIds.length) {
      return res.status(400).json({ error: 'Нет вопросов для публикации' });
    }

    const drafts = await Question.findAll({
      where: { id: { [Op.in]: questionIds }, isDraft: true },
      attributes: ['id', 'testId', 'saBlockIndex']
    });
    if (!drafts.length) {
      return res.json({ message: 'Нечего публиковать', published: 0 });
    }

    const replacePending = req.body?.replacePending === true || req.body?.replacePending === 'true' || req.body?.replacePending === '1';
    const blockIndex = parseInt(req.body?.blockIndex, 10);
    const testId = parseInt(req.body?.testId, 10) || drafts[0].testId;

    if (replacePending && Number.isFinite(testId) && Number.isFinite(blockIndex) && blockIndex >= 1 && blockIndex <= 4) {
      const draftIdSet = new Set(drafts.map((d) => d.id));
      const test = await Test.findByPk(testId);
      const perAttempt = getQuestionsPerBlock(test);
      const existing = await loadSaBlockQuestionRows(Question, testId, blockIndex, ['id', 'saBlockIndex', 'isDraft'], perAttempt);
      const toRemove = existing
        .filter((q) => !draftIdSet.has(q.id) && !q.isDraft)
        .map((q) => q.id);
      if (toRemove.length) {
        const { Favorite } = require('../models');
        await Favorite.destroy({ where: { questionId: { [Op.in]: toRemove } } }).catch(() => {});
        await Answer.destroy({ where: { questionId: { [Op.in]: toRemove } } });
        await QuestionTagMap.destroy({ where: { questionId: { [Op.in]: toRemove } } });
        await Question.destroy({ where: { id: { [Op.in]: toRemove } } });
      }
    }

    const [published] = await Question.update(
      { isDraft: false },
      { where: { id: { [Op.in]: drafts.map((d) => d.id) }, isDraft: true } }
    );

    res.json({
      message: `Опубликовано вопросов: ${published}`,
      published
    });
  } catch (error) {
    console.error('Ошибка публикации загрузки:', error);
    res.status(500).json({ error: error.message || 'Ошибка публикации' });
  }
});

/** Отмена предпросмотра — удалить черновики */
router.post('/upload-discard', adminAuth, async (req, res) => {
  try {
    const questionIds = Array.isArray(req.body?.questionIds)
      ? [...new Set(req.body.questionIds.map((id) => parseInt(id, 10)).filter((n) => Number.isFinite(n) && n > 0))]
      : [];
    const discarded = await destroyDraftQuestionsByIds(questionIds);
    res.json({
      message: discarded ? `Черновик отменён (${discarded})` : 'Нечего отменять',
      discarded
    });
  } catch (error) {
    console.error('Ошибка отмены загрузки:', error);
    res.status(500).json({ error: error.message || 'Ошибка отмены' });
  }
});

/**
 * Формат без объяснения: ID, Q, A1–A30, Correct
 * Формат USMLE с объяснением и тегами: + E и Tags/Subject/System
 */
function parseQuestionsFromText(text, options = {}) {
  const {
    requireExplanation = false,
    requireTags = false,
    parseTags = false
  } = options;
  const questions = [];
  const stats = {
    idBlocks: 0,
    missingQ: 0,
    missingAnswers: 0,
    missingCorrect: 0,
    missingExplanation: 0,
    missingTags: 0,
    accepted: 0
  };

  const prepared = normalizeTxt(text);
  const blocks = prepared.split(/"ID"\s*:\s*"/i);

  for (let i = 1; i < blocks.length; i++) {
    const block = blocks[i];
    stats.idBlocks++;

    try {
      const idMatch = block.match(/^([^"]+)"/);
      if (!idMatch) continue;
      const externalId = String(idMatch[1] || '').trim();

      const questionText = extractQuotedField(block, 'Q');
      if (!questionText) {
        stats.missingQ++;
        continue;
      }

      const answers = extractTxtAnswers(block);
      if (answers.length < 2) {
        stats.missingAnswers++;
        console.warn(`Вопрос ID ${externalId}: недостаточно ответов (минимум 2)`);
        continue;
      }

      const correctRaw = extractQuotedField(block, 'Correct');
      if (!correctRaw || !isValidCorrectIndex(answers, correctRaw)) {
        stats.missingCorrect++;
        console.warn(`Вопрос ID ${externalId}: нет/неверный Correct`);
        continue;
      }

      const explanation = extractQuotedField(block, 'E');
      if (requireExplanation && !explanation) {
        stats.missingExplanation++;
        console.warn(`Вопрос ID ${externalId}: нет поля E (объяснение)`);
        continue;
      }

      const rawTagStr = [
        extractQuotedField(block, 'Tags') || '',
        extractQuotedField(block, 'T') || '',
        extractQuotedField(block, 'Tag') || '',
        extractQuotedField(block, 'Subject') || '',
        extractQuotedField(block, 'System') || ''
      ].filter(Boolean).join(',');

      const tagNames = parseTagNames(rawTagStr);
      if (requireTags && !hasRequiredSubjectAndSystem(tagNames)) {
        stats.missingTags++;
        console.warn(`Вопрос ID ${externalId}: нужны и Subject, и System`);
        continue;
      }

      questions.push({
        text: questionText,
        explanation: explanation || null,
        tagNames: parseTags || requireTags ? tagNames : [],
        answers: mapAnswersWithCorrect(answers, correctRaw)
      });
      stats.accepted++;
    } catch (error) {
      console.error(`Ошибка парсинга блока ${i}:`, error);
    }
  }

  console.log(
    `Распарсено вопросов: ${questions.length}` +
    ` (блоков ID: ${stats.idBlocks}, без Q: ${stats.missingQ}, без ответов: ${stats.missingAnswers}` +
    `, без Correct: ${stats.missingCorrect}, без E: ${stats.missingExplanation}, без тегов: ${stats.missingTags})`
  );
  questions._parseStats = stats;
  return questions;
}

module.exports = router;
