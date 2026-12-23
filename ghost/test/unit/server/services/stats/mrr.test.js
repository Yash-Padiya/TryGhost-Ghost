const assert = require('node:assert/strict');
const MrrStatsService = require('../../../../../core/server/services/stats/mrr-stats-service');
const { DateTime } = require('luxon');
const sinon = require('sinon');
const knex = require('knex').default;

describe('MrrStatsService', function () {
  describe('getHistory', function () {
    /** @type {MrrStatsService} */
    let mrrStatsService;

    /** @type {import('knex').Knex} */
    let db;

    // Use a fixed "today" for consistent testing - set to a recent date in UTC
    const testToday = DateTime.utc(2024, 3, 15, 12, 0, 0);

    // Test date constants - relative to our fixed "today" using Luxon for accuracy
    const today = testToday.toFormat('yyyy-MM-dd HH:mm:ss');
    const tomorrow = testToday.plus({ days: 1 }).toFormat('yyyy-MM-dd HH:mm:ss');
    const yesterday = testToday.minus({ days: 1 }).toFormat('yyyy-MM-dd HH:mm:ss');
    const dayBeforeYesterday = testToday.minus({ days: 2 }).toFormat('yyyy-MM-dd HH:mm:ss');

    // Date-only versions for assertions (service returns YYYY-MM-DD format)
    const todayDate = testToday.toFormat('yyyy-MM-dd');
    const yesterdayDate = testToday.minus({ days: 1 }).toFormat('yyyy-MM-dd');
    const dayBeforeYesterdayDate = testToday.minus({ days: 2 }).toFormat('yyyy-MM-dd');
    const twoDaysBeforeYesterdayDate = testToday.minus({ days: 3 }).toFormat('yyyy-MM-dd');

    // Helper functions for better test readability

    /**
     * Add MRR events to the database
     * @param {Array<{date: string, delta: number, currency?: string}>} events
     */
    async function addMrrEvents(events) {
      const records = events.map((event) => ({
        created_at: event.date,
        mrr_delta: event.delta,
        currency: event.currency || 'usd',
      }));
      await db('members_paid_subscription_events').insert(records);
    }

    /**
     * Add current subscriptions to the database
     * @param {Array<{mrr: number, currency?: string}>} subscriptions
     */
    async function addCurrentSubscriptions(subscriptions) {
      const records = subscriptions.map((sub) => ({
        plan_currency: sub.currency || 'usd',
        mrr: sub.mrr,
      }));
      await db('members_stripe_customers_subscriptions').insert(records);
    }

    /**
     * Assert MRR history entry
     * @param {Object} result - The actual result
     * @param {string} date - Expected date
     * @param {number} mrr - Expected MRR value
     * @param {string} currency - Expected currency
     */
    function assertMrrEntry(result, date, mrr, currency = 'usd') {
      assert.deepEqual(result, {
        date,
        mrr,
        currency,
      });
    }

    /**
     * Assert total MRR
     * @param {Array} totals - The actual totals
     * @param {Array<{mrr: number, currency?: string}>} expected - Expected totals
     */
    function assertTotals(totals, expected) {
      const expectedTotals = expected.map((item) => ({
        mrr: item.mrr,
        currency: item.currency || 'usd',
      }));
      assert.deepEqual(totals, expectedTotals);
    }

    /**
     * Get MRR history and return structured result
     */
    async function getMrrHistory() {
      const result = await mrrStatsService.getHistory();
      return {
        data: result.data,
        totals: result.meta.totals,
        meta: result.meta,
        count: result.data.length,
      };
    }

    beforeAll(function () {
      // Set fake timers to our test "today"
      sinon.useFakeTimers(testToday.toMillis());
    });

    afterAll(function () {
      sinon.restore();
    });

    beforeEach(async function () {
      db = knex({
        client: 'better-sqlite3',
        connection: { filename: ':memory:' },
        useNullAsDefault: true,
      });
      mrrStatsService = new MrrStatsService({ knex: db });

      await db.schema.createTable('members_paid_subscription_events', function (table) {
        table.string('currency');
        table.string('mrr_delta');
        table.datetime('created_at');
      });

      await db.schema.createTable('members_stripe_customers_subscriptions', function (table) {
        table.string('plan_currency');
        table.string('mrr');
      });
    });

    afterEach(async function () {
      await db.destroy();
    });

    it('Handles no data', async function () {
      const history = await getMrrHistory();

      assert.equal(history.count, 1);
      assertMrrEntry(history.data[0], todayDate, 0, 'usd');
      assertTotals(history.totals, [{ mrr: 0 }]);
    });

    it('Always returns at least one value', async function () {
      await addCurrentSubscriptions([
        { mrr: 1, currency: 'usd' },
        { mrr: 2, currency: 'eur' },
      ]);

      const history = await getMrrHistory();

      assert.equal(history.count, 2);

      // Currencies are always sorted ascending
      assertMrrEntry(history.data[0], todayDate, 2, 'eur');
      assertMrrEntry(history.data[1], todayDate, 1, 'usd');

      assertTotals(history.totals, [
        { mrr: 2, currency: 'eur' },
        { mrr: 1, currency: 'usd' },
      ]);
    });

    it('Does not substract delta of first event', async function () {
      await addCurrentSubscriptions([{ mrr: 5 }]);
      await addMrrEvents([{ date: today, delta: 5 }]);

      const history = await getMrrHistory();

      assert.equal(history.count, 2);
      assertMrrEntry(history.data[0], yesterdayDate, 0);
      assertMrrEntry(history.data[1], todayDate, 5);
      assertTotals(history.totals, [{ mrr: 5 }]);
    });

    it('Correctly calculates deltas', async function () {
      await addMrrEvents([
        { date: yesterday, delta: 2 },
        { date: today, delta: 5 },
      ]);

      await addCurrentSubscriptions([{ mrr: 2 }, { mrr: 5 }]);

      const history = await getMrrHistory();

      assert.equal(history.count, 3);
      assertMrrEntry(history.data[0], dayBeforeYesterdayDate, 0);
      assertMrrEntry(history.data[1], yesterdayDate, 2);
      assertMrrEntry(history.data[2], todayDate, 7);
      assertTotals(history.totals, [{ mrr: 7 }]);
    });

    it('Correctly calculates deltas for multiple currencies', async function () {
      await addMrrEvents([
        { date: yesterday, delta: 200, currency: 'eur' },
        { date: yesterday, delta: 2, currency: 'usd' },
        { date: today, delta: 800, currency: 'eur' },
        { date: today, delta: 5, currency: 'usd' },
      ]);

      await addCurrentSubscriptions([
        { mrr: 200, currency: 'eur' },
        { mrr: 2, currency: 'usd' },
        { mrr: 800, currency: 'eur' },
        { mrr: 5, currency: 'usd' },
        { mrr: 200, currency: 'eur' },
      ]);

      const history = await getMrrHistory();

      assert.equal(history.count, 6);

      // Day before yesterday
      assertMrrEntry(history.data[0], dayBeforeYesterdayDate, 200, 'eur');
      assertMrrEntry(history.data[1], dayBeforeYesterdayDate, 0, 'usd');

      // Yesterday
      assertMrrEntry(history.data[2], yesterdayDate, 400, 'eur');
      assertMrrEntry(history.data[3], yesterdayDate, 2, 'usd');

      // Today
      assertMrrEntry(history.data[4], todayDate, 1200, 'eur');
      assertMrrEntry(history.data[5], todayDate, 7, 'usd');

      assertTotals(history.totals, [
        { mrr: 1200, currency: 'eur' },
        { mrr: 7, currency: 'usd' },
      ]);
    });

    it('Ignores invalid currencies in deltas', async function () {
      await addMrrEvents([
        { date: today, delta: 200, currency: 'abc' }, // Invalid currency
      ]);

      await addCurrentSubscriptions([{ mrr: 7, currency: 'usd' }]);

      const history = await getMrrHistory();

      // Invalid currency event should be ignored
      assert.equal(history.count, 1);
      assertMrrEntry(history.data[0], yesterdayDate, 7);
      assertTotals(history.totals, [{ mrr: 7 }]);
    });

    it('Ignores events in the future', async function () {
      await addMrrEvents([
        { date: yesterday, delta: 2 },
        { date: today, delta: 5 },
        { date: tomorrow, delta: 10 }, // Future event should be ignored
      ]);

      await addCurrentSubscriptions([{ mrr: 7 }]);

      const history = await getMrrHistory();

      assert.equal(history.count, 3);
      assertMrrEntry(history.data[0], dayBeforeYesterdayDate, 0);
      assertMrrEntry(history.data[1], yesterdayDate, 2);
      assertMrrEntry(history.data[2], todayDate, 7);
      assertTotals(history.totals, [{ mrr: 7 }]);
    });

    it('Correctly handles negative total MRR', async function () {
      await addMrrEvents([
        { date: dayBeforeYesterday, delta: 2 },
        { date: yesterday, delta: -1000 }, // Large negative delta
        { date: today, delta: 1000 },
      ]);

      await addCurrentSubscriptions([{ mrr: 7 }]);

      const history = await getMrrHistory();

      assert.equal(history.count, 4);

      // Two days before yesterday: calculated backward from current MRR
      assertMrrEntry(history.data[0], twoDaysBeforeYesterdayDate, 5);

      // Day before yesterday: should not be 1000
      assertMrrEntry(history.data[1], dayBeforeYesterdayDate, 7);

      // Yesterday: negative MRR should be shown as 0
      assertMrrEntry(history.data[2], yesterdayDate, 0);

      // Today: back to positive
      assertMrrEntry(history.data[3], todayDate, 7);

      assertTotals(history.totals, [{ mrr: 7 }]);
    });

    it('Excludes events older than 90 days by default', async function () {
      // Event from 100 days ago (should be excluded from default 90-day window)
      const hundredDaysAgo = testToday.minus({ days: 100 }).toFormat('yyyy-MM-dd HH:mm:ss');
      // Event from 60 days ago (within 90-day window)
      const sixtyDaysAgo = testToday.minus({ days: 60 }).toFormat('yyyy-MM-dd HH:mm:ss');

      await addMrrEvents([
        { date: hundredDaysAgo, delta: 100 },
        { date: sixtyDaysAgo, delta: 50 },
        { date: today, delta: 20 },
      ]);

      await addCurrentSubscriptions([{ mrr: 170 }]);

      const history = await getMrrHistory();

      // Should start from day before recentDate (oldest event within 90 days)
      // MRR at start = current (170) - recent events (50 + 20) = 100
      const expectedStartDate = testToday.minus({ days: 61 }).toFormat('yyyy-MM-dd');
      assertMrrEntry(history.data[0], expectedStartDate, 100);

      // Should end at today with full MRR
      const lastEntry = history.data[history.data.length - 1];
      assertMrrEntry(lastEntry, todayDate, 170);
    });

    it('Includes all events when dateFrom is specified early enough', async function () {
      const oneHundredTwentyDaysAgo = testToday
        .minus({ days: 120 })
        .toFormat('yyyy-MM-dd HH:mm:ss');

      await addMrrEvents([
        { date: oneHundredTwentyDaysAgo, delta: 100 },
        { date: yesterday, delta: 50 },
        { date: today, delta: 30 },
      ]);

      await addCurrentSubscriptions([{ mrr: 180 }]);

      // Request history starting before the oldest event
      const startDate = testToday.minus({ days: 150 }).toFormat('yyyy-MM-dd');
      const history = await mrrStatsService.getHistory({ dateFrom: startDate });

      // Should start from day before first event with 0 MRR
      const expectedFirstDate = testToday.minus({ days: 121 }).toFormat('yyyy-MM-dd');
      assertMrrEntry(history.data[0], expectedFirstDate, 0);

      // Should show progression through all events
      const lastEntry = history.data[history.data.length - 1];
      assertMrrEntry(lastEntry, todayDate, 180);
      assertTotals(history.meta.totals, [{ mrr: 180 }]);
    });

    it('Filters events based on custom dateFrom parameter', async function () {
      const fourMonthsAgo = testToday.minus({ days: 120 }).toFormat('yyyy-MM-dd HH:mm:ss');
      const twoMonthsAgo = testToday.minus({ days: 60 }).toFormat('yyyy-MM-dd HH:mm:ss');

      await addMrrEvents([
        { date: fourMonthsAgo, delta: 100 }, // Should be excluded
        { date: twoMonthsAgo, delta: 50 }, // Should be included
        { date: today, delta: 30 }, // Should be included
      ]);

      await addCurrentSubscriptions([{ mrr: 180 }]);

      // Only include events from 3 months ago onwards
      const threeMonthsAgo = testToday.minus({ days: 90 }).toFormat('yyyy-MM-dd');
      const history = await mrrStatsService.getHistory({ dateFrom: threeMonthsAgo });

      // MRR at start = current (180) - included events (50 + 30) = 100
      const expectedStartDate = testToday.minus({ days: 61 }).toFormat('yyyy-MM-dd');
      assertMrrEntry(history.data[0], expectedStartDate, 100);

      const lastEntry = history.data[history.data.length - 1];
      assertMrrEntry(lastEntry, todayDate, 180);
    });

    it('Includes events from exactly 90 days ago by default and excludes the day before', async function () {
      const ninetyDaysAgo = testToday.minus({ days: 90 }).startOf('day');
      const ninetyOneDaysAgo = testToday.minus({ days: 91 }).startOf('day');

      await addMrrEvents([
        { date: ninetyOneDaysAgo.toFormat('yyyy-MM-dd HH:mm:ss'), delta: 100 },
        { date: ninetyDaysAgo.toFormat('yyyy-MM-dd HH:mm:ss'), delta: 50 },
        { date: today, delta: 20 },
      ]);

      await addCurrentSubscriptions([{ mrr: 170 }]);

      const history = await getMrrHistory();

      // The window opens at the start of the UTC day 90 days ago, so the
      // older delta is never replayed: the baseline a day earlier keeps it.
      assert.equal(history.count, 3);
      assertMrrEntry(history.data[0], ninetyOneDaysAgo.toFormat('yyyy-MM-dd'), 100);
      assertMrrEntry(history.data[1], ninetyDaysAgo.toFormat('yyyy-MM-dd'), 150);
      assertMrrEntry(history.data[2], todayDate, 170);
    });

    it('Opens dateFrom at the start of its UTC day', async function () {
      const sixtyDaysAgo = testToday.minus({ days: 60 }).startOf('day');

      await addMrrEvents([
        { date: sixtyDaysAgo.toFormat('yyyy-MM-dd HH:mm:ss'), delta: 50 },
        { date: today, delta: 30 },
      ]);

      await addCurrentSubscriptions([{ mrr: 80 }]);

      // The midnight event precedes this instant but falls inside its day.
      const history = await mrrStatsService.getHistory({
        dateFrom: sixtyDaysAgo.plus({ hours: 12 }).toISO(),
      });

      assert.equal(history.data.length, 3);
      assertMrrEntry(
        history.data[0],
        sixtyDaysAgo.minus({ days: 1 }).toFormat('yyyy-MM-dd'),
        0,
      );
      assertMrrEntry(history.data[1], sixtyDaysAgo.toFormat('yyyy-MM-dd'), 50);
      assertMrrEntry(history.data[2], todayDate, 80);
    });
  });
});
