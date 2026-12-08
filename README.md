# Campus E-LIGTAS

Emergency response system for the USTP CDO campus. ESP32 wearables send SOS
alerts (Medical or Earthquake, Level 1 or 2) with GPS to a Django + DRF +
Channels backend. The Safety Office, DRRM and USTP Admin handle them on the
web dashboards in `Campus Eligtas/` (see `Campus Eligtas/README.txt`).

Everything runs on free tiers:

| Part | Service | Region |
|------|---------|--------|
| Backend (Django, Daphne) | Render web service (free) | Singapore |
| Database | Neon Postgres (free) | AWS ap-southeast-1 (Singapore) |
| Web dashboards | Render static site (free) | - |

## Run it on your computer

```
pip install -r requirements.txt
python manage.py migrate
python manage.py sync_buildings
python manage.py runserver 127.0.0.1:8000
```

Without `DATABASE_URL` the backend uses a local SQLite file (`db.sqlite3`).
Open the dashboards from `http://localhost:5500` (for example VS Code Live
Server on the `Campus Eligtas` folder). They talk to `http://127.0.0.1:8000`
automatically (see `Campus Eligtas/js/config.js`).

Run the tests with `python manage.py test`.

## Deploy: database on Neon

The connection string contains the database password. It goes only into
Render's environment settings and your own terminal, never into the repo,
a chat or a file.

### 1. Create the database (Neon dashboard, you do this)

1. Sign in at https://console.neon.tech and choose **New project**.
2. Name: `campus-e-ligtas`. Postgres version: the default.
   Region: **AWS Asia Pacific 1 (Singapore)** (`aws-ap-southeast-1`).
3. Open the project's **Connect** dialog (Dashboard > Connect). You need two
   connection strings from it:
   - **Pooled** (the "Connection pooling" switch ON; the host name contains
     `-pooler`). This one goes to Render.
   - **Direct** (the switch OFF). Use this one only for the one-time setup
     commands in step 3.

   Both end with `?sslmode=require&channel_binding=require`. Keep that.

### 2. Point Render at Neon (Render dashboard, you do this)

1. Make sure the backend service runs in the **Singapore** region, next to
   the database (Render shows the region on the service's page). A service
   cannot change region: if it is elsewhere, create a new web service from
   this repo in Singapore and move the settings and custom domain to it.
2. Service > **Environment**, set:

   | Key | Value |
   |-----|-------|
   | `DATABASE_URL` | the Neon **pooled** connection string |
   | `DB_CONN_MAX_AGE` | `0` (default; leave unset or 0) |
   | `SECRET_KEY` | a long random value (keep the existing one) |
   | `DEBUG` | `False` |
   | `SAFETY_ADMIN_PASSWORD`, `DRRM_ADMIN_PASSWORD`, `USTP_ADMIN_PASSWORD` | passwords for the 3 default accounts, 10+ characters |

3. Service > **Settings**:
   - Build command:
     `pip install -r requirements.txt && python manage.py collectstatic --noinput && python manage.py migrate --noinput && python manage.py sync_buildings`
   - Start command:
     `daphne -b 0.0.0.0 -p $PORT campus_eligtas_backend.asgi:application`

   With these, every deploy applies new migrations and reloads the campus
   building outlines, so later updates need no manual step.
4. Delete the old Render Postgres database once the new one works (nothing
   in it is kept). Free Render databases expire anyway.

### 3. First-time setup of the new database (your terminal, once)

The build command already runs `migrate` and `sync_buildings`. The default
accounts are created once from your own computer, with the **direct**
connection string. In PowerShell, from the repo folder:

```
$env:DATABASE_URL = "<Neon direct connection string>"
$env:SAFETY_ADMIN_PASSWORD = "<same as on Render>"
$env:DRRM_ADMIN_PASSWORD = "<same as on Render>"
$env:USTP_ADMIN_PASSWORD = "<same as on Render>"
python manage.py migrate
python manage.py sync_buildings
python manage.py seed_accounts
Remove-Item Env:DATABASE_URL, Env:SAFETY_ADMIN_PASSWORD, Env:DRRM_ADMIN_PASSWORD, Env:USTP_ADMIN_PASSWORD
```

Do **not** add `seed_accounts` to the build command: it deactivates every
account except the 3 defaults (and superusers), so running it on each
deploy would switch off accounts created later.

Check it worked: log in on the web dashboard with one of the 3 accounts, and
open `https://<your-api>.onrender.com/api/buildings/` while logged in.

### Database settings explained

`campus_eligtas_backend/settings.py` reads `DATABASE_URL` and:

- requires SSL for Postgres,
- does not keep connections open between requests (`DB_CONN_MAX_AGE=0`),
  because Neon suspends idle compute and drops open connections; a kept
  connection is health-checked before reuse if you raise it,
- turns off server-side cursors when the pooled (`-pooler`) host is used,
  because Neon's pooler (PgBouncer, transaction mode) does not support them.

## Free tier limits that affect alerts

- **Render free web service** spins down after 15 minutes with no incoming
  requests or websocket messages. The next request waits for it to start
  again (often 30-60 seconds). ESP32 heartbeats to `/api/device/status/`
  keep it awake while any wearable is online.
- **Neon free plan**: 100 compute-hours per project per month, 1 GB storage
  (0.5 GB on older plans), and the database suspends after 5 idle minutes;
  the first query after that waits for it to resume. If the database is kept
  busy around the clock, the monthly compute hours run out before the month
  ends and the database stops until the next month.
- The ESP32 firmware should retry an SOS until it gets a response, with a
  timeout long enough for a cold start.
