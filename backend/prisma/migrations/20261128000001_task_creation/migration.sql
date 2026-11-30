BEGIN;

ALTER TABLE "tasks"
    ADD COLUMN "creation_key" UUID,
    ADD COLUMN "creation_signature" CHAR(64),
    ADD CONSTRAINT "tasks_creation_receipt_complete"
        CHECK (("creation_key" IS NULL) = ("creation_signature" IS NULL));

CREATE UNIQUE INDEX "tasks_planner_id_creation_key_key" ON "tasks"("planner_id", "creation_key");

COMMIT;
