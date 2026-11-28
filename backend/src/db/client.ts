import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from './generated/client';

export function createDatabase(connectionString: string) {
  const schema = new URL(connectionString).searchParams.get('schema') ?? undefined;
  const adapter = new PrismaPg({ connectionString }, { schema });
  return new PrismaClient({ adapter });
}
