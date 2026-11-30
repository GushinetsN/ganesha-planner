BEGIN;

-- CreateTable
CREATE TABLE "planners" (
    "id" UUID NOT NULL,
    "time_zone" TEXT NOT NULL,

    CONSTRAINT "planners_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tasks" (
    "id" UUID NOT NULL,
    "planner_id" UUID NOT NULL,
    "title" VARCHAR(120) NOT NULL,
    "description" VARCHAR(1200) NOT NULL DEFAULT '',
    "local_date" DATE,
    "local_time" TIME(0),
    "tags" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "project_id" UUID,
    "owner_id" UUID,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "tasks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "projects" (
    "id" UUID NOT NULL,
    "planner_id" UUID NOT NULL,
    "title" VARCHAR(120) NOT NULL,
    "name_key" TEXT NOT NULL,
    "description" VARCHAR(1200) NOT NULL DEFAULT '',
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "projects_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "people" (
    "id" UUID NOT NULL,
    "planner_id" UUID NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "name_key" TEXT NOT NULL,
    "role" VARCHAR(120) NOT NULL DEFAULT '',
    "description" VARCHAR(1200) NOT NULL DEFAULT '',
    "avatar" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "people_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "daily_cards" (
    "planner_id" UUID NOT NULL,
    "local_date" DATE NOT NULL,
    "card_id" VARCHAR(8) NOT NULL,

    CONSTRAINT "daily_cards_pkey" PRIMARY KEY ("planner_id","local_date")
);

-- CreateIndex
CREATE INDEX "tasks_planner_id_project_id_idx" ON "tasks"("planner_id", "project_id");

-- CreateIndex
CREATE INDEX "tasks_planner_id_owner_id_idx" ON "tasks"("planner_id", "owner_id");

-- CreateIndex
CREATE UNIQUE INDEX "projects_planner_id_id_key" ON "projects"("planner_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "projects_planner_id_name_key_key" ON "projects"("planner_id", "name_key");

-- CreateIndex
CREATE UNIQUE INDEX "people_planner_id_id_key" ON "people"("planner_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "people_planner_id_name_key_key" ON "people"("planner_id", "name_key");

-- AddForeignKey
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_planner_id_fkey" FOREIGN KEY ("planner_id") REFERENCES "planners"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_planner_id_project_id_fkey" FOREIGN KEY ("planner_id", "project_id") REFERENCES "projects"("planner_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_planner_id_owner_id_fkey" FOREIGN KEY ("planner_id", "owner_id") REFERENCES "people"("planner_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "projects" ADD CONSTRAINT "projects_planner_id_fkey" FOREIGN KEY ("planner_id") REFERENCES "planners"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "people" ADD CONSTRAINT "people_planner_id_fkey" FOREIGN KEY ("planner_id") REFERENCES "planners"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "daily_cards" ADD CONSTRAINT "daily_cards_planner_id_fkey" FOREIGN KEY ("planner_id") REFERENCES "planners"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "tasks"
    ADD CONSTRAINT "tasks_time_requires_date" CHECK ("local_time" IS NULL OR "local_date" IS NOT NULL),
    ADD CONSTRAINT "tasks_version_positive" CHECK ("version" > 0);

ALTER TABLE "projects"
    ADD CONSTRAINT "projects_version_positive" CHECK ("version" > 0);

ALTER TABLE "people"
    ADD CONSTRAINT "people_version_positive" CHECK ("version" > 0),
    ADD CONSTRAINT "people_avatar_valid" CHECK ("avatar" IN ('durga', 'ganesha', 'hanuman', 'kali', 'krishna', 'lakshmi', 'parvati', 'saraswati', 'shiva', 'vishnu'));

ALTER TABLE "daily_cards"
    ADD CONSTRAINT "daily_cards_card_id_valid" CHECK ("card_id" ~ '^card-(00[1-9]|0[1-9][0-9]|100)$');

INSERT INTO "planners" ("id", "time_zone")
    VALUES ('f92ff2d1-44e0-4e94-91f0-bf202744efe4', 'Asia/Novosibirsk');

COMMIT;
