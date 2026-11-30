import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from './generated/client';

export function createDatabase(connectionString: string) {
  const url = new URL(connectionString);
  const schema = url.searchParams.get('schema') || 'public';
  const schemaIdentifier = '"' + schema.replaceAll('"', '""') + '"';
  // The Prisma adapter qualifies model queries but PostgreSQL resolves raw SQL via search_path.
  const searchPath = '-c search_path=' + schemaIdentifier.replace(/[\s\\]/g, '\\$&');
  const options = url.searchParams.get('options');
  url.searchParams.set('options', options ? options + ' ' + searchPath : searchPath);
  const adapter = new PrismaPg({ connectionString: url.href }, { schema });
  return new PrismaClient({ adapter, transactionOptions: { maxWait: 5_000 } });
}
