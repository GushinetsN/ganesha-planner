BEGIN;

CREATE TYPE "creation_kind" AS ENUM ('tasks', 'projects', 'people');

CREATE TABLE "creation_receipts" (
    "planner_id" UUID NOT NULL,
    "resource_kind" "creation_kind" NOT NULL,
    "request_id" UUID NOT NULL,
    "resource_id" UUID NOT NULL,
    "signature" CHAR(64) NOT NULL,
    CONSTRAINT "creation_receipts_pkey" PRIMARY KEY ("planner_id", "resource_kind", "request_id"),
    CONSTRAINT "creation_receipts_planner_id_fkey" FOREIGN KEY ("planner_id")
        REFERENCES "planners"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

INSERT INTO "creation_receipts" ("planner_id", "resource_kind", "request_id", "resource_id", "signature")
SELECT "planner_id", 'tasks', "creation_key", "id", "creation_signature"
FROM "tasks"
WHERE "creation_key" IS NOT NULL;

ALTER TABLE "tasks"
    DROP CONSTRAINT "tasks_creation_receipt_complete",
    DROP COLUMN "creation_key",
    DROP COLUMN "creation_signature";

COMMIT;
