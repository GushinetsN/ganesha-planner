import { plannerSnapshotSchema } from '@ganesha-planner/contracts';
import type { PrismaClient, Task as DatabaseTask } from '../../db/generated/client';

import { plannerClock } from './clock';

export const plannerId = 'f92ff2d1-44e0-4e94-91f0-bf202744efe4';

export function toTask(task: DatabaseTask) {
  const { id, version, title, description, date, time, tags, projectId, ownerId } = task;
  return {
    id, version, title, description, tags, projectId, ownerId, completed: task.completed,
    date: date?.toISOString().slice(0, 10) ?? null,
    time: time?.toISOString().slice(11, 16) ?? null,
  };
}

export function readPlanner(db: PrismaClient, now = new Date()) {
  return db.$transaction(async (transaction) => {
    const { timeZone } = await transaction.planner.findUniqueOrThrow({
      where: { id: plannerId },
      select: { timeZone: true },
    });
    const { today, nextDayInMs } = plannerClock(now, timeZone);

    const where = { plannerId };
    const orderBy = { id: 'asc' } as const;
    const tasks = await transaction.task.findMany({ where, orderBy });
    const projects = await transaction.project.findMany({
      where, orderBy, select: { id: true, version: true, title: true, description: true },
    });
    const people = await transaction.person.findMany({
      where, orderBy, select: {
        id: true, version: true, name: true, description: true, role: true, avatar: true,
      },
    });
    const card = await transaction.dailyCard.findUnique({
      where: { plannerId_date: { plannerId, date: new Date(today) } },
      select: { cardId: true },
    });

    return plannerSnapshotSchema.parse({
      timeZone, today, nextDayInMs, tasks: tasks.map(toTask), projects, people,
      dailyCardId: card?.cardId ?? null,
    });
  }, { isolationLevel: 'RepeatableRead' });
}
