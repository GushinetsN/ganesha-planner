# Ежедневник Ганеши

Ежедневник с календарём, задачами, проектами и людьми. Нажмите на Ганешу, чтобы открыть мандалу с разделами. Можно создать задачу на одном устройстве и увидеть её в уже открытой вкладке на другом после возврата на вкладку.

[Открыть публичное демо](https://gushinetsn.github.io/ganesha-planner/). Демо содержит примеры и хранит пользовательские записи в браузере.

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

## Проверки безопасности

Trivy проверяет pull request в `main`, каждый push в `main` и раз в сутки сверяет текущий код с обновлённой базой уязвимостей. Он читает корневой `bun.lock` со всеми workspace и dev-зависимостями, ищет секреты и ошибки в поддерживаемых инфраструктурных файлах. В журнале видны находки всех уровней. При HIGH или CRITICAL проверка завершается ошибкой.

Ту же проверку для HIGH и CRITICAL можно запустить из корня проекта.

```sh
trivy fs --scanners vuln,secret,misconfig --include-dev-deps --severity HIGH,CRITICAL --exit-code 1 .
```

Для автоматических PR с исправлениями GitHub Actions администратору нужно включить **Dependency graph**, **Dependabot alerts** и **Dependabot security updates** в настройках репозитория. Лимит обычных version PR установлен в ноль. Dependabot отслеживает `setup-trivy` по тегу неизменяемого релиза SemVer. Исходники workflow получает через Git по SHA коммита события из публичного репозитория. [Как GitHub отслеживает Actions](https://docs.github.com/en/actions/reference/security/secure-use#monitoring-the-actions-in-your-workflows)

Для Bun GitHub поддерживает только version updates, поэтому находки в `bun.lock` исправляем через Bun и проверяем повторным запуском Trivy. [Матрица поддержки Dependabot](https://docs.github.com/en/code-security/reference/supply-chain-security/supported-ecosystems-and-repositories)
