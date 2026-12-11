# RideMesh (SmartRide) — Setup Guide

This guide explains how to configure and run the Vehicle Booking System using **Docker Compose** (recommended) or **local Node.js** for development.

---

## 1. Prerequisites

- **Docker Desktop** (or Docker Engine with `docker compose` v2+)
- **Node.js ≥ 18** and **npm ≥ 9** (required for local dev or running DB/test scripts from the host)
- **Geoapify API Key** (for maps, geocoding, autocomplete, and routing)

---

## 2. Environment Configuration

Before starting the app, make sure your environment files exist and are configured:

1. **Backend environment (`Backend/.env`)**
   Copy `Backend/.env.sample` to `Backend/.env` if it does not already exist:
   ```powershell
   Copy-Item Backend\.env.sample Backend\.env
   ```
   Key variables in `Backend/.env`:
   - `JWT_SECRET` — secret key for signing JWTs
   - `GEOAPIFY_API_KEY` — backend Geoapify key
   - `DB_CLIENT=postgres` — uses Citus + PostgreSQL (`pg_coordinator`)
   - `POSTGRES_ADMIN_USER`, `POSTGRES_ADMIN_PASSWORD`, `POSTGRES_APP_USER`, `POSTGRES_APP_PASSWORD`, `POSTGRES_DB`
   - `EMAIL_HOST`, `EMAIL_PORT`, `EMAIL_USER`, `EMAIL_PASS`, `EMAIL_FROM` — SMTP settings for OTP verification emails

2. **Frontend environment (`Frontend/.env` for local dev / build arg for Docker)**
   Copy `Frontend/.env.sample` to `Frontend/.env` if needed:
   ```powershell
   Copy-Item Frontend\.env.sample Frontend\.env
   ```
   - For **Docker builds**, `docker-compose.yml` passes `VITE_GEOAPIFY_API_KEY` from your shell or a root `.env` file (`C:\Project\Vehichle-Booking-System\.env`) at build time.
     Example root `.env`:
     ```env
     VITE_GEOAPIFY_API_KEY=your_geoapify_api_key
     ```

---

## 3. Run with Docker Compose (Recommended)

Always run `docker compose` commands from the project root folder where `docker-compose.yml` is located:

```powershell
cd C:\Project\Vehichle-Booking-System
```

### Start / Build All Services
Starts `redis`, `pg_coordinator`, `pg_worker_1`, `pg_worker_2`, `pg_worker_3`, `backend`, and `frontend`:

```powershell
docker compose up -d --build
```

### Run Database Migrations & Verify Cluster
On a fresh database, apply migrations from `Backend/`:

```powershell
cd C:\Project\Vehichle-Booking-System\Backend
npm install
npm run database:migrate
npm run database:status
npm run database:verify
```

*(Optional)* Seed sample data:
```powershell
npm run database:seed
```

### Check Status & Logs
```powershell
cd C:\Project\Vehichle-Booking-System
docker compose ps
docker compose logs -f
```

View logs for a single service (e.g., `backend`):
```powershell
docker compose logs -f backend
```

### Stop or Reset Containers
- **Stop and remove containers (keeps database & Redis data volumes):**
  ```powershell
  docker compose down
  ```
- **Stop and remove containers + delete all database & Redis data volumes (fresh reset):**
  ```powershell
  docker compose down -v
  ```

---

## 4. Service URLs & Ports (Docker)

| Service | Address | Notes |
| --- | --- | --- |
| Frontend (Nginx + React) | `http://localhost:5173` | Proxies `/api/`, `/health`, and `/socket.io/` to backend |
| Backend API | `http://localhost:9000` | Exposed on port `9000` in `docker-compose.yml` (`BACKEND_PORT`) |
| PostgreSQL / Citus Coordinator | `127.0.0.1:5432` | Primary database `ridemesh` (`ridemesh_test` also created) |
| Redis | `127.0.0.1:6379` | Presence, dispatch state, Socket.IO adapter |

Health check endpoints:
- `http://localhost:9000/health/live`
- `http://localhost:9000/health/ready`

---

## 5. Run Locally Without Full App Containers (Dev Mode)

If you want hot-reload (`nodemon` + `vite`) while still using Docker for PostgreSQL/Citus and Redis:

1. **Start database and Redis containers only:**
   ```powershell
   cd C:\Project\Vehichle-Booking-System
   docker compose up -d redis pg_coordinator
   ```
   *(This automatically starts `pg_worker_1`, `pg_worker_2`, and `pg_worker_3` as dependencies.)*

2. **Run migrations and start the Backend:**
   ```powershell
   cd C:\Project\Vehichle-Booking-System\Backend
   npm install
   npm run database:migrate
   npm run dev
   ```
   By default in `Backend/.env.sample`, local backend runs on `http://localhost:8000`.

3. **Start the Frontend:**
   In a new terminal:
   ```powershell
   cd C:\Project\Vehichle-Booking-System\Frontend
   npm install
   npm run dev
   ```
   Ensure `Frontend/.env` has `VITE_BASE_URL=http://localhost:8000` (matching your local backend port) and `VITE_GEOAPIFY_API_KEY`. Open `http://localhost:5173`.

---

## 6. Moving the Project Folder

`docker-compose.yml` uses relative build paths (`./Backend`, `./Frontend`, `./infrastructure/citus-postgis`) and named volumes, so moving the folder requires no path edits inside `docker-compose.yml`:

1. Navigate to the new folder:
   ```powershell
   cd C:\Project\Vehichle-Booking-System
   ```
2. Recreate the containers from the new location (keeps your existing volumes as long as the folder name remains `Vehichle-Booking-System`):
   ```powershell
   docker compose down
   docker compose up -d --build
   ```

---

## 7. Troubleshooting

- **`no configuration file provided: not found`**
  You ran `docker compose` from the wrong directory (for example `C:\Project` instead of `C:\Project\Vehichle-Booking-System`). `cd` into `C:\Project\Vehichle-Booking-System` first, or pass `-f .\Vehichle-Booking-System\docker-compose.yml`.

- **Container name conflict (`The container name "/ridemesh-..." is already in use`)**
  Containers started from an older folder are still present. Run `docker compose down` inside the project folder (or remove the conflicting containers via `docker rm -f <container_name>`) and run `docker compose up -d --build`.

- **Maps/autocomplete not working in Docker frontend**
  `VITE_GEOAPIFY_API_KEY` is baked into the frontend bundle during `docker compose build`. Add `VITE_GEOAPIFY_API_KEY=...` to a root `.env` file alongside `docker-compose.yml` and rebuild with `docker compose up -d --build frontend`.
