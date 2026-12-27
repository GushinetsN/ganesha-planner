# Ежедневник Ганеши

Ежедневник с календарём, задачами, проектами и людьми. Нажмите на Ганешу, чтобы открыть мандалу с разделами. Можно создать задачу на одном устройстве и увидеть её в уже открытой вкладке на другом после возврата на вкладку.

[Открыть публичное демо](https://gushinetsn.github.io/ganesha-planner/). Демо содержит примеры и хранит пользовательские записи в браузере.

[Инструкция для стенда на Ubuntu VPS](docs/operations/public-stand.md) описывает сборку образа, общую PostgreSQL, Caddy и проверку первого пустого запуска.

## Быстрый старт

Установите Bun по версии из `package.json` и Docker. Скопируйте `backend/.env.example` в `backend/.env`. Из корня репозитория запустите PostgreSQL, затем примените миграции и запустите ежедневник.

```sh
docker run --name ganesha-db -d -p 127.0.0.1:55432:5432 -e POSTGRES_USER=ganesha -e POSTGRES_PASSWORD=ganesha_dev -e POSTGRES_DB=ganesha -v ganesha-db:/var/lib/postgresql postgres:18-alpine
docker exec ganesha-db pg_isready -U ganesha -d ganesha
bun install --frozen-lockfile
bun run db:deploy
bun run dev
```

Откройте [ежедневник](http://127.0.0.1:3000/). Приложение и [API снимка](http://127.0.0.1:3000/api/planner) доступны на одном адресе. В свежей базе откроется пустой ежедневник.

- [Фронтенд и браузерные тесты](frontend/README.md)
- [API, миграции и HTTP-тесты](backend/README.md)
- [Документация](docs/README.md)
- [Карта репозитория](AGENTS.md)

## Автоматические проверки

На каждый pull request в `main` и push в `main` GitHub Actions запускает `actionlint` для файлов workflow, проверку типов TypeScript, HTTP-тесты и сквозные тесты в Chromium. CI берёт версию Bun из `package.json`, устанавливает зависимости по `bun.lock` и поднимает отдельную PostgreSQL 18. Тесты сами применяют миграции во временных схемах. Запуск вручную доступен в **Actions → CI → Run workflow**.

## Проверки безопасности

Trivy проверяет pull request в `main`, каждый push в `main` и раз в сутки сверяет текущий код с обновлённой базой уязвимостей. Он читает корневой `bun.lock` со всеми workspace и dev-зависимостями, ищет секреты и ошибки в поддерживаемых инфраструктурных файлах. В журнале видны находки всех уровней. При HIGH или CRITICAL проверка завершается ошибкой.

В **Actions → Trivy → запуск → Artifacts** можно скачать `trivy-report` в течение 14 дней. Отчёт содержит типы проверенных файлов, количество пакетов, идентификаторы находок, уровни и версии. Пути, фрагменты кода и значения секретов в него не попадают. Загрузка отчёта выполняется до проверки порога HIGH/CRITICAL.

CI использует [Trivy 0.77.0](https://github.com/aquasecurity/trivy/releases/tag/v0.77.0) с [исправлением парсера Bun](https://github.com/aquasecurity/trivy/pull/11071). Для локальной проверки запустите тот же образ из корня проекта.

```sh
image=ghcr.io/aquasecurity/trivy@sha256:6c905f47039ccead7e05e9c452b9a880e02d5a410d7eb6b70fa71fd9f7f54a36
docker run --rm --mount "type=bind,source=$PWD,target=/repo,readonly" --workdir /repo "$image" \
  fs --scanners vuln,secret,misconfig --include-dev-deps --severity HIGH,CRITICAL --exit-code 1 .
```

Для автоматических PR с исправлениями GitHub Actions администратору нужно включить **Dependency graph**, **Dependabot alerts** и **Dependabot security updates** в настройках репозитория. Лимит обычных version PR установлен в ноль. Dependabot отслеживает Actions по ссылкам с тегами SemVer. Workflow Trivy получает исходники через Git по SHA коммита события и загружает образ Trivy по digest. Образ обновляем вручную. [Как GitHub отслеживает Actions](https://docs.github.com/en/actions/reference/security/secure-use#monitoring-the-actions-in-your-workflows)

Для Bun GitHub поддерживает только version updates, поэтому находки в `bun.lock` исправляем через Bun и проверяем повторным запуском Trivy. [Матрица поддержки Dependabot](https://docs.github.com/en/code-security/reference/supply-chain-security/supported-ecosystems-and-repositories)
