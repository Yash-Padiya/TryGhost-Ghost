const { DateTime } = require('luxon');
const _ = require('lodash');
const models = require('../../models');
const logging = require('@tryghost/logging');
const errors = require('@tryghost/errors');
const { builder: f } = require('../../lib/filters');

// Listen to settings.timezone.edited and settings.notifications.edited to bind extra logic to settings, similar to the bridge and member service
const events = require('../../lib/common/events');

/**
 * Parses a stored date: a Date, a number or a date string.
 * `null` yields an invalid DateTime.
 *
 * @param {Date|number|string|null|undefined} value
 * @returns {DateTime}
 */
const toDateTime = function (value) {
  if (value === null) {
    return DateTime.invalid('null date');
  }
  return DateTime.fromJSDate(new Date(value));
};

/**
 * Resolves a wall-clock time in `zone` to an instant. Luxon's `fromObject` seeds
 * the offset from the current time, so an ambiguous time (a fall-back overlap)
 * would depend on today's date. Seeding with `hintOffset`, the offset the wall
 * clock had in the previous zone, keeps the result stable. A time inside a
 * spring-forward gap moves forward by the gap.
 *
 * @param {number} localMillis wall-clock time expressed as if it were UTC
 * @param {number} hintOffset UTC offset in minutes of the previous zone
 * @param {string} zone IANA time zone name
 * @returns {DateTime}
 */
const fromWallClock = function (localMillis, hintOffset, zone) {
  const offsetAt = (millis) => DateTime.fromMillis(millis, { zone }).offset;

  let utcGuess = localMillis - hintOffset * 60000;
  let millis = utcGuess;
  const firstOffset = offsetAt(utcGuess);
  if (firstOffset !== hintOffset) {
    utcGuess -= (firstOffset - hintOffset) * 60000;
    const secondOffset = offsetAt(utcGuess);
    millis =
      secondOffset === firstOffset
        ? utcGuess
        : localMillis - Math.min(firstOffset, secondOffset) * 60000;
  }

  return DateTime.fromMillis(millis, { zone });
};

const onTimezoneEdited = function (settingModel, options) {
  options = options || {};
  options = _.merge({}, options, { context: { internal: true } });

  const newTimezone = settingModel.attributes.value;
  const previousTimezone = settingModel._previousAttributes.value;

  // CASE: TZ was updated, but did not change
  if (previousTimezone === newTimezone) {
    return;
  }

  if (options.importing) {
    return;
  }

  /**
   * CASE:
   * `Post.findAll` and the Post.edit` must run in one single transaction.
   * We lock the target row on fetch by using the `forUpdate` option.
   * Read more in models/post.js - `onFetching`
   */
  return models.Base.transaction(async function (transacting) {
    options.transacting = transacting;
    options.forUpdate = true;

    try {
      const results = await models.Post.findAll(
        _.merge({ filter: f.eq('status', 'scheduled') }, options),
      );
      if (!results.length) {
        return;
      }

      for (const post of results) {
        // Keep the wall-clock time from the previous zone and reinterpret it in the new zone
        const publishedAt = toDateTime(post.get('published_at'));
        const wallClockInPreviousZone = publishedAt.setZone(previousTimezone);
        const newPublishedAt = wallClockInPreviousZone.isValid
          ? fromWallClock(
              wallClockInPreviousZone.toMillis() + wallClockInPreviousZone.offset * 60000,
              wallClockInPreviousZone.offset,
              newTimezone,
            )
          : wallClockInPreviousZone;

        /**
         * CASE:
         *   - your configured TZ is GMT+01:00
         *   - now is 10AM +01:00 (9AM UTC)
         *   - your post should be published 8PM +01:00 (7PM UTC)
         *   - you reconfigure your blog TZ to GMT+08:00
         *   - now is 5PM +08:00 (9AM UTC)
         *   - if we don't change the published_at, 7PM + 8 hours === next day 5AM
         *   - so we update published_at to 7PM - 480minutes === 11AM UTC
         *   - 11AM UTC === 7PM +08:00
         */
        if (newPublishedAt.toMillis() < DateTime.now().plus({ minutes: 5 }).toMillis()) {
          post.set('status', 'draft');
        } else {
          post.set('published_at', newPublishedAt.toJSDate());
        }

        try {
          await models.Post.edit(post.toJSON(), _.merge({ id: post.id }, options));
        } catch (err) {
          logging.error(
            new errors.InternalServerError({
              err,
            }),
          );
        }
      }
    } catch (err) {
      logging.error(
        new errors.InternalServerError({
          err,
          level: 'critical',
        }),
      );
    }
  });
};

const onNotificationsEdited = function (settingModel) {
  let allNotifications = JSON.parse(settingModel.attributes.value || []);
  const options = { context: { internal: true } };
  let skip = true;

  allNotifications = allNotifications.filter(function (notification) {
    // Do not delete the release notification
    if (Object.hasOwn(notification, 'custom') && !notification.custom) {
      return true;
    }

    // Whole months elapsed; an invalid date gives NaN, so the notification is kept
    const monthsOld = Math.trunc(
      DateTime.now().diff(toDateTime(notification.addedAt), 'months').months,
    );
    if (notification.seen && monthsOld > 2) {
      skip = false;
      return false;
    }

    return true;
  });

  if (skip) {
    return;
  }

  return models.Settings.edit(
    {
      key: 'notifications',
      value: JSON.stringify(allNotifications),
    },
    options,
  ).catch(function (err) {
    errors.logError(err);
  });
};

const registerListeners = function (eventEmitter = events) {
  /**
   * WHEN timezone changes, we will:
   * - reschedule all scheduled posts
   * - draft scheduled posts, when the published_at would be in the past
   */
  eventEmitter.on('settings.timezone.edited', onTimezoneEdited);

  /**
   * Remove all notifications, which are seen, older than 3 months.
   * No transaction, because notifications are not sensitive and we would have to add `forUpdate`
   * to the settings model to create real lock.
   */
  eventEmitter.on('settings.notifications.edited', onNotificationsEdited);
};

registerListeners();

module.exports = {
  registerListeners,
};
