import { sqliteTable, text } from 'drizzle-orm/sqlite-core';

/**
 * Database schema. After changing this file run `npm run db:generate`, which
 * writes a SQL migration and refreshes migrations.generated.ts.
 */

export const settings = sqliteTable('settings', {
  key: text('key').primaryKey(),
  /** JSON-encoded value. */
  value: text('value').notNull(),
  updatedAt: text('updated_at').notNull(),
});
