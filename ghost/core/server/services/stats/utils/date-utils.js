const { addDays, getUnixTime, resolveTimeZone, startOfLocalDay } = require('#support/time');

/**
 * Today's UTC calendar date
 * @returns {string} Date in YYYY-MM-DD format
 */
function utcToday() {
  return new Date(getUnixTime() * 1000).toISOString().slice(0, 10);
}

/**
 * The start of the UTC day a number of days before today
 * @param {number} days - Whole days to go back
 * @returns {string} Datetime in YYYY-MM-DD HH:mm:ss format, as stored in the database
 */
function startOfUtcDayAgo(days) {
  const date = new Date(getUnixTime() * 1000);
  date.setUTCDate(date.getUTCDate() - days);
  return `${date.toISOString().slice(0, 10)} 00:00:00`;
}

/**
 * Runs an instant calculation and returns it as an ISO string. Returns null when
 * the input is not a valid calendar date, so that bound is left open.
 * @param {() => number} instant - Returns epoch milliseconds
 * @returns {string|null}
 */
function isoInstantOrNull(instant) {
  try {
    return new Date(instant()).toISOString();
  } catch {
    return null;
  }
}

/**
 * Get processed date boundaries with timezone support. An unknown timezone falls
 * back to UTC, and a date that is not a valid calendar date leaves its bound open (null).
 * @param {Object} options - Options containing date and timezone info
 * @param {string} [options.date_from] - Start date in YYYY-MM-DD format
 * @param {string} [options.date_to] - End date in YYYY-MM-DD format
 * @param {string} [options.timezone='UTC'] - Timezone for date interpretation
 * @returns {{dateFrom: string|null, dateTo: string|null}} Processed dates in ISO format
 */
function getDateBoundaries(options) {
  const timezone = resolveTimeZone(options.timezone || 'UTC') ?? 'UTC';
  const dateFrom = options.date_from
    ? isoInstantOrNull(() => startOfLocalDay(options.date_from, timezone))
    : null;
  // The last millisecond of the day is one millisecond before the next day starts
  const dateTo = options.date_to
    ? isoInstantOrNull(() => startOfLocalDay(addDays(options.date_to, 1), timezone) - 1)
    : null;
  return { dateFrom, dateTo };
}

/**
 * Apply date filters to a query builder instance
 * @param {import('knex').Knex.QueryBuilder} query - The query builder to apply filters to
 * @param {string|null} dateFrom - Start date in ISO format
 * @param {string|null} dateTo - End date in ISO format
 * @param {string} dateColumn - The date column to filter on
 */
function applyDateFilter(query, dateFrom, dateTo, dateColumn) {
  if (dateFrom) {
    query.where(dateColumn, '>=', dateFrom);
  }
  if (dateTo) {
    query.where(dateColumn, '<=', dateTo);
  }
}

module.exports = {
  getDateBoundaries,
  applyDateFilter,
  utcToday,
  startOfUtcDayAgo,
};
