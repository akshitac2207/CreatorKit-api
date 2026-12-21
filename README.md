# CreatorKit API

Node.js + Express + Mongoose API for CreatorKit, an AI content studio that turns one idea or
transcript into a week of posts, scripts, hooks, captions and a content calendar.

It handles accounts (JWT), profiles and brand voice, the content calendar, analytics logs,
uploads, and content jobs. The API never runs the AI agents itself: `POST /jobs` stores a job
in MongoDB, [CreatorKit-agents](https://github.com/hansikhagarine31/CreatorKit-agents) picks it
up and writes the result back, and the client polls `GET /jobs/:id`. The web client is
[CreatorKit-web](https://github.com/hansikhagarine31/CreatorKit-web).

Routes: `/health`, `/auth`, `/profile`, `/jobs`, `/calendar`, `/uploads`, `/analytics`.

## Setup

Requires Node.js 22 or later and a MongoDB database (MongoDB Atlas, or a local MongoDB).

```sh
npm install
cp .env.example .env   # then set MONGODB_URI and JWT_SECRET
```

For Atlas, add your current IP address under Security → Network Access, or the connection
is closed.

## Environment variables

Set in `.env` (see `.env.example`). Never commit `.env`.

| Variable | Required | Default | Purpose |
| --- | --- | --- | --- |
| `MONGODB_URI` | yes | | MongoDB connection string. Use the same database as the agents service. |
| `JWT_SECRET` | yes | | Secret for signing login tokens. Use a long random string. |
| `JWT_EXPIRES_IN` | | `7d` | Login token lifetime. |
| `NODE_ENV` | | `development` | |
| `PORT` | | `4000` | Port the API listens on. |
| `CORS_ORIGIN` | | `http://localhost:5173` | Comma-separated browser origins allowed to call the API. `*` is not accepted. Requests without an `Origin` header (curl, mobile app) are always served. |
| `S3_BUCKET` | | (empty) | With a bucket set, uploads go straight to S3 with a presigned URL; the bucket needs a CORS rule allowing `PUT` from the web origin. Empty: files are stored in `LOCAL_UPLOAD_DIR`. |
| `AWS_REGION` | | `us-east-1` | Region of the S3 bucket. |
| `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` | | | AWS credentials for S3, if not provided by the environment. |
| `REDIS_URL` | | (empty) | Optional Redis, e.g. `redis://localhost:6379`. Enables the `jobs:<type>` lists and per-user rate limits on `POST /jobs`. Unset or unreachable: one warning is logged and the API runs without them. |
| `RATE_LIMIT_JOBS_PER_MINUTE` | | `5` | Max `POST /jobs` per user per minute (needs Redis). Over the limit: 429 with `Retry-After`. |
| `RATE_LIMIT_JOBS_PER_DAY` | | `30` | Max `POST /jobs` per user per day (needs Redis). |
| `LOCAL_UPLOAD_DIR` | | `../local-storage` | Folder for uploads when `S3_BUCKET` is empty. The default is a `local-storage` folder next to this repo's folder; the agents service must read the same folder, so set the same absolute path in both if the repos are not cloned side by side. |

## Redis (optional)

Redis adds two things: after `POST /jobs` saves a job in MongoDB, its id is pushed to the list
`jobs:<type>` (`plan`, `repurpose`, `review`), and each user is limited to 5 jobs a minute and
30 a day. MongoDB stays the source of truth. Without Redis there is no limiting and no lists.

```sh
docker compose up -d redis     # redis:7-alpine on 127.0.0.1:6379, 100 MB, allkeys-lru
# then in .env:
# REDIS_URL=redis://localhost:6379
docker compose down            # stop it
```

`GET /health` reports `redis`: `up`, `down` or `disabled` (no `REDIS_URL`).

## Run

```sh
npm run dev            # http://localhost:4000, restarts on code changes (not on .env changes)
npm start              # without file watching
curl http://localhost:4000/health
```

## Test and lint

```sh
npm test               # node:test + supertest; uses an in-memory MongoDB (mongodb-memory-server)
npm run lint           # ESLint
```
