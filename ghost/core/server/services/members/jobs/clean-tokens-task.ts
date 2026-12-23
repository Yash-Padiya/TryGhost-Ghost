import type { Knex } from 'knex';
import type { GhostLogger } from '@tryghost/logging';
import { getUnixTime } from '#support/time';

interface CleanTokensDeps {
  db: { knex: Knex };
  logging: Pick<GhostLogger, 'info'>;
}

async function cleanTokens({ db, logging }: CleanTokensDeps): Promise<number> {
  // UTC wall-clock time 24 hours ago, formatted as 'YYYY-MM-DD HH:mm:ss' (seconds precision, as before).
  const cutoff = new Date((getUnixTime() - 24 * 60 * 60) * 1000)
    .toISOString()
    .slice(0, 19)
    .replace('T', ' ');
  const deletedTokens = await db
    .knex('tokens')
    .where('created_at', '<', cutoff) // we need to be careful about the type here. A formatted string is the only thing that works across SQLite and MySQL
    .delete();

  logging.info(
    {
      system: {
        event: 'clean_tokens.completed',
        deleted_count: deletedTokens,
      },
    },
    `[Background Job] clean-tokens removed ${deletedTokens} tokens older than 24 hours`,
  );

  return deletedTokens;
}

export default cleanTokens;
