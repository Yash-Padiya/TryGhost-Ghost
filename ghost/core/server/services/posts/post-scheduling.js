const pick = require('lodash/pick');
const errors = require('@tryghost/errors');
const config = require('../../../shared/config');
const urlUtils = require('../../../shared/url-utils').default;
const api = require('../../api').endpoints;

const messages = {
  jobPublishInThePast: 'Use the force flag to publish a post in the past.',
};

// Returned when there is nothing to publish — the job fired ahead of its
// scheduled time (e.g. the post was rescheduled later but the scheduler still
// holds the original, earlier job), or the resource was deleted. Lets the
// caller respond 2xx so the scheduler treats the job as done rather than
// retrying a publish that will never happen.
const NO_OP = { scheduledResource: null, preScheduledResource: null };

// Instants are epoch milliseconds. Ghost's default time zone is UTC
// (ghost/core/server/overrides.js), so a date-time string without an offset is
// read as UTC, never as the system's local time.
const DATE_TIME_WITHOUT_OFFSET = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/;

/**
 * @param {Date|string|number|null|undefined} value
 * @returns {number} epoch milliseconds; NaN when the value is null or unparseable,
 *   and the current time when the value is undefined
 */
const toEpochMilliseconds = (value) => {
  if (value === undefined) {
    return Date.now();
  }
  if (value === null) {
    return NaN;
  }
  if (typeof value === 'string' && DATE_TIME_WITHOUT_OFFSET.test(value)) {
    return new Date(value.replace(' ', 'T') + 'Z').getTime();
  }
  return new Date(value).getTime();
};

/**
 * Whole minutes from now until the instant, truncated toward zero; negative when
 * the instant is in the past.
 */
const minutesFromNow = (epochMilliseconds) => Math.trunc((epochMilliseconds - Date.now()) / 60000);

/**
 * ISO 8601 string with milliseconds and a +00:00 offset, or null when invalid.
 */
const toOffsetIsoString = (epochMilliseconds) => {
  if (Number.isNaN(epochMilliseconds)) {
    return null;
  }
  return new Date(epochMilliseconds).toISOString().replace('Z', '+00:00');
};

// Ignore overlapping deliveries for the same resource. The scheduler owns
// retries if the active publish fails; always release the guard when it settles.
const inFlight = new Set();

/**
 * Publishes scheduled resource (a post or a page at the moment of writing)
 *
 * @param {string} resourceType one of 'post' or 'page' resources
 * @param {string} id resource id
 * @param {boolean} force force publish flag
 * @param {Object} options api query options
 * @returns {Promise<Object, Object>} the published resource, or a no-op with
 *   `scheduledResource: null` when there was nothing to publish yet
 */
exports.publish = async (resourceType, id, force, options) => {
  const key = `${resourceType}:${id}`;

  if (inFlight.has(key)) {
    return NO_OP;
  }

  inFlight.add(key);

  try {
    return await publishNow(resourceType, id, force, options);
  } finally {
    inFlight.delete(key);
  }
};

const publishNow = async (resourceType, id, force, options) => {
  const publishAPostBySchedulerToleranceInMinutes =
    config.get('times').publishAPostBySchedulerToleranceInMinutes;

  let preScheduledResource;
  try {
    const result = await api[resourceType].read({ id }, options);
    preScheduledResource = result[resourceType][0];
  } catch (err) {
    // Resource was deleted between scheduling and firing — nothing to
    // publish. (The permissions stage tolerates the same NotFound so the
    // request reaches here.)
    if (errors.utils.isGhostError(err) && err.errorType === 'NotFoundError') {
      return NO_OP;
    }

    throw err;
  }

  // The read above is filtered to scheduled resources, so a resource that an
  // earlier delivery has already published normally surfaces as NotFound.
  // Keep an explicit check so the outcome doesn't depend on that filter.
  if (preScheduledResource.status !== 'scheduled') {
    return NO_OP;
  }

  const publishedAt = toEpochMilliseconds(preScheduledResource.published_at);

  if (minutesFromNow(publishedAt) > publishAPostBySchedulerToleranceInMinutes) {
    return NO_OP;
  }

  // Past the tolerance without a force flag is a genuinely dropped publish, so
  // keep it an error rather than silently skipping it.
  if (
    minutesFromNow(publishedAt) < publishAPostBySchedulerToleranceInMinutes * -1 &&
    force !== true
  ) {
    return Promise.reject(new errors.NotFoundError({ message: messages.jobPublishInThePast }));
  }

  const editedResource = {};
  editedResource[resourceType] = [
    {
      status: 'published',
      updated_at: toOffsetIsoString(toEpochMilliseconds(preScheduledResource.updated_at)),
    },
  ];

  const editResult = await api[resourceType].edit(
    editedResource,
    pick(options, ['context', 'id', 'transacting', 'forUpdate']),
  );
  const scheduledResource = editResult[resourceType][0];

  return { scheduledResource, preScheduledResource };
};

/**
 * @param {Object} scheduledResource post or page resource object
 * @param {Object} preScheduledResource post or page resource object in state before publishing
 * @returns {boolean|{value: string}}
 */
exports.handleCacheInvalidation = (scheduledResource, preScheduledResource) => {
  if (
    (scheduledResource.status === 'published' && preScheduledResource.status !== 'published') ||
    (scheduledResource.status === 'draft' && preScheduledResource.status === 'published')
  ) {
    return true;
  } else if (
    (scheduledResource.status === 'draft' && preScheduledResource.status !== 'published') ||
    (scheduledResource.status === 'scheduled' && preScheduledResource.status !== 'scheduled')
  ) {
    return {
      value: urlUtils.urlFor({
        relativeUrl: urlUtils.urlJoin('/p', scheduledResource.uuid, '/'),
      }),
    };
  } else {
    return false;
  }
};
