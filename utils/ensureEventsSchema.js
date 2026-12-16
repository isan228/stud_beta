async function ensureEventsSchema() {
  const sequelize = require('../config/database');
  const statements = [
    `CREATE TABLE IF NOT EXISTS "Events" (
      id SERIAL PRIMARY KEY,
      title VARCHAR(300) NOT NULL,
      rules TEXT NOT NULL DEFAULT '',
      prizes TEXT NOT NULL DEFAULT '',
      "startsAt" TIMESTAMP WITH TIME ZONE NOT NULL,
      "endsAt" TIMESTAMP WITH TIME ZONE NOT NULL,
      "isPublished" BOOLEAN NOT NULL DEFAULT true,
      "startNotifiedAt" TIMESTAMP WITH TIME ZONE NULL,
      "endNotifiedAt" TIMESTAMP WITH TIME ZONE NULL,
      "createdByAdminId" INTEGER NULL,
      "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
      "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
    )`,
    `CREATE INDEX IF NOT EXISTS events_starts_ends_idx ON "Events" ("startsAt", "endsAt")`,
    `CREATE INDEX IF NOT EXISTS events_published_idx ON "Events" ("isPublished")`,
    `CREATE TABLE IF NOT EXISTS "EventCorrectAnswers" (
      id SERIAL PRIMARY KEY,
      "eventId" INTEGER NOT NULL REFERENCES "Events"(id) ON DELETE CASCADE,
      "userId" INTEGER NOT NULL REFERENCES "Users"(id) ON DELETE CASCADE,
      "questionId" INTEGER NOT NULL,
      "testId" INTEGER NULL,
      "firstCorrectAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
      "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
    )`,
    `CREATE UNIQUE INDEX IF NOT EXISTS event_user_question_unique
      ON "EventCorrectAnswers" ("eventId", "userId", "questionId")`,
    `CREATE INDEX IF NOT EXISTS eca_event_user_idx ON "EventCorrectAnswers" ("eventId", "userId")`,
    `CREATE INDEX IF NOT EXISTS eca_event_time_idx ON "EventCorrectAnswers" ("eventId", "firstCorrectAt")`
  ];

  for (const sql of statements) {
    await sequelize.query(sql);
  }
}

module.exports = { ensureEventsSchema };
