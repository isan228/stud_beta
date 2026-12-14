/**
 * Вопросы после TXT-загрузки сначала isDraft=true и не видны студентам,
 * пока админ не нажмёт «Готово».
 */

function publishedWhere(extra = {}) {
  return { isDraft: false, ...extra };
}

/** SQL fragment, e.g. publishedSql('q') → COALESCE(q."isDraft", false) = false */
function publishedSql(alias = null) {
  const col = alias ? `${alias}."isDraft"` : `"isDraft"`;
  return `COALESCE(${col}, false) = false`;
}

module.exports = {
  publishedWhere,
  publishedSql
};
