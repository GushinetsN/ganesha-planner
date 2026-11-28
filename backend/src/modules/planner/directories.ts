import {
  createPersonSchema, createProjectSchema, patchPersonSchema, patchProjectSchema,
} from '@ganesha-planner/contracts';
import { Hono, type Context } from 'hono';
import { Prisma, type Person, type PrismaClient, type Project } from '../../db/generated/client';
import { createOnce, creationResponse } from './creation';
import { plannerId } from './snapshot';
import { versionConflict, withVersion } from './version';

type Directory = 'projects' | 'people';

function representation(row: Project | Person) {
  const { id, version, description } = row;
  return 'title' in row ? { id, version, description, title: row.title }
    : { id, version, description, name: row.name, role: row.role, avatar: row.avatar };
}

const nameKey = (name: string) => name.toLocaleLowerCase('ru').normalize('NFC');

function invalidBody(context: Context, message?: string) {
  if (message) return context.json({ error: { code: 'invalid_directory', message } }, 422);
  return context.json({ error: { code: 'invalid_json', message: 'Не удалось прочитать данные записи.' } }, 400);
}

export function directoryRoutes(db: PrismaClient, directory: Directory) {
  const routes = new Hono();
  const projects = directory === 'projects';

  async function currentRecord(id: string) {
    const where = { id, plannerId };
    const current = projects ? await db.project.findUnique({ where }) : await db.person.findUnique({ where });
    return current && representation(current);
  }

  routes.onError((error, context) => {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      return context.json({ error: { code: 'duplicate_name', message: 'Запись с таким именем уже есть.' } }, 409);
    }
    throw error;
  });

  routes.post('/', async context => {
    const body: unknown = await context.req.json().catch(() => undefined);
    if (body === undefined) return invalidBody(context);
    const parsed = (projects ? createProjectSchema : createPersonSchema).safeParse(body);
    if (!parsed.success) return invalidBody(context, parsed.error.issues[0].message);

    const { requestId, ...fields } = parsed.data;
    const result = await createOnce(
      db, directory, requestId, Object.values(fields),
      async (transaction, id) => {
        const row = 'title' in fields
          ? await transaction.project.create({ data: { ...fields, id, plannerId, nameKey: nameKey(fields.title) } })
          : await transaction.person.create({ data: { ...fields, id, plannerId, nameKey: nameKey(fields.name) } });
        return representation(row);
      },
      async (transaction, id) => {
        const where = { id, plannerId };
        const row = projects ? await transaction.project.findUnique({ where }) : await transaction.person.findUnique({ where });
        return row && representation(row);
      },
    );
    return creationResponse(context, result);
  });

  routes.patch('/:id', withVersion, async context => {
    const body: unknown = await context.req.json().catch(() => undefined);
    if (body === undefined) return invalidBody(context);
    const patch = (projects ? patchProjectSchema : patchPersonSchema).safeParse(body);
    if (!patch.success) return invalidBody(context, patch.error.issues[0].message);

    const { id, version } = context.var;
    const where = { id, plannerId, version };
    const name = 'title' in patch.data ? patch.data.title : 'name' in patch.data ? patch.data.name : undefined;
    const data = { ...patch.data, ...(name ? { nameKey: nameKey(name) } : {}), version: { increment: 1 } };
    const [updated] = projects ? await db.project.updateManyAndReturn({ where, data })
      : await db.person.updateManyAndReturn({ where, data });
    if (updated) return context.json(representation(updated));
    return versionConflict(context, await currentRecord(id));
  });

  routes.delete('/:id', withVersion, async context => {
    const { id, version } = context.var;
    const deleted = await db.$transaction(async transaction => {
      // Lock the referenced row before unlinking so concurrent FK checks cannot add a link in between.
      const table = projects ? Prisma.sql`"projects"` : Prisma.sql`"people"`;
      const rows = await transaction.$queryRaw<unknown[]>`
        SELECT 1 FROM ${table}
        WHERE planner_id = ${plannerId}::uuid AND id = ${id}::uuid AND version = ${version}
        FOR UPDATE
      `;
      if (!rows.length) return false;
      const reference = projects ? 'projectId' : 'ownerId';
      await transaction.task.updateMany({
        where: { plannerId, [reference]: id },
        data: { [reference]: null, version: { increment: 1 } },
      });
      const where = { plannerId, id };
      if (projects) await transaction.project.delete({ where });
      else await transaction.person.delete({ where });
      return true;
    });
    if (deleted) return context.body(null, 204);
    return versionConflict(context, await currentRecord(id));
  });

  return routes;
}
