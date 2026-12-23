// # Base Model
// This is the model from which all other Ghost models extend. The model is based on Bookshelf.Model, and provides
// several basic behaviors such as UUIDs, as well as a set of Data methods for accessing information from the database.
//
// The models are internal to Ghost, only the API and some internal functions such as migration and import/export
// accesses the models directly.

// All other parts of Ghost, including the frontend & admin UI are only allowed to access data via the API.
const { DateTime } = require('luxon');
const schema = require('../../data/schema');

const ghostBookshelf = require('./bookshelf');

/**
 * Converts a model date value to a UTC Luxon DateTime, mirroring the inputs the previous moment-based code accepted:
 * undefined is now, null and unparseable values are invalid (so comparisons against them report a change).
 *
 * @param {Date|string|number|null|undefined} value
 * @returns {DateTime}
 */
function toDateTime(value) {
  if (value === undefined) {
    return DateTime.now();
  }

  if (value === null) {
    return DateTime.invalid('null date value');
  }

  if (value instanceof Date) {
    return DateTime.fromJSDate(value, { zone: 'UTC' });
  }

  if (typeof value === 'number') {
    return Number.isFinite(value)
      ? DateTime.fromMillis(value, { zone: 'UTC' })
      : DateTime.invalid('non-finite date value');
  }

  if (typeof value === 'string') {
    const fromIso = DateTime.fromISO(value, { zone: 'UTC' });
    if (fromIso.isValid) {
      return fromIso;
    }

    const fromSql = DateTime.fromSQL(value, { zone: 'UTC' });
    if (fromSql.isValid) {
      return fromSql;
    }
  }

  return DateTime.fromJSDate(new Date(value), { zone: 'UTC' });
}

// Cache an instance of the base model prototype
const proto = ghostBookshelf.Model.prototype;

// ## ghostBookshelf.Model
// The Base Model which other Ghost objects will inherit from,
// including some convenience functions as static properties on the model.
ghostBookshelf.Model = ghostBookshelf.Model.extend(
  {
    // Bookshelf `hasTimestamps` - handles created_at and updated_at properties
    hasTimestamps: true,

    requireFetch: false,

    // https://github.com/bookshelf/bookshelf/commit/a55db61feb8ad5911adb4f8c3b3d2a97a45bd6db
    parsedIdAttribute: function () {
      return false;
    },

    // Ghost ordering handling, allows to order by permitted attributes by default and can be overriden on specific model level
    orderAttributes: function orderAttributes() {
      return Object.keys(schema.tables[this.tableName])
        .map((key) => `${this.tableName}.${key}`)
        .filter((key) => key.indexOf('@@') === -1);
    },

    // Bookshelf `initialize` - declare a constructor-like method for model creation
    initialize: function initialize() {
      this.initializeEvents();

      // @NOTE: Please keep here. If we don't initialize the parent, bookshelf-relations won't work.
      proto.initialize.call(this);
    },

    hasDateChanged: function (attr) {
      return (
        toDateTime(this.get(attr))
          .diff(toDateTime(this.previous(attr)))
          .toMillis() !== 0
      );
    },

    wasChanged() {
      /**
       * @NOTE:
       * Not every model & interaction is currently set up to handle "._changed".
       * e.g. we trigger a manual event for "tag.attached", where as "._changed" is undefined.
       *
       * Keep "true" till we are sure that "._changed" is always a thing.
       */
      if (!this._changed) {
        return true;
      }

      if (!Object.keys(this._changed).length) {
        return false;
      }

      return true;
    },
  },
  {
    /**
     * @template T
     * @param {(transaction: import('knex').Transaction) => Promise<T>} fn
     *
     * @returns {Promise<T>}
     */
    transaction(fn) {
      return ghostBookshelf.transaction(fn);
    },
  },
);

// Export ghostBookshelf for use elsewhere
module.exports = ghostBookshelf;
