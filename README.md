# Emergency Dispatch and Live Tracking Platform

A local emergency dispatch simulation. A requester reports an incident, the worker ranks and offers it to a qualified unit, and the requester tracks the response. Dispatchers can monitor the queue, intervene, and inspect the audit trail and simulated SMS outbox.

## Local prerequisites

Use Node.js 22, pnpm 11, PostgreSQL 16 with its matching PostGIS extension, and Redis 7. PostgreSQL 17 was approved for the rebuild workspace and is accepted by bootstrap. The test suite also requires Chromium or Chrome.

### Ubuntu 24.04, including Windows with WSL 2

Run the commands inside Ubuntu. On WSL 2, install Node and pnpm in the same distro and keep the checkout in its Linux filesystem.

```sh
sudo apt update
sudo apt install postgresql-16 postgresql-client-16 postgresql-16-postgis-3 redis-server redis-tools
sudo service postgresql start
sudo service redis-server start
sudo -u postgres createuser --superuser --pwprompt edltp_admin
```

If using another Linux release, install the corresponding PostgreSQL 16 and PostGIS packages and Redis 7 for that distribution. Keep both services on loopback.

### macOS

1. Install or select the PostgreSQL 16 bundle in [Postgres.app](https://postgresapp.com/downloads.html). It includes PostGIS. Start the server and add its binaries to your shell PATH.
2. Open `psql postgres` in Postgres.app or a terminal and run `CREATE ROLE edltp_admin WITH LOGIN SUPERUSER;`, then `\password edltp_admin`.
3. Start Redis 7. If your package manager supplies a different major version, build the fixed [Redis 7.4.12 source release](https://download.redis.io/releases/redis-7.4.12.tar.gz) using the native command-line developer tools.

```sh
curl -fLO https://download.redis.io/releases/redis-7.4.12.tar.gz
tar -xzf redis-7.4.12.tar.gz
make -C redis-7.4.12 -j4 MALLOC=libc
"$PWD/redis-7.4.12/src/redis-server" --bind 127.0.0.1
```

Leave Redis running in that terminal. Use its matching `redis-cli` to check readiness. A first-time source build or installation may take longer depending on the machine.

## Start the app

Install pnpm 11.25.0 if your Node setup does not already provide it.

```sh
npm install --global pnpm@11.25.0
git clone https://github.com/Dami-drayco/EDLTP.git
cd EDLTP
cp .env.example .env
```

Set `POSTGRES_ADMIN_URL` in `.env` to your local administrator URL, for example `postgresql://edltp_admin:<password>@127.0.0.1:5432/postgres`. Percent-encode special characters in URL passwords. Generate two different values with `openssl rand -hex 32` and use them for `JWT_SECRET` and `SMS_SIGNING_SECRET`. Set `DEMO_PASSWORD` if you want a different password for synthetic accounts.

Check your local services, then run the one-line setup for a fresh demo.

```sh
psql -h 127.0.0.1 -U edltp_admin -d postgres -c 'SHOW server_version;'
redis-cli -n 0 PING
pnpm install && pnpm bootstrap && pnpm db:reset && pnpm dev
```

`db:reset` drops and reseeds the local `dispatch` database. For subsequent starts with existing demo data, use `pnpm db:migrate && pnpm dev`. `pnpm bootstrap` creates both `dispatch` and `dispatch_test` and enables PostGIS and pgcrypto. Tests use `dispatch_test` and Redis DB 1. Development uses `dispatch` and Redis DB 0.

Open **http://127.0.0.1:5173** on your machine. The API, gateway, simulated SMS service, and worker listen on ports 3100–3103 by default. Vite serves the browser and proxies REST and WebSocket requests.

## Demo accounts

The example demo password is `example-demo-only`. All accounts are synthetic.

| Role | Email |
| --- | --- |
| Requester | `requester1@dispatch.example.test` |
| Responder | `responder1@dispatch.example.test` |
| Standby ambulance | `responder4@dispatch.example.test` |
| Dispatcher | `dispatcher1@dispatch.example.test` |
| Admin | `admin1@dispatch.example.test` |

Open separate tabs for each role. Bring the responder on duty and allow up to five seconds for its first location to reach PostgreSQL before sending a nearby medical request. The [five-minute demo](docs/demo.md) walks through acceptance, tracking, forced disconnect, and recovery.

## Verify or simulate

Run these against the local services after bootstrap. Set `CHROMIUM_PATH` to the browser executable if the test runner cannot find Chromium or Chrome automatically.

```sh
pnpm lint && pnpm typecheck && pnpm test
pnpm build:web
pnpm exec vitest run tests/dispatch.test.ts
pnpm exec vitest run tests/reconnect.test.ts tests/offline-sms.test.ts
pnpm exec vitest run tests/rbac.test.ts tests/web.test.ts
```

Run the simulator with the development stack running. The separate verification commands create their own service instances and use only the isolated test stores.

```sh
pnpm sim --responders 200 --incidents 50 --seed 1
pnpm sim --responders 200 --incidents 50 --city lagos --speed 4x --seed 7 --burst --chaos on
pnpm sim:test --responders 200 --incidents 50 --seed 1 --burst
pnpm verify:report
```

The full verification report runs the suite and the 20-run matrix. Allow several minutes for real offer windows and offline recovery. For recorded evidence, see the [test report](docs/test-report.md), [acceptance audit](docs/ACCEPTANCE.md), and [metrics guide](docs/metrics.md).

## Troubleshooting

- **Database or Redis readiness fails.** Verify both service ports and the URLs in `.env`. Bootstrap requires an administrator who can create databases and extensions. The application connects with the configured unprivileged role.
- **PostGIS extension missing.** Install the extension built for the selected PostgreSQL major version, then rerun `pnpm bootstrap`.
- **A medical request stays unmatched.** Bring an eligible ambulance on duty and wait for its location to flush. Check the incident type’s required capabilities and the request coordinates. The seeded units are in Lagos.
- **The page opens with a blank basemap.** Leaflet’s OpenStreetMap tiles require an internet connection. Incident pins and live positions still come from your local stack.
- **Browser verification fails to launch.** Install Chromium or Chrome and point `CHROMIUM_PATH` at the executable. On macOS, Chrome typically lives at `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`.

See the [architecture](docs/architecture.md), [decisions](docs/DECISIONS.md), and [review guide](docs/review.md) for implementation details.
