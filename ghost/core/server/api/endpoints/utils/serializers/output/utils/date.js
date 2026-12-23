const { DateTime } = require('luxon');
const settingsCache = require('../../../../../../../shared/settings-cache');

// Mirrors moment(date) for the inputs callers pass: ISO and SQL strings are
// read in the default zone (UTC, see overrides.js), other strings and Dates
// fall back to the native Date parser, as moment does.
const toDateTime = (date) => {
  if (typeof date === 'string') {
    const parsed = DateTime.fromISO(date);
    if (parsed.isValid) {
      return parsed;
    }

    const parsedSql = DateTime.fromSQL(date);
    if (parsedSql.isValid) {
      return parsedSql;
    }
  }

  return DateTime.fromJSDate(new Date(date));
};

const format = (date) => {
  const iso = toDateTime(date)
    .setZone(settingsCache.get('timezone'))
    .toISO({ includeOffset: true });

  // Luxon writes UTC as 'Z'; moment's toISOString(true) always writes an offset.
  return iso === null ? null : iso.replace(/Z$/, '+00:00');
};

const forPost = (attrs) => {
  ['created_at', 'updated_at', 'published_at'].forEach((field) => {
    if (attrs[field]) {
      attrs[field] = format(attrs[field]);
    }
  });

  return attrs;
};

module.exports.format = format;
module.exports.forPost = forPost;
