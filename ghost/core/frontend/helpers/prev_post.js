// ### prevNext helper exposes methods for prev_post and next_post - separately defined in helpers index.
//  Example usages
// `{{#prev_post}}<a href ="{{url}}>previous post</a>{{/prev_post}}'
// `{{#next_post}}<a href ="{{url absolute="true">next post</a>{{/next_post}}'
const { api } = require('../services/proxy');
const { hbs } = require('../services/handlebars');
const { checks } = require('../services/data');

const logging = require('@tryghost/logging');
const tpl = require('@tryghost/tpl');
const { DateTime } = require('luxon');

const messages = {
  mustBeCalledAsBlock:
    'The {\\{{helperName}}} helper must be called as a block. E.g. {{#{helperName}}}...{{/{helperName}}}',
};

const createFrame = hbs.handlebars.createFrame;

/**
 * Parses published_at into a Luxon DateTime in the default zone (UTC, set by
 * luxon.Settings.defaultZone in server/overrides.js). Mirrors moment(value).
 * @param {Date|number|string|null|undefined} value
 * @returns {DateTime}
 */
const toDateTime = function toDateTime(value) {
  const input = value === undefined ? Date.now() : value;
  const invalid = DateTime.invalid('unsupported value');
  // Same fallback order as moment: ISO, then SQL, then native Date parsing. Other types are invalid.
  const candidates =
    typeof input === 'string'
      ? [DateTime.fromISO(input), DateTime.fromSQL(input), DateTime.fromJSDate(new Date(input))]
      : [
          input instanceof Date || typeof input === 'number'
            ? DateTime.fromJSDate(new Date(input))
            : invalid,
        ];
  return candidates.find((candidate) => candidate.isValid) ?? invalid;
};

/**
 * Formats published_at as 'YYYY-MM-DD HH:mm:ss' (the previous moment(value).format output),
 * including 'Invalid date' for unparseable values.
 * @param {Date|number|string|null|undefined} value
 * @returns {string}
 */
const formatPublishedAt = function formatPublishedAt(value) {
  const dateTime = toDateTime(value);
  return dateTime.isValid ? dateTime.toFormat('yyyy-MM-dd HH:mm:ss') : 'Invalid date';
};

const buildApiOptions = function buildApiOptions(options, post) {
  const publishedAt = formatPublishedAt(post.published_at);
  const slug = post.slug;
  const op = options.name === 'prev_post' ? '<=' : '>';
  const order = options.name === 'prev_post' ? 'desc' : 'asc';

  const apiOptions = {
    /**
     * @deprecated: single authors was superceded by multiple authors in Ghost 1.22.0
     */
    include: 'author,authors,tags,tiers',
    order: 'published_at ' + order,
    limit: 1,
    skipPagination: true,
    // This line deliberately uses double quotes because GQL cannot handle either double quotes
    // or escaped singles, see TryGhost/GQL#34
    filter: 'slug:-' + slug + '+published_at:' + op + "'" + publishedAt + "'",
    context: { member: options.data.member },
  };

  if (options.hash?.in) {
    if (options.hash.in === 'primary_tag' && post.primary_tag?.slug) {
      apiOptions.filter += '+primary_tag:' + post.primary_tag.slug;
    } else if (options.hash.in === 'primary_author' && post.primary_author?.slug) {
      apiOptions.filter += '+primary_author:' + post.primary_author.slug;
    } else if (options.hash.in === 'author' && post.author?.slug) {
      apiOptions.filter += '+author:' + post.author.slug;
    }
  }

  return apiOptions;
};

/**
 * @param {*} options
 * @param {*} data
 * @returns {Promise<any>}
 */
const fetch = async function fetch(options, data) {
  const self = this;
  const apiOptions = buildApiOptions(options, this);

  try {
    const response = await api.postsPublic.browse(apiOptions);

    const related = response.posts[0];

    if (related) {
      return options.fn(related, { data });
    } else {
      return options.inverse(self, { data });
    }
  } catch (error) {
    logging.error(error);
    data.error = error.message;
    return options.inverse(self, { data });
  }
};

// If prevNext method is called without valid post data then we must return a promise, if there is valid post data
// then the promise is handled in the api call.

/**
 * @param {*} options
 * @returns {Promise<any>}
 */
module.exports = async function prevNext(options) {
  options = options || {};

  const data = createFrame(options.data);
  const context = options.data.root.context;

  // Guard against incorrect usage of the helpers
  if (!options.fn || !options.inverse) {
    data.error = tpl(messages.mustBeCalledAsBlock, { helperName: options.name });
    logging.warn(data.error);
    return;
  }

  if (context.includes('preview')) {
    return options.inverse(this, { data });
  }

  // Guard against trying to execute prev/next on pages, or other resources
  if (!checks.isPost(this) || this.page) {
    return options.inverse(this, { data });
  }

  // With the guards out of the way, attempt to build the apiOptions, and then fetch the data
  return fetch.call(this, options, data);
};

module.exports.async = true;
module.exports.alias = 'next_post';
