import type { Context } from 'hono';
import type { CreationKind, Prisma, PrismaClient } from '../../db/generated/client';
import { plannerId } from './snapshot';

type Transaction = Prisma.TransactionClient;
type Identified = { id: string; version: number };
type CreationResult<T> = { status: 200 | 201; entry: T } | { status: 409 } | { status: 410; id: string };

export async function createOnce<T extends Identified>(
  db: PrismaClient, kind: CreationKind, requestId: string, values: unknown[],
  insert: (transaction: Transaction, id: string) => Promise<T>,
  find: (transaction: Transaction, id: string) => Promise<T | null>,
): Promise<CreationResult<T>> {
  const signature = Bun.CryptoHasher.hash('sha256', JSON.stringify(values)).toString('hex');
  const key = { plannerId, kind, requestId };
  return db.$transaction(async transaction => {
    const id = crypto.randomUUID();
    const created = await transaction.creationReceipt.createMany({
      data: { ...key, resourceId: id, signature },
      skipDuplicates: true,
    });
    if (created.count) {
      return { status: 201, entry: await insert(transaction, id) };
    }

    const saved = await transaction.creationReceipt.findUniqueOrThrow({ where: { plannerId_kind_requestId: key } });
    if (saved.signature !== signature) return { status: 409 };
    const entry = await find(transaction, saved.resourceId);
    return entry ? { status: 200, entry } : { status: 410, id: saved.resourceId };
  });
}

export function creationResponse<T extends Identified>(context: Context, result: CreationResult<T>) {
  if ('entry' in result) return context.json(result.entry, result.status);
  if (result.status === 410) return context.json({
    id: result.id,
    error: { code: 'creation_deleted', message: 'Запись была сохранена, а затем удалена.' },
  }, 410);
  return context.json({ error: {
    code: 'request_conflict', message: 'Запрос с этим идентификатором уже сохранил другие данные.',
  } }, 409);
}
