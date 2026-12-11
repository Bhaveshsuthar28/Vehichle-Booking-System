# RideMesh — Distributed Ride-Hailing & Vehicle Booking Platform

**RideMesh** (SmartRide) is a production-oriented, full-stack ride-hailing platform built for real-time passenger booking, captain dispatch, live GPS navigation, and horizontally scalable geospatial data storage.

It combines a **React + Vite** client, an **Express + Socket.IO** real-time backend, **Redis** for ephemeral presence/geo-indexing and pub/sub, and a distributed **PostgreSQL 16 + Citus 13 + PostGIS 3** cluster (with optional legacy MongoDB compatibility and migration tooling).

> Looking for installation and Docker commands? See **[setup.md](setup.md)** for complete setup instructions.

---

## Key Features

- **Dual-Portal Experience (Passenger & Captain)**
  - Dedicated passenger booking, fare comparison (`car`, `bike`, `auto`), live trip tracking, ride history, and profile management.
  - Dedicated captain dashboard with online/offline availability toggle, live ride offer cards, OTP trip verification, earnings overview, and vehicle management.
- **Email OTP Verification & Account Security**
  - SMTP-backed OTP registration and verification (`/api/auth/register/passenger`, `/api/auth/register/captain`, `/api/auth/verify-email-otp`), plus OTP-gated password reset and authenticated password change.
  - JWT authentication with token blacklisting, rate limiting, security headers, and request ID correlation.
- **Real-Time Geo-Dispatch & First-Accept-Wins**
  - Redis geospatial indexing + TTL-backed captain presence and heartbeat monitoring (`CAPTAIN_PRESENCE_TTL_SECONDS`, `OFFER_EXPIRY_MS`).
  - Atomic offer locking ensures only one captain can claim a ride even under concurrent accept attempts.
  - Automatic Redis-to-DB state reconciliation on startup and at regular intervals.
- **Indian Fare Engine & Vehicle Validation**
  - Configurable distance, time, base fare, surge/capacity rules, and fare quote snapshots (`/api/fare/configuration`, `/api/fare/estimate`).
  - Indian vehicle registration plate validation and canonical vehicle capacity enforcement (`/api/vehicles/validate-registration`).
- **Live Mapping, Routing & Telemetry**
  - Interactive maps powered by **MapLibre GL** and **Geoapify** (geocoding, address autocomplete, route polylines, and live captain-to-pickup / pickup-to-destination navigation).
  - Real-time location streaming and ride state transitions over **Socket.IO** with `@socket.io/redis-adapter` for multi-instance broadcasting.
- **Distributed Relational & Geospatial Persistence**
  - **PostgreSQL 16** with **Citus 13** (1 coordinator + 3 workers) for sharded workloads and **PostGIS 3** (`GEOGRAPHY(Point, 4326)`) for spatial queries.
  - Versioned schema migrations (`001`–`008`), cluster verification scripts, and an idempotent MongoDB-to-PostgreSQL migrator.

---

## System Architecture

```mermaid
flowchart LR
    Client["React + Vite SPA\n(Nginx :5173)"] -->|"HTTP /api & /health"| API["Node.js + Express\nREST API (:9000)"]
    Client <-->|"WebSockets /socket.io"| Socket["Socket.IO Server\n+ Redis Adapter"]
    API --> Redis["Redis 7\nPresence, Geo, Rate Limits, Pub/Sub"]
    Socket <--> Redis
    API --> Coord["Citus Coordinator\nPostgreSQL 16 + PostGIS 3 (:5432)"]
    Coord --> W1["Citus Worker 1"]
    Coord --> W2["Citus Worker 2"]
    Coord --> W3["Citus Worker 3"]
    API -.->|"Geocoding & Routing"| Geo["Geoapify API"]
    API -.->|"OTP Emails"| SMTP["SMTP Server"]
```

| Layer | Technology | Responsibility | Key Entrypoints |
| --- | --- | --- | --- |
| **Frontend** | React 19, Vite 7, Tailwind CSS, MapLibre GL, Socket.IO Client | Passenger & captain portals, live map rendering, state & routing | [Frontend/src/App.jsx](Frontend/src/App.jsx) |
| **API & Real-Time** | Node.js 22, Express 5, Socket.IO 4 + Redis Adapter | REST endpoints, JWT/OTP auth, dispatch engine, WebSocket rooms | [Backend/app.js](Backend/app.js), [Backend/socket.js](Backend/socket.js) |
| **Cache & Geo** | Redis 7 (`ioredis`) | Captain live geo-index, presence TTLs, rate limiting, Socket.IO pub/sub | [Backend/src/services/redis.service.js](Backend/src/services/redis.service.js) |
| **Primary Database** | PostgreSQL 16, Citus 13, PostGIS 3 | Sharded rides/users/financial tables, spatial types, migrations | [Backend/src/config/database.pg.js](Backend/src/config/database.pg.js) |
| **Containers** | Docker Compose, Nginx 1.27 | Multi-node Citus cluster, Redis, backend API, Nginx reverse proxy | [docker-compose.yml](docker-compose.yml), [Frontend/nginx.conf](Frontend/nginx.conf) |

---

## Tech Stack

- **Frontend:** React 19, Vite 7, React Router v7, Redux Toolkit, TanStack React Query, Tailwind CSS, GSAP, MapLibre GL, Socket.IO Client, Axios
- **Backend:** Node.js 22 (ESM), Express 5, Socket.IO 4, `pg` (node-postgres), `ioredis`, Mongoose (optional legacy/migration support), JWT, bcrypt, Nodemailer, Express Validator
- **Databases & Infrastructure:** PostgreSQL 16, Citus 13, PostGIS 3, Redis 7, Nginx 1.27, Docker & Docker Compose

---

## Project Structure

```text
Vehichle-Booking-System/
├── Backend/
│   ├── index.js                      # Server bootstrap, DB/Redis init & graceful shutdown
│   ├── app.js                        # Express middleware, health checks & API router mounts
│   ├── socket.js                     # Socket.IO server, Redis adapter & live location handlers
│   ├── Dockerfile                    # Production Node.js 22 image
│   └── src/
│       ├── config/                   # PostgreSQL, CORS, vehicle, and fare configs
│       ├── Controllers/              # Route handlers (auth, users, captains, rides, maps, fare, vehicles)
│       ├── Routes/                   # Express routers with validation & rate limiters
│       ├── Models/                   # Mongoose schemas (legacy / migration source)
│       ├── middlewares/              # Auth, security headers, request ID, rate limit, error handling
│       ├── services/                 # Dispatch, presence, OTP/SMTP, Geoapify, reconciliation, validation
│       └── database/
│           ├── migrations/           # Numbered Citus/PostGIS migrations (001–008) & runner
│           ├── repositories/         # PostgreSQL data-access repositories
│           ├── migration/            # MongoDB -> PostgreSQL idempotent batch migrator
│           ├── health/               # Cluster & storage health verification
│           └── seeds/                # Seed scripts
├── Frontend/
│   ├── Dockerfile                    # Multi-stage Vite build -> Nginx 1.27 runtime
│   ├── nginx.conf                    # Reverse proxy for /api/, /health, /socket.io/ & SPA fallback
│   └── src/
│       ├── pages/                    # Passenger, captain, auth, history, earnings, profile & legal pages
│       ├── components/               # LiveTracking map, location panels, ride panels & UI primitives
│       ├── context/                  # Auth wrappers, Socket provider, user/captain contexts
│       └── services/                 # API client & domain service helpers
├── infrastructure/
│   └── citus-postgis/                # Custom Citus 13 + PostGIS 3 image & DB initialization script
├── docs/                             # Architecture, phase reports, benchmarks & security audits
├── docker-compose.yml                # Full 7-container local/production-like stack
├── setup.md                          # Step-by-step Docker & local development setup guide
└── README.md                         # Project overview
```

---

## Quick Start

### Run Full Stack with Docker Compose
```powershell
cd C:\Project\Vehichle-Booking-System
docker compose up -d --build
```

Apply PostgreSQL/Citus schema migrations (on first setup):
```powershell
cd C:\Project\Vehichle-Booking-System\Backend
npm install
npm run database:migrate
npm run database:verify
```

Access the application:
- **Frontend:** `http://localhost:5173`
- **Backend API:** `http://localhost:9000`
- **Health Checks:** `http://localhost:9000/health/live` and `http://localhost:9000/health/ready`

For environment variable setup (`.env`), Geoapify key configuration, and hybrid local development (`nodemon` + `vite`), see **[setup.md](setup.md)**.

---

## Core Ride Lifecycle

1. **Authentication & Onboarding:** Passengers and captains register via Email OTP (`/api/auth/register/*` + `/api/auth/verify-email-otp`) or sign in to receive JWT credentials.
2. **Availability & Presence:** Active captains publish GPS coordinates via WebSockets and heartbeats (`/api/captains/heartbeat`), stored in Redis geo-sets and PostgreSQL/PostGIS.
3. **Fare Quote & Ride Creation:** Passengers search pickup/drop locations via `/api/maps/get-suggestions`, fetch quotes via `/api/fare/estimate` or `/api/rides/get-fare`, and submit a ride via `/api/rides/create`.
4. **Dispatch & First-Accept-Wins:** Nearby eligible captains receive ride offers in real time. The first captain to confirm via `/api/rides/confirm` acquires the lock; competing offers are invalidated.
5. **Arrival, OTP Verification & Completion:** The captain marks arrival (`/api/rides/arrived`), verifies the passenger's 4-digit ride OTP to start (`/api/rides/start-ride`), streams live tracking over Socket.IO, and completes the trip (`/api/rides/end-ride`).

---

## API Overview

| Domain | Base Path | Key Endpoints |
| --- | --- | --- |
| **Health** | `/health` | `GET /health`, `GET /health/live`, `GET /health/ready` |
| **OTP & Password** | `/api/auth` | `POST /register/passenger`, `POST /register/captain`, `POST /verify-email-otp`, `POST /resend-email-otp`, `POST /forgot-password`, `POST /verify-reset-otp`, `POST /reset-password`, `POST /change-password` |
| **Passengers** | `/api/users` | `POST /register`, `POST /login`, `GET /profile`, `GET /logout` |
| **Captains** | `/api/captains` | `POST /register`, `POST /login`, `GET /profile`, `PATCH /status`, `POST /heartbeat`, `GET /ops-metrics`, `GET /logout` |
| **Rides** | `/api/rides` | `POST /create`, `GET /get-fare`, `POST /confirm`, `POST /reject`, `POST /cancel`, `POST /captain-cancel`, `POST /captain-release`, `POST /arrived`, `POST /start-ride`, `POST /end-ride`, `GET /user-active`, `GET /captain-active`, `GET /user-history`, `GET /captain-history`, `GET /:id/route` |
| **Availability** | `/api/availability` | `GET /nearby` |
| **Maps** | `/api/maps` | `GET /get-coordinate`, `GET /get-distance-time`, `GET /get-suggestions` |
| **Fare Engine** | `/api/fare` | `GET /configuration`, `POST /estimate` |
| **Vehicles** | `/api/vehicles` | `POST /validate-registration`, `POST /`, `GET /verification-status` |

---

## Scripts Reference

### Backend (`Backend/package.json`)
| Command | Purpose |
| --- | --- |
| `npm run dev` | Start backend with `nodemon` |
| `npm start` | Start backend in Node.js |
| `npm test` | Run sequential backend test suite (`scripts/run-tests-sequential.js`) |
| `npm run database:migrate` | Apply pending PostgreSQL/Citus migrations |
| `npm run database:rollback` | Roll back the latest migration |
| `npm run database:status` | View applied/pending migration status |
| `npm run database:seed` | Seed sample data |
| `npm run database:verify` | Verify Citus coordinator/worker cluster health |

### Frontend (`Frontend/package.json`)
| Command | Purpose |
| --- | --- |
| `npm run dev` | Start Vite development server |
| `npm run build` | Build production static bundle (`dist/`) |
| `npm run lint` | Run ESLint across frontend source |
| `npm run preview` | Preview production Vite build locally |

---

## Additional Documentation

Detailed architecture specs, database schemas, test reports, and audits are available in [`docs/`](docs/):
- **[setup.md](setup.md)** — Full Docker & local setup guide
- **[docs/API_DOCUMENTATION.md](docs/API_DOCUMENTATION.md)** — Detailed API contract notes
- **[docs/PHASE_5_ARCHITECTURE.md](docs/PHASE_5_ARCHITECTURE.md)** & **[docs/PHASE_5_CITUS_SHARDING.md](docs/PHASE_5_CITUS_SHARDING.md)** — PostgreSQL, Citus & PostGIS architecture
- **[docs/PHASE_5_MIGRATION_GUIDE.md](docs/PHASE_5_MIGRATION_GUIDE.md)** — MongoDB-to-PostgreSQL migration procedure
- **[docs/EMAIL_OTP_VERIFICATION.md](docs/EMAIL_OTP_VERIFICATION.md)** — Email OTP verification & password reset flows
- **[docs/INDIAN_FARE_ENGINE.md](docs/INDIAN_FARE_ENGINE.md)** & **[docs/INDIAN_VEHICLE_REGISTRATION_VALIDATION.md](docs/INDIAN_VEHICLE_REGISTRATION_VALIDATION.md)** — Fare calculation & Indian plate validation
- **[docs/PHASE_6_FINAL_REPORT.md](docs/PHASE_6_FINAL_REPORT.md)** & **[docs/FEATURE_TEST_REPORT.md](docs/FEATURE_TEST_REPORT.md)** — Verification & test reports
