import { cardIdSchema, chooseCardSchema, dailyCardSchema } from '@ganesha-planner/contracts';
import { Hono } from 'hono';
import { randomInt } from 'node:crypto';
import catalog from '../../../../frontend/assets/metaphor-cards/cards.json';
import type { PrismaClient } from '../../db/generated/client';
import { plannerClock } from './clock';
import { plannerId } from './snapshot';

const ids = catalog.map(card => cardIdSchema.parse(card.id));
if (ids.length !== 100 || new Set(ids).size !== ids.length) throw new Error('Ожидается 100 разных карт.');

export function dailyCardRoutes(db: PrismaClient, now: () => Date) {
  const routes = new Hono();

  routes.post('/', async context => {
    const requestTime = now();
    const body: unknown = await context.req.json().catch(() => undefined);
    if (body === undefined) return context.json({
      error: { code: 'invalid_json', message: 'Не удалось прочитать позицию карты.' },
    }, 400);
    const choice = chooseCardSchema.safeParse(body);
    if (!choice.success) return context.json({
      error: { code: 'invalid_position', message: 'Выберите одну из трёх карт.' },
    }, 422);

    const { timeZone } = await db.planner.findUniqueOrThrow({ where: { id: plannerId }, select: { timeZone: true } });
    const { today } = plannerClock(requestTime, timeZone);
    const date = new Date(today);
    const remaining = ids.slice();
    const hand = Array.from({ length: 3 }, () => remaining.splice(randomInt(remaining.length), 1)[0]);
    const [inserted] = await db.dailyCard.createManyAndReturn({
      data: { plannerId, date, cardId: hand[choice.data.position] },
      skipDuplicates: true,
    });
    const saved = inserted ?? await db.dailyCard.findUniqueOrThrow({
      where: { plannerId_date: { plannerId, date } },
    });
    return context.json(dailyCardSchema.parse({ date: today, cardId: saved.cardId }));
  });
  return routes;
}
