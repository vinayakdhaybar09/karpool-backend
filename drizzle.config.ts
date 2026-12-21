import { defineConfig } from 'drizzle-kit';

export default defineConfig({
  dialect: 'postgresql',
  schema: './src/db/schema.ts',
  out: './drizzle',
  // PostGIS creates its own table, which is not ours to manage.
  extensionsFilters: ['postgis'],
});
