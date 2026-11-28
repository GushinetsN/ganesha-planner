-- Keep all changes in one statement so Prisma reports the original error after rollback.
DO $migration$
DECLARE
    duplicate record;
BEGIN
    -- Unicode canonical caseless matching uses NFD before and after folding.
    CREATE FUNCTION "directory_name_key"(value text) RETURNS text
    LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
    RETURN normalize(casefold(normalize(value, NFD) COLLATE pg_catalog.pg_unicode_fast), NFD);

    LOCK TABLE "projects", "people" IN ACCESS EXCLUSIVE MODE;

    SELECT directory, planner_id, array_agg(id ORDER BY id) AS ids
    INTO duplicate
    FROM (
        SELECT 'projects' AS directory, planner_id, id, directory_name_key(title) COLLATE pg_catalog."C" AS key
        FROM projects
        UNION ALL
        SELECT 'people', planner_id, id, directory_name_key(name) COLLATE pg_catalog."C"
        FROM people
    ) AS entries
    GROUP BY directory, planner_id, key
    HAVING count(*) > 1
    ORDER BY directory, planner_id, key
    LIMIT 1;

    IF FOUND THEN
        RAISE EXCEPTION USING
            MESSAGE = format('Unicode caseless duplicate names in %I', duplicate.directory),
            DETAIL = format('Planner ID %s, record IDs %s', duplicate.planner_id, duplicate.ids),
            HINT = 'Rename the conflicting records before retrying the migration.';
    END IF;

    CREATE UNIQUE INDEX "projects_planner_id_caseless_title_key"
        ON "projects"("planner_id", directory_name_key("title") COLLATE pg_catalog."C");
    CREATE UNIQUE INDEX "people_planner_id_caseless_name_key"
        ON "people"("planner_id", directory_name_key("name") COLLATE pg_catalog."C");

    ALTER TABLE "projects" DROP COLUMN "name_key";
    ALTER TABLE "people" DROP COLUMN "name_key";
END;
$migration$;
