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

### Advanced mode (manual brewing)

For machines like the Bambino: hold the button to pre-infuse, release for full pressure, press again to stop
at a target weight (stop by yield; time is the grind signal). When on, recommendations add target yield
(dose × ratio) and pre-infusion.

- A shot with `preinfusion_s` set is a manual shot; NULL = basic. Manual shots are judged on
  *time − pre-infusion* against the extraction window (25–32s).
- Manual shot, extraction time out of range → grind step (as above). In range but Sour → ratio +0.25,
  Bitter → ratio −0.25 (clamped 1:1–1:4), grind unchanged.
- Ratio is learned only from manual shots; grind history is shared with basic shots. Otherwise the
  per-roast ratio is used (Light 2.5, Medium 2.0, Med-Dark 1.8, Dark 1.75).
- Pre-infusion is the fixed per-roast setting (Light 8s, Medium 6s, Med-Dark 5s, Dark 4s).

The shot timer in advanced mode is three taps: start (press and hold) → released → stop.
