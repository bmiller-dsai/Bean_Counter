"""Bean Counter - espresso shot log MVP.

FastAPI backend + SQLite storage. Serves the mobile web UI from ./static.

Run:  uvicorn BeanCounter:app --host 0.0.0.0 --port 8000
"""

from __future__ import annotations

import io
import os
import re
import sqlite3
from contextlib import asynccontextmanager, contextmanager
from datetime import date, datetime, timedelta
from pathlib import Path
from typing import Iterator, Literal, Optional

from fastapi import FastAPI, File, HTTPException, UploadFile
from fastapi.responses import FileResponse, PlainTextResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

BASE_DIR = Path(__file__).resolve().parent
DB_PATH = Path(os.environ.get("BEANCOUNTER_DB", BASE_DIR / "data" / "beancounter.db"))
STATIC_DIR = BASE_DIR / "static"

ROAST_LEVELS = ("Light", "Medium", "Medium-Dark", "Dark")
TASTES = ("Sour", "Balanced", "Bitter")

DEFAULT_SETTINGS = {
    "lower_is_finer": "1",   # "1" = lower numbers grind finer
    "grind_step": "1",       # one "step" on the grinder
    "default_dose": "18",    # grams, used when there is no history at all
    "default_grind": "",     # optional starting grind for a brand-new setup
    "time_min": "25",        # seconds; faster than this -> go finer
    "time_max": "35",        # seconds; slower than this -> go coarser
}
# Optional per-roast starting points for a bean with no usable history, stored as
# "roast_dose:<level>" / "roast_grind:<level>". Blank = fall back to the global default.
for _level in ROAST_LEVELS:
    DEFAULT_SETTINGS[f"roast_dose:{_level}"] = ""
    DEFAULT_SETTINGS[f"roast_grind:{_level}"] = ""

SCHEMA = """
CREATE TABLE IF NOT EXISTS settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS beans (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    upc         TEXT UNIQUE,
    name        TEXT NOT NULL,
    roaster     TEXT NOT NULL DEFAULT '',
    roast_level TEXT NOT NULL,
    origin      TEXT NOT NULL DEFAULT '',
    process     TEXT NOT NULL DEFAULT '',
    notes       TEXT NOT NULL DEFAULT '',
    created_at  TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS bags (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    bean_id     INTEGER NOT NULL REFERENCES beans(id),
    opened_on   TEXT NOT NULL,
    roast_date  TEXT,
    finished_on TEXT,
    created_at  TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS shots (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    bag_id     INTEGER NOT NULL REFERENCES bags(id),
    created_at TEXT NOT NULL,
    dose       REAL NOT NULL,
    yield_g    REAL NOT NULL,
    time_s     REAL NOT NULL,
    grind      REAL NOT NULL,
    rating     INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
    taste      TEXT,
    notes      TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_shots_bag ON shots(bag_id, created_at);
CREATE INDEX IF NOT EXISTS idx_bags_bean ON bags(bean_id);
"""


# --------------------------------------------------------------------------- db

def init_db() -> None:
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    with db() as conn:
        conn.executescript(SCHEMA)
        for k, v in DEFAULT_SETTINGS.items():
            conn.execute("INSERT OR IGNORE INTO settings(key, value) VALUES (?, ?)", (k, v))


@contextmanager
def db() -> Iterator[sqlite3.Connection]:
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    try:
        yield conn
        conn.commit()
    finally:
        conn.close()


def now_iso() -> str:
    return datetime.now().isoformat(timespec="seconds")


def normalize_upc(raw: str) -> str:
    digits = re.sub(r"\D", "", raw or "")
    # EAN-13 with a leading 0 is the same product as the 12-digit UPC-A.
    if len(digits) == 13 and digits.startswith("0"):
        digits = digits[1:]
    return digits


def _opt_float(v: Optional[str]) -> Optional[float]:
    return float(v) if v not in ("", None) else None


def get_settings(conn: sqlite3.Connection) -> dict:
    rows = conn.execute("SELECT key, value FROM settings").fetchall()
    s = {**DEFAULT_SETTINGS, **{r["key"]: r["value"] for r in rows}}
    return {
        "lower_is_finer": s["lower_is_finer"] == "1",
        "grind_step": float(s["grind_step"] or 1),
        "default_dose": float(s["default_dose"] or 18),
        "default_grind": _opt_float(s["default_grind"]),
        "time_min": float(s["time_min"] or 25),
        "time_max": float(s["time_max"] or 35),
        "roast_defaults": {
            level: {"dose": _opt_float(s[f"roast_dose:{level}"]),
                    "grind": _opt_float(s[f"roast_grind:{level}"])}
            for level in ROAST_LEVELS
        },
    }


BAG_SELECT = """
SELECT b.id, b.bean_id, b.opened_on, b.roast_date, b.finished_on,
       be.name, be.roaster, be.roast_level, be.upc,
       (SELECT COUNT(*) FROM shots s WHERE s.bag_id = b.id) AS shot_count,
       (SELECT MAX(created_at) FROM shots s WHERE s.bag_id = b.id) AS last_shot_at
FROM bags b JOIN beans be ON be.id = b.bean_id
"""


def bag_row(conn: sqlite3.Connection, bag_id: int) -> dict:
    row = conn.execute(BAG_SELECT + " WHERE b.id = ?", (bag_id,)).fetchone()
    if not row:
        raise HTTPException(404, "Bag not found")
    return dict(row)


# --------------------------------------------------------------- recommendation

def _fmt(x: float) -> str:
    return f"{x:g}"


def shot_direction(shot: dict, settings: dict) -> Optional[str]:
    """Which way the grind should move after this shot: 'finer', 'coarser' or None.

    Taste wins over time when both are present and disagree.
    """
    if shot["taste"] == "Sour":
        return "finer"
    if shot["taste"] == "Bitter":
        return "coarser"
    if shot["time_s"] < settings["time_min"]:
        return "finer"
    if shot["time_s"] > settings["time_max"]:
        return "coarser"
    return None


def recommend(conn: sqlite3.Connection, bag_id: int) -> dict:
    settings = get_settings(conn)
    bag = bag_row(conn, bag_id)
    shots = [dict(r) for r in conn.execute(
        "SELECT * FROM shots WHERE bag_id = ? ORDER BY created_at, id", (bag_id,)
    ).fetchall()]

    # 1. This bag has history: adjust from the last shot.
    if shots:
        last = shots[-1]
        if last["rating"] >= 4:
            return {"dose": last["dose"], "grind": last["grind"], "source": "this_bag",
                    "reason": f"Last shot rated {last['rating']}/5 — repeat it."}

        direction = shot_direction(last, settings)
        if direction is None:
            return {"dose": last["dose"], "grind": last["grind"], "source": "this_bag",
                    "reason": (f"Last shot rated {last['rating']}/5 but time was in range and no taste "
                               "was given. Keeping grind; try noting Sour/Bitter next time.")}

        step = settings["grind_step"]
        finer_sign = -1 if settings["lower_is_finer"] else 1
        sign = finer_sign if direction == "finer" else -finer_sign
        candidate = round(last["grind"] + sign * step, 4)

        # Half step if a full step lands on a setting that already needed the opposite move.
        opposite = "coarser" if direction == "finer" else "finer"
        bounced = any(
            abs(s["grind"] - candidate) < 1e-9 and shot_direction(s, settings) == opposite
            for s in shots[:-1]
        )
        if bounced:
            candidate = round(last["grind"] + sign * step / 2, 4)

        why = last["taste"].lower() if last["taste"] in ("Sour", "Bitter") else f"{_fmt(last['time_s'])}s"
        reason = f"Last shot was {why} — go {'half a step' if bounced else 'one step'} {direction}"
        if bounced:
            reason += f" ({_fmt(round(last['grind'] + sign * step, 4))} already went the other way)"
        return {"dose": last["dose"], "grind": candidate, "source": "this_bag", "reason": reason + "."}

    # 2. New bag of a bean we've had before: best shot from the first 7 days of the previous bag.
    #    "Previous" = opened before this one (same day: entered earlier), never a later bag.
    prev_bag = conn.execute(
        """SELECT b.id, b.opened_on FROM bags b
           WHERE b.bean_id = ?
             AND (b.opened_on < ? OR (b.opened_on = ? AND b.id < ?))
             AND EXISTS (SELECT 1 FROM shots s WHERE s.bag_id = b.id)
           ORDER BY b.opened_on DESC, b.id DESC LIMIT 1""",
        (bag["bean_id"], bag["opened_on"], bag["opened_on"], bag_id),
    ).fetchone()
    if prev_bag:
        first = conn.execute(
            "SELECT MIN(created_at) FROM shots WHERE bag_id = ?", (prev_bag["id"],)
        ).fetchone()[0]
        cutoff = (datetime.fromisoformat(first) + timedelta(days=7)).isoformat(timespec="seconds")
        best = conn.execute(
            """SELECT * FROM shots WHERE bag_id = ? AND created_at <= ?
               ORDER BY rating DESC, created_at DESC LIMIT 1""",
            (prev_bag["id"], cutoff),
        ).fetchone()
        if best:
            return {"dose": best["dose"], "grind": best["grind"], "source": "previous_bag",
                    "reason": (f"New bag — best early shot from your last bag of this bean "
                               f"({best['rating']}/5, opened {prev_bag['opened_on']}).")}

    # 3. New bean: best recent shot from any bean with the same roast level.
    best = conn.execute(
        """SELECT s.*, be.name AS bean_name FROM shots s
           JOIN bags b ON b.id = s.bag_id JOIN beans be ON be.id = b.bean_id
           WHERE be.roast_level = ? AND b.id != ?
           ORDER BY s.created_at DESC LIMIT 30""",
        (bag["roast_level"], bag_id),
    ).fetchall()
    if best:
        top = max(best, key=lambda r: (r["rating"], r["created_at"]))
        return {"dose": top["dose"], "grind": top["grind"], "source": "same_roast",
                "reason": (f"New bean — starting from your best recent {bag['roast_level'].lower()} "
                           f"roast shot ({top['bean_name']}, {top['rating']}/5).")}

    # 4. No history for this roast level: per-roast starting point, else the global default.
    level = bag["roast_level"]
    roast = settings["roast_defaults"].get(level, {})
    dose, grind = roast.get("dose"), roast.get("grind")
    used_roast = dose is not None or grind is not None
    if dose is None:
        dose = settings["default_dose"]
    if grind is None:
        grind = settings["default_grind"]
    reason = (f"No history yet — starting from your {level.lower()} roast defaults."
              if used_roast else "No history yet — starting from the default dose.")
    if grind is None:
        reason += " Pick a grind and log the result."
    return {"dose": dose, "grind": grind, "source": "roast_default" if used_roast else "default",
            "reason": reason}


# ------------------------------------------------------------------------ models

# Built from the tuples above so the API and the UI always accept the same values.
RoastLevel = Literal[ROAST_LEVELS]  # type: ignore[valid-type]
Taste = Literal[TASTES]  # type: ignore[valid-type]


class BeanIn(BaseModel):
    upc: str = ""
    name: str = Field(min_length=1)
    roaster: str = ""
    roast_level: RoastLevel
    origin: str = ""
    process: str = ""
    notes: str = ""


class BagIn(BaseModel):
    bean_id: int
    opened_on: date = Field(default_factory=date.today)
    roast_date: Optional[date] = None


class NewBeanBagIn(BaseModel):
    """A new bean and its first bag, created together."""
    bean: BeanIn
    opened_on: date = Field(default_factory=date.today)
    roast_date: Optional[date] = None


class ShotIn(BaseModel):
    bag_id: int
    dose: float = Field(gt=0, lt=100)
    yield_g: float = Field(gt=0, lt=200)
    time_s: float = Field(gt=0, lt=300)
    grind: float
    rating: int = Field(ge=1, le=5)
    taste: Optional[Taste] = None
    notes: str = ""


class RoastDefaultIn(BaseModel):
    dose: Optional[float] = Field(default=None, gt=0, lt=100)
    grind: Optional[float] = None


class SettingsIn(BaseModel):
    lower_is_finer: bool
    grind_step: float = Field(gt=0)
    default_dose: float = Field(gt=0, lt=100)
    default_grind: Optional[float] = None
    time_min: float = Field(gt=0)
    time_max: float = Field(gt=0)
    # Levels left out keep their stored values.
    roast_defaults: dict[RoastLevel, RoastDefaultIn] = {}


# --------------------------------------------------------------------------- app

@asynccontextmanager
async def lifespan(_app: FastAPI):
    init_db()
    yield


app = FastAPI(title="Bean Counter", lifespan=lifespan)


@app.get("/api/state")
def state():
    with db() as conn:
        open_bags = [dict(r) for r in conn.execute(
            BAG_SELECT + " WHERE b.finished_on IS NULL ORDER BY COALESCE(last_shot_at, b.created_at) DESC"
        ).fetchall()]
        return {"open_bags": open_bags, "settings": get_settings(conn),
                "roast_levels": ROAST_LEVELS, "tastes": TASTES}


@app.get("/api/beans/by-upc/{upc}")
def bean_by_upc(upc: str):
    code = normalize_upc(upc)
    if not code:
        raise HTTPException(400, "No digits in barcode")
    with db() as conn:
        bean = conn.execute("SELECT * FROM beans WHERE upc = ?", (code,)).fetchone()
        if not bean:
            return {"upc": code, "bean": None, "open_bags": []}
        bags = [dict(r) for r in conn.execute(
            BAG_SELECT + " WHERE b.bean_id = ? AND b.finished_on IS NULL ORDER BY b.opened_on DESC",
            (bean["id"],),
        ).fetchall()]
        return {"upc": code, "bean": dict(bean), "open_bags": bags}


@app.post("/api/barcode")
async def decode_barcode(photo: UploadFile = File(...)):
    """Decode a UPC/EAN barcode from an uploaded photo (server-side, via zxing-cpp)."""
    import zxingcpp
    from PIL import Image, ImageOps

    data = await photo.read()
    if len(data) > 15 * 1024 * 1024:
        raise HTTPException(413, "Photo too large")
    try:
        img = ImageOps.exif_transpose(Image.open(io.BytesIO(data))).convert("L")
    except Exception:
        raise HTTPException(400, "Could not read that image")
    img.thumbnail((2000, 2000))

    for result in zxingcpp.read_barcodes(img):
        code = normalize_upc(result.text)
        if len(code) in (8, 12, 13):
            return {"upc": code}
    raise HTTPException(422, "No barcode found — try a closer, sharper photo, or type the number")


@app.get("/api/beans")
def list_beans():
    with db() as conn:
        return [dict(r) for r in conn.execute("SELECT * FROM beans ORDER BY name").fetchall()]


def insert_bean(conn: sqlite3.Connection, bean: BeanIn) -> int:
    upc = normalize_upc(bean.upc) or None
    try:
        cur = conn.execute(
            """INSERT INTO beans(upc, name, roaster, roast_level, origin, process, notes, created_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
            (upc, bean.name.strip(), bean.roaster.strip(), bean.roast_level,
             bean.origin.strip(), bean.process.strip(), bean.notes.strip(), now_iso()),
        )
    except sqlite3.IntegrityError:
        raise HTTPException(409, "A bean with that barcode already exists")
    return cur.lastrowid


def insert_bag(conn: sqlite3.Connection, bean_id: int, opened_on: date, roast_date: Optional[date]) -> int:
    cur = conn.execute(
        "INSERT INTO bags(bean_id, opened_on, roast_date, created_at) VALUES (?, ?, ?, ?)",
        (bean_id, opened_on.isoformat(), roast_date.isoformat() if roast_date else None, now_iso()),
    )
    return cur.lastrowid


@app.post("/api/beans")
def create_bean(bean: BeanIn):
    with db() as conn:
        bean_id = insert_bean(conn, bean)
        return dict(conn.execute("SELECT * FROM beans WHERE id = ?", (bean_id,)).fetchone())


@app.get("/api/bags")
def list_bags():
    with db() as conn:
        return [dict(r) for r in conn.execute(
            BAG_SELECT + " ORDER BY (b.finished_on IS NOT NULL), b.opened_on DESC, b.id DESC"
        ).fetchall()]


@app.post("/api/bags")
def open_bag(bag: BagIn):
    with db() as conn:
        if not conn.execute("SELECT 1 FROM beans WHERE id = ?", (bag.bean_id,)).fetchone():
            raise HTTPException(404, "Bean not found")
        return bag_row(conn, insert_bag(conn, bag.bean_id, bag.opened_on, bag.roast_date))


@app.post("/api/bags/new-bean")
def open_bag_new_bean(req: NewBeanBagIn):
    """Create a bean and open its first bag in one transaction (both or neither)."""
    with db() as conn:
        bean_id = insert_bean(conn, req.bean)
        return bag_row(conn, insert_bag(conn, bean_id, req.opened_on, req.roast_date))


@app.post("/api/bags/{bag_id}/finish")
def finish_bag(bag_id: int):
    with db() as conn:
        bag_row(conn, bag_id)
        conn.execute("UPDATE bags SET finished_on = ? WHERE id = ?", (date.today().isoformat(), bag_id))
        return bag_row(conn, bag_id)


@app.post("/api/bags/{bag_id}/reopen")
def reopen_bag(bag_id: int):
    with db() as conn:
        bag_row(conn, bag_id)
        conn.execute("UPDATE bags SET finished_on = NULL WHERE id = ?", (bag_id,))
        return bag_row(conn, bag_id)


@app.get("/api/bags/{bag_id}/recommendation")
def bag_recommendation(bag_id: int):
    with db() as conn:
        return recommend(conn, bag_id)


@app.get("/api/shots")
def list_shots(bag_id: Optional[int] = None, limit: int = 200):
    q = """SELECT s.*, be.name AS bean_name, be.roaster, b.opened_on
           FROM shots s JOIN bags b ON b.id = s.bag_id JOIN beans be ON be.id = b.bean_id"""
    args: list = []
    if bag_id is not None:
        q += " WHERE s.bag_id = ?"
        args.append(bag_id)
    q += " ORDER BY s.created_at DESC, s.id DESC LIMIT ?"
    args.append(limit)
    with db() as conn:
        return [dict(r) for r in conn.execute(q, args).fetchall()]


@app.post("/api/shots")
def create_shot(shot: ShotIn):
    with db() as conn:
        bag = bag_row(conn, shot.bag_id)
        if bag["finished_on"]:
            raise HTTPException(400, "That bag is finished — reopen it first")
        cur = conn.execute(
            """INSERT INTO shots(bag_id, created_at, dose, yield_g, time_s, grind, rating, taste, notes)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            (shot.bag_id, now_iso(), shot.dose, shot.yield_g, shot.time_s, shot.grind,
             shot.rating, shot.taste, shot.notes.strip()),
        )
        return {"shot": dict(conn.execute("SELECT * FROM shots WHERE id = ?", (cur.lastrowid,)).fetchone()),
                "next": recommend(conn, shot.bag_id)}


@app.delete("/api/shots/{shot_id}")
def delete_shot(shot_id: int):
    with db() as conn:
        cur = conn.execute("DELETE FROM shots WHERE id = ?", (shot_id,))
        if cur.rowcount == 0:
            raise HTTPException(404, "Shot not found")
        return {"ok": True}


@app.get("/api/settings")
def read_settings():
    with db() as conn:
        return get_settings(conn)


@app.put("/api/settings")
def write_settings(s: SettingsIn):
    if s.time_min >= s.time_max:
        raise HTTPException(400, "Minimum time must be less than maximum time")
    values = {
        "lower_is_finer": "1" if s.lower_is_finer else "0",
        "grind_step": _fmt(s.grind_step),
        "default_dose": _fmt(s.default_dose),
        "default_grind": "" if s.default_grind is None else _fmt(s.default_grind),
        "time_min": _fmt(s.time_min),
        "time_max": _fmt(s.time_max),
    }
    for level, rd in s.roast_defaults.items():
        values[f"roast_dose:{level}"] = "" if rd.dose is None else _fmt(rd.dose)
        values[f"roast_grind:{level}"] = "" if rd.grind is None else _fmt(rd.grind)
    with db() as conn:
        for k, v in values.items():
            conn.execute("INSERT OR REPLACE INTO settings(key, value) VALUES (?, ?)", (k, v))
        return get_settings(conn)


@app.get("/healthz", response_class=PlainTextResponse)
def healthz():
    return "ok"


@app.get("/")
def index():
    return FileResponse(STATIC_DIR / "index.html")


app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")
