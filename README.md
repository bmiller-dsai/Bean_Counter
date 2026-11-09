# Bean Counter

Espresso shot log MVP. FastAPI + SQLite backend, mobile web UI, server-side barcode decoding (zxing-cpp).

## Run

```sh
mkdir -p data            # create it yourself so it's owned by your user (container runs as uid 1000)
docker compose up -d --build
```

Open `http://<homelab-ip>:8000` on your phone. The database is `./data/beancounter.db`; back up that folder.

## Layout

- `BeanCounter.py` — API, database schema, recommendation rules
- `static/` — `index.html`, `style.css`, `app.js` (no external scripts)
- `Dockerfile`, `docker-compose.yml`

## Recommendation rules

1. Current bag has shots → look at the last shot:
   - rated 4+ → repeat dose and grind
   - Sour, or faster than *time_min* (25s) → one step finer
   - Bitter, or slower than *time_max* (35s) → one step coarser (taste beats time)
   - half step if the full step lands on a setting in this bag that already needed the opposite move
   - in range with no taste → keep the grind
2. New bag of a known bean → best-rated shot from the first 7 days of the previous bag.
3. New bean → best of the last 30 shots from beans with the same roast level.
4. No history → default dose (18g) and optional starting grind.

Step size, finer direction, time window and defaults are set on the Settings tab.
