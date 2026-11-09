# Project plan: Espresso shot log MVP

Handoff for the agent building this app. Section 2 lists the user's specifications, taken from the conversation. Nothing in section 2 is inferred. Section 3 records the user's answers to the open questions. Section 4 describes what has been built.

## 1. Purpose

The user is getting a Breville Bambino espresso machine. They expect dialing in grind size and other attributes to be difficult. They want a tool that does two things:
- Tracks coffee, attributes, and parameters.
- Helps them make the proper changes.

The user first asked about existing apps or self-hosted resources. They said they are also happy to build it themselves.

## 2. User specifications

### 2.1 Daily shot record
Each shot records:
- Beans used
- Bean weight (dose)
- Espresso output weight (yield)
- Shot time
- Grind setting
- A rating from 1 to 5
- General notes

### 2.2 Bean profiles
- The user buys bags of beans that have a UPC barcode.
- The barcode is used to track the bean name.
- At first use of a barcode, the user enters the name, roaster, and type.
- The date the bag was first opened is recorded.

### 2.3 Recommendation
- The app recommends settings for the next shot.
- The recommendation is based on previous shots from the current bag, or on how the last bag of this type of bean performed.

### 2.4 Workflow
1. The user opens the page.
2. If the bag hasn't been finished, the app shows the screen for recording all the values.
3. The recommended values are pre-populated: bean weight and grind.
4. The user adds the outcomes and notes.

### 2.5 Storage
All historical values are saved in a database.

### 2.6 Scope
This is an MVP.

## 3. Decisions confirmed with the user (session 2, 2026-11-08)

| Question | User's answer |
|---|---|
| Platform and hosting | Self-hosted on the user's home lab and used from a phone browser. Whatever looks best; the user suggested JS. Built as a FastAPI backend serving a vanilla JS mobile page. |
| Deployment | Docker container, which the user builds and runs. Do not install dependencies on the user's machine; they belong in the image. |
| Database | SQLite. |
| Barcode capture | Photo upload with typed entry as a fallback. Decoded **server side** in Python, which the user chose so the page loads no third-party JS from a CDN and needs no vendored library. |
| Recommendation rules | Use the previous prototype's rules (section 4.3). |
| Finishing bags / several open bags | Bags are finished with a "Finish bag" button and can be reopened. Several bags can be open at once: the log screen defaults to the most recently used one and offers a picker. |
| Bean "type" | Roast level: Light, Medium, Medium-Dark, or Dark. Optional extra fields: origin, process, notes, and roast date. |
| Grinder | Configurable in Settings: whether lower numbers are finer, and the step size. The user's grinder model is not known. |
| Extras for the first run | Taste field (Sour/Balanced/Bitter), Dockerfile and compose file, shot history view. |
| Export / backup | Not chosen for the first run. Backup is a copy of the `data/` folder. |

## 4. Current state (first build, 2026-11-08)

**Status:** the code is written but **not yet run or tested.** A Docker build attempted from the dev machine failed on that machine's Docker credentials setting (`docker-credential-desktop` not found) before it reached project code. The user will build and run the container on the home lab.

### 4.1 Files
- `BeanCounter.py`: FastAPI app, SQLite schema, recommendation logic, and barcode endpoint.
- `static/index.html`, `static/style.css`, `static/app.js`: the mobile UI, with automatic light and dark themes and no external scripts.
- `requirements.txt`: fastapi, uvicorn, python-multipart, pillow, and zxing-cpp.
- `Dockerfile`: python:3.12-slim, runs as uid 1000, keeps the database at `/data/beancounter.db`, and has a health check on `/healthz`.
- `docker-compose.yml`: port 8000, `./data` mounted at `/data`, and the host's `/etc/localtime` mounted so timestamps use the host's timezone.
- `README.md`: run instructions and the recommendation rules.

To run: `mkdir -p data && docker compose up -d --build`, then open `http://<homelab-ip>:8000`. Create `data/` before the first start so it isn't owned by root.

### 4.2 Features
- **Log tab:** shows the recommended dose and grind, pre-filled, with a one-line reason. The user enters yield, time, rating 1–5, optional taste, and notes. A stopwatch fills the time field, and the yield-to-dose ratio updates live. There is a "Finish this bag" button. With no open bag, the tab prompts the user to open one.
- **Opening a bag:** photo of the barcode, typed UPC, or "no barcode". A new barcode leads to the bean form, then opens the bag. A known barcode leads to the opened-date and roast-date form, with a warning and a "use the open bag" option if one is already open.
- **Bags tab:** open and finished bags with Log, Finish, Reopen, and Shots actions.
- **History tab:** shots filterable by bag, with a delete button.
- **Settings tab:** finer direction, step size, starting grind, time window, and default dose.
- **UPC normalization:** non-digit characters are stripped, and a 13-digit EAN with a leading 0 becomes the 12-digit UPC-A.

### 4.3 Recommendation rules as implemented
1. **The current bag has shots.** Use the last shot:
   - If it was rated 4 or higher, repeat it.
   - If it was Sour or faster than `time_min` (default 25s), go one step finer.
   - If it was Bitter or slower than `time_max` (default 35s), go one step coarser.
   - Taste wins over time when they conflict. This tie-break was this session's choice, not the user's.
   - Use a half step if a full step would land on a setting in this bag that already needed the opposite move.
   - If the time was in range and no taste was given, keep the grind.
2. **New bag of a known bean.** Use the best-rated shot from the first 7 days of the previous bag of that bean.
3. **New bean.** Use the best-rated of the last 30 shots from beans with the same roast level. The limit of 30 was this session's choice.
4. **No history.** Use the default dose (18g) and the optional starting grind from Settings.

### 4.4 API
- `GET /api/state`
- `GET /api/beans`, `POST /api/beans`, `GET /api/beans/by-upc/{upc}`
- `POST /api/barcode` (multipart field `photo`)
- `GET /api/bags`, `POST /api/bags`, `POST /api/bags/{id}/finish`, `POST /api/bags/{id}/reopen`
- `GET /api/bags/{id}/recommendation`
- `GET /api/shots?bag_id=`, `POST /api/shots` (returns the next recommendation), `DELETE /api/shots/{id}`
- `GET /api/settings`, `PUT /api/settings`

## 5. Next steps / open items
- The user builds and runs the container and reports any errors.
- Test barcode decoding with photos of the user's actual bags. This is the part most likely to need tuning.
- Not yet built: CSV export, editing beans or shots (shots can only be deleted), and a JSON backup and restore.
- Not specified yet: the user's grinder model, and whether to recommend a yield or ratio target. Currently only dose and grind are recommended, as section 2.4 specifies.

## 6. Previous prototype (reference only)
A session before this one built a single-file HTML prototype, `shot-log.html`, which ran as a Claude artifact using artifact key-value storage. It was not used for this build. Its recommendation rules were adopted (section 4.3). Its ZXing-in-browser barcode decoding was replaced by server-side decoding. Its CSV export, JSON backup and restore, and storage migration were not carried over.
