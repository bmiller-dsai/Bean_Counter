// Bean Counter — mobile web UI (vanilla JS, no dependencies).
"use strict";

const $view = document.getElementById("view");
const app = { state: null, tab: "log" };

// ---------------------------------------------------------------- helpers

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => (
  { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
// num() rounds for display only. Use raw() for input values that get sent back to the server.
const num = (x) => (x === null || x === undefined || x === "" ? "" : String(+(+x).toFixed(2)));
const raw = (x) => (x === null || x === undefined ? "" : String(x));
const today = () => new Date().toLocaleDateString("en-CA"); // YYYY-MM-DD, local time
// Whole days from a YYYY-MM-DD date to today, in local time (avoids UTC off-by-one).
const daysSince = (ymd) => {
  const [y, m, d] = ymd.split("-").map(Number);
  const now = new Date();
  return Math.round((new Date(now.getFullYear(), now.getMonth(), now.getDate()) - new Date(y, m - 1, d)) / 864e5);
};
// Bag freshness: 0–20 days good, 21–25 ok, 26+ no good.
const freshTag = (ymd) => {
  const n = daysSince(ymd);
  const cls = n <= 20 ? "fresh-good" : n <= 25 ? "fresh-ok" : "fresh-bad";
  return `<span class="tag ${cls}" title="Opened ${esc(ymd)}">${n} day${n === 1 ? "" : "s"} open</span>`;
};
const stars = (n) => "★".repeat(n) + "☆".repeat(5 - n);
const fmtWhen = (iso) => new Date(iso).toLocaleString([], {
  month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* private mode */ } },
};

async function api(path, opts = {}) {
  const init = { ...opts };
  if (opts.json !== undefined) {
    init.method = init.method || "POST";
    init.headers = { "Content-Type": "application/json" };
    init.body = JSON.stringify(opts.json);
  }
  const res = await fetch(path, init);
  let body = null;
  try { body = await res.json(); } catch { /* empty */ }
  if (!res.ok) {
    let msg = body?.detail ?? res.statusText;
    if (Array.isArray(msg)) msg = msg.map((d) => `${d.loc?.slice(-1)[0]}: ${d.msg}`).join("; ");
    throw new Error(msg);
  }
  return body;
}

let toastTimer;
function toast(msg, isError = false) {
  const t = document.getElementById("toast");
  t.textContent = msg;
  t.className = "toast" + (isError ? " error" : "");
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, isError ? 5000 : 3200);
}

function segmented(el, onChange) {
  // Without type="button" these are submit buttons, and Enter in a form field "clicks" the first one.
  el.querySelectorAll("button").forEach((b) => { b.type = "button"; });
  el.addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    e.preventDefault();
    const wasOn = b.classList.contains("on");
    el.querySelectorAll("button").forEach((x) => x.classList.remove("on"));
    const allowNone = el.dataset.optional === "1";
    if (!(wasOn && allowNone)) b.classList.add("on");
    onChange?.(el.querySelector("button.on")?.dataset.v ?? null);
  });
}
const segValue = (el) => el.querySelector("button.on")?.dataset.v ?? null;

async function loadState() {
  app.state = await api("/api/state");
  document.getElementById("app-version").textContent = app.state.version ? `v${app.state.version}` : "";
  return app.state;
}

// ---------------------------------------------------------------- tabs

const views = { log: renderLog, bags: renderBags, history: renderHistory, settings: renderSettings };

// Shot stopwatch interval. Module-level so any view change can stop it.
let shotTimer = null;
function stopShotTimer() { clearInterval(shotTimer); shotTimer = null; }

function go(tab, ...args) {
  stopShotTimer();
  app.tab = tab;
  document.querySelectorAll(".tabs button").forEach((b) =>
    b.classList.toggle("active", b.dataset.tab === tab));
  window.scrollTo(0, 0);
  (views[tab] || renderLog)(...args).catch((err) => {
    $view.innerHTML = `<div class="card">Something went wrong: ${esc(err.message)}</div>`;
  });
}
document.querySelectorAll(".tabs button").forEach((b) =>
  b.addEventListener("click", () => go(b.dataset.tab)));

// ---------------------------------------------------------------- log a shot

async function renderLog() {
  stopShotTimer();
  const { open_bags: bags, tastes } = await loadState();

  if (!bags.length) {
    $view.innerHTML = `
      <div class="empty">
        <div class="big">🫘</div>
        <h2>No open bag</h2>
        <p class="muted">Scan or enter a bag of beans to start logging shots.</p>
        <button class="btn primary" id="open-new">Open a bag</button>
      </div>`;
    document.getElementById("open-new").onclick = () => renderNewBag();
    return;
  }

  let bagId = +store.get("bagId");
  if (!bags.some((b) => b.id === bagId)) bagId = bags[0].id;
  const bag = bags.find((b) => b.id === bagId);
  const rec = await api(`/api/bags/${bagId}/recommendation`);
  const adv = rec.advanced;

  $view.innerHTML = `
    ${bags.length > 1 ? `<div class="chips">${bags.map((b) => `
      <button class="chip ${b.id === bagId ? "active" : ""}" data-bag="${b.id}">${esc(b.name)}</button>`).join("")}
    </div>` : ""}

    <div class="card">
      <div class="bag-head">
        <div class="grow">
          <div class="name">${esc(bag.name)}</div>
          <div class="muted small">${esc(bag.roaster)}${bag.roaster ? " · " : ""}${esc(bag.roast_level)} ·
            ${bag.shot_count} shot${bag.shot_count === 1 ? "" : "s"} · ${freshTag(bag.opened_on)}</div>
        </div>
        <button class="btn small" id="new-bag">+ Bag</button>
      </div>
    </div>

    <div class="card rec">
      <div class="label">Recommended next shot</div>
      <div class="vals">
        <div>${num(rec.dose)}<small>g in</small></div>
        ${adv ? `<div>${num(rec.yield_g)}<small>g out</small></div>` : ""}
        <div>${rec.grind === null ? "—" : raw(rec.grind)}<small>grind</small></div>
      </div>
      ${adv ? `<div class="small rec-manual">Hold ${num(rec.preinfusion_s)}s pre-infusion · stop at
        ${num(rec.yield_g)}g (1:${num(rec.ratio)}) · aim for ${num(rec.extract_min)}–${num(rec.extract_max)}s
        after release</div>` : ""}
      <div class="small">${esc(rec.reason)}</div>
    </div>

    <form id="shot" class="card" autocomplete="off">
      <div class="grid2">
        <div class="field">
          <label for="dose">Dose (g)</label>
          <input id="dose" class="prefilled" type="number" inputmode="decimal" step="any" required value="${raw(rec.dose)}">
        </div>
        <div class="field">
          <label for="grind">Grind</label>
          <input id="grind" class="prefilled" type="number" inputmode="decimal" step="any" required value="${raw(rec.grind)}">
        </div>
      </div>
      <div class="grid2">
        <div class="field">
          <label for="yield">Yield (g)</label>
          <input id="yield" type="number" inputmode="decimal" step="0.1" required
            ${adv ? `placeholder="target ${num(rec.yield_g)}"` : ""}>
        </div>
        <div class="field">
          <label for="time">${adv ? "Total time (s)" : "Time (s)"}</label>
          <div class="timer" id="timer-wrap">
            <input id="time" type="number" inputmode="decimal" step="0.1" required>
          </div>
        </div>
      </div>
      ${adv ? `
      <div class="grid2">
        <div class="field">
          <label for="pre">Pre-infusion (s) <span class="muted">(blank = auto)</span></label>
          <input id="pre" class="prefilled" type="number" inputmode="decimal" step="0.1" min="0" value="${raw(rec.preinfusion_s)}">
        </div>
        <div class="field">
          <label>At full pressure</label>
          <div class="extract" id="extract">—</div>
        </div>
      </div>` : ""}
      <div class="row" style="margin:-4px 0 12px">
        <div class="ratio grow" id="ratio" style="margin:0"></div>
        <button class="btn small" type="button" id="timer-btn">⏱ Start timer</button>
      </div>

      <div class="field">
        <label>Rating</label>
        <div class="seg tinted" id="rating">${[1, 2, 3, 4, 5].map((n) =>
          `<button data-v="${n}" style="--c: var(--r${n})">${n}</button>`).join("")}</div>
      </div>
      <div class="field">
        <label>Taste <span class="muted">(optional — helps the recommendation)</span></label>
        <div class="seg" id="taste" data-optional="1">${tastes.map((t) => `<button data-v="${t}">${t}</button>`).join("")}</div>
      </div>
      <div class="field">
        <label for="notes">Notes</label>
        <textarea id="notes" placeholder="Puck prep, flavor, anything else…"></textarea>
      </div>
      <button class="btn primary block" type="submit">Save shot</button>
    </form>

    <button class="btn block" id="finish">Finish this bag</button>
  `;

  $view.querySelectorAll(".chip[data-bag]").forEach((c) => c.onclick = () => {
    store.set("bagId", c.dataset.bag);
    renderLog();
  });
  document.getElementById("new-bag").onclick = () => renderNewBag();
  document.getElementById("finish").onclick = async () => {
    if (!confirm(`Mark "${bag.name}" (opened ${bag.opened_on}) as finished?`)) return;
    await api(`/api/bags/${bagId}/finish`, { method: "POST" });
    toast("Bag finished");
    renderLog();
  };

  const f = (id) => document.getElementById(id);
  const updateRatio = () => {
    const d = +f("dose").value, y = +f("yield").value;
    f("ratio").textContent = d > 0 && y > 0 ? `Ratio 1:${(y / d).toFixed(2)}` : "";
  };
  ["dose", "yield"].forEach((id) => f(id).addEventListener("input", updateRatio));
  const updateExtract = () => {
    if (!adv) return;
    const t = f("time").value, p = f("pre").value;
    const ok = t !== "" && p !== "" && +t > +p;
    f("extract").textContent = ok ? `${(+t - +p).toFixed(1)}s` : "—";
    f("extract").classList.toggle("out", ok &&
      (+t - +p < rec.extract_min || +t - +p > rec.extract_max));
  };
  if (adv) ["time", "pre"].forEach((id) => f(id).addEventListener("input", updateExtract));

  // Stopwatch that fills in the time field. In advanced mode it mirrors the machine:
  // tap when you press and hold, tap again when you release (ends pre-infusion), tap to stop.
  let t0 = null, released = !adv;
  const elapsed = () => ((performance.now() - t0) / 1000).toFixed(1);
  const stopTimer = () => {
    stopShotTimer();
    f("time").value = elapsed();
    if (!released) f("pre").value = ""; // stopped without a release: no manual pre-infusion recorded
    t0 = null;
    f("timer-wrap").classList.remove("running");
    f("timer-btn").textContent = "⏱ Restart";
    updateExtract();
  };
  f("timer-btn").onclick = () => {
    if (t0 !== null && !released) {
      f("pre").value = elapsed();
      released = true;
      f("timer-btn").textContent = "■ Stop";
      return;
    }
    if (t0 !== null) { stopTimer(); return; }
    stopShotTimer();
    t0 = performance.now();
    released = !adv;
    f("timer-wrap").classList.add("running");
    f("timer-btn").textContent = adv ? "▶ Released" : "■ Stop";
    shotTimer = setInterval(() => {
      const el = document.getElementById("time");
      if (!el) { stopShotTimer(); return; }
      el.value = elapsed();
      updateExtract();
    }, 100);
  };

  segmented(f("rating"));
  segmented(f("taste"));

  f("shot").onsubmit = async (e) => {
    e.preventDefault();
    if (t0 !== null) stopTimer(); // saving while the timer runs: use the time at this moment
    const rating = segValue(f("rating"));
    if (!rating) { toast("Pick a rating from 1 to 5", true); return; }
    const btn = e.submitter; if (btn) btn.disabled = true;
    try {
      const res = await api("/api/shots", { json: {
        bag_id: bagId,
        dose: +f("dose").value,
        grind: +f("grind").value,
        yield_g: +f("yield").value,
        time_s: +f("time").value,
        preinfusion_s: adv && f("pre").value !== "" ? +f("pre").value : null,
        rating: +rating,
        taste: segValue(f("taste")),
        notes: f("notes").value,
      } });
      store.set("bagId", bagId);
      const n = res.next;
      toast(`Saved. Next: ${num(n.dose)}g${n.advanced ? ` → ${num(n.yield_g)}g` : ""} at grind ${n.grind === null ? "—" : raw(n.grind)}`);
      renderLog();
    } catch (err) {
      toast(err.message, true);
      if (btn) btn.disabled = false;
    }
  };
}

// ---------------------------------------------------------------- open a bag

// Shrink a phone photo before upload: faster on the LAN and plenty for a barcode.
async function shrinkImage(file, maxSide = 1800) {
  try {
    const bmp = await createImageBitmap(file, { imageOrientation: "from-image" });
    const scale = Math.min(1, maxSide / Math.max(bmp.width, bmp.height));
    const c = document.createElement("canvas");
    c.width = Math.round(bmp.width * scale);
    c.height = Math.round(bmp.height * scale);
    c.getContext("2d").drawImage(bmp, 0, 0, c.width, c.height);
    return await new Promise((r) => c.toBlob((b) => r(b || file), "image/jpeg", 0.9));
  } catch {
    return file; // let the server deal with it
  }
}

async function renderNewBag() {
  stopShotTimer();
  document.querySelectorAll(".tabs button").forEach((b) => b.classList.remove("active"));
  $view.innerHTML = `
    <h2>Open a bag</h2>
    <div class="card">
      <label class="btn primary block" for="photo" style="margin:0">📷 Photo of barcode</label>
      <input id="photo" type="file" accept="image/*" capture="environment" hidden>
      <p class="muted small" id="scan-status" style="margin:10px 0 0">Fill the frame with the barcode and keep it sharp.</p>
      <hr>
      <form id="upc-form" class="row">
        <input id="upc" class="grow" inputmode="numeric" placeholder="…or type the UPC digits" autocomplete="off">
        <button class="btn" type="submit">Look up</button>
      </form>
      <p class="small" style="margin:12px 0 0"><a href="#" id="no-upc" class="muted">This bag has no barcode</a></p>
    </div>
    <div id="next"></div>
    <button class="btn block" id="cancel">Cancel</button>
  `;
  const status = document.getElementById("scan-status");
  document.getElementById("cancel").onclick = () => go("log");

  document.getElementById("photo").onchange = async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    status.textContent = "Reading barcode…";
    try {
      const fd = new FormData();
      fd.append("photo", await shrinkImage(file), "barcode.jpg");
      const { upc } = await api("/api/barcode", { method: "POST", body: fd });
      document.getElementById("upc").value = upc;
      status.textContent = `Found ${upc}`;
      lookupUpc(upc);
    } catch (err) {
      status.textContent = err.message;
    } finally {
      e.target.value = "";
    }
  };
  document.getElementById("upc-form").onsubmit = (e) => {
    e.preventDefault();
    const v = document.getElementById("upc").value.trim();
    if (v) lookupUpc(v);
  };
  document.getElementById("no-upc").onclick = (e) => { e.preventDefault(); showBeanPicker(); };
}

// Barcode-less beans: offer the ones already entered before creating a new one.
async function showBeanPicker() {
  let beans, bags;
  try {
    [beans, bags] = await Promise.all([api("/api/beans"), api("/api/bags")]);
  } catch (err) { toast(err.message, true); return; }
  beans = beans.filter((b) => !b.upc);
  if (!beans.length) { showBeanForm(""); return; }
  const next = document.getElementById("next");
  next.innerHTML = `
    <div class="card">
      <p class="small" style="margin-top:0">Beans without a barcode you've had before:</p>
      ${beans.map((b) => `
        <button class="btn block" type="button" data-bean="${b.id}" style="margin-bottom:8px">
          ${esc(b.name)} <span class="muted small">${b.roaster ? esc(b.roaster) + " · " : ""}${esc(b.roast_level)}</span>
        </button>`).join("")}
      <hr>
      <button class="btn primary block" type="button" id="new-bean">New beans</button>
    </div>`;
  next.querySelectorAll("[data-bean]").forEach((btn) => btn.onclick = () => {
    const bean = beans.find((b) => b.id === +btn.dataset.bean);
    showBagForm(bean, bags.filter((g) => g.bean_id === bean.id && !g.finished_on));
  });
  document.getElementById("new-bean").onclick = () => showBeanForm("");
  next.scrollIntoView({ behavior: "smooth" });
}

// Disable a form's submit button while a request runs, so a double-tap can't save twice.
async function busy(form, fn) {
  const btn = form.querySelector('button[type="submit"]');
  if (btn) btn.disabled = true;
  try { await fn(); }
  catch (err) { toast(err.message, true); if (btn) btn.disabled = false; }
}

async function lookupUpc(raw) {
  try {
    const res = await api(`/api/beans/by-upc/${encodeURIComponent(raw)}`);
    if (res.bean) showBagForm(res.bean, res.open_bags);
    else showBeanForm(res.upc);
  } catch (err) {
    toast(err.message, true);
  }
}

function bagFields() {
  return `
    <div class="grid2">
      <div class="field"><label for="opened">Opened on</label>
        <input id="opened" type="date" value="${today()}" required></div>
      <div class="field"><label for="roasted">Roast date <span class="muted">(opt.)</span></label>
        <input id="roasted" type="date"></div>
    </div>`;
}
const bagDates = () => ({
  opened_on: document.getElementById("opened").value || today(),
  roast_date: document.getElementById("roasted").value || null,
});

async function afterBagOpened(bag) {
  store.set("bagId", bag.id);
  toast(`Opened ${bag.name}`);
  go("log");
}

function showBagForm(bean, openBags) {
  const next = document.getElementById("next");
  next.innerHTML = `
    <form class="card" id="bag-form">
      <div class="name" style="font-weight:650">${esc(bean.name)}</div>
      <div class="muted small" style="margin-bottom:12px">${esc(bean.roaster)}${bean.roaster ? " · " : ""}${esc(bean.roast_level)}</div>
      ${openBags.length ? `
        <p class="small">You already have ${openBags.length === 1 ? "a bag" : openBags.length + " bags"} of this open
          (opened ${openBags.map((b) => esc(b.opened_on)).join(", ")}).</p>
        <button class="btn block" type="button" id="use-existing" style="margin-bottom:12px">Use the open bag</button>
        <hr>` : ""}
      ${bagFields()}
      <button class="btn primary block" type="submit">Open new bag</button>
    </form>`;
  if (openBags.length) {
    document.getElementById("use-existing").onclick = () => { store.set("bagId", openBags[0].id); go("log"); };
  }
  document.getElementById("bag-form").onsubmit = async (e) => {
    e.preventDefault();
    busy(e.target, async () => afterBagOpened(await api("/api/bags", { json: { bean_id: bean.id, ...bagDates() } })));
  };
  next.scrollIntoView({ behavior: "smooth" });
}

function showBeanForm(upc) {
  const next = document.getElementById("next");
  next.innerHTML = `
    <form class="card" id="bean-form" autocomplete="off">
      <p class="small" style="margin-top:0">${upc ? `New barcode <b>${esc(upc)}</b>` : "New beans (no barcode)."}</p>
      <div class="field"><label for="b-name">Name</label><input id="b-name" required></div>
      <div class="field"><label for="b-roaster">Roaster</label><input id="b-roaster"></div>
      <div class="field">
        <label>Roast level</label>
        <div class="seg" id="b-roast">${app.state.roast_levels.map((r) =>
          `<button data-v="${r}">${r.replace("Medium-Dark", "Med-Dark")}</button>`).join("")}</div>
      </div>
      <details>
        <summary>More details (optional)</summary>
        <div class="grid2">
          <div class="field"><label for="b-origin">Origin</label><input id="b-origin"></div>
          <div class="field"><label for="b-process">Process</label><input id="b-process" placeholder="Washed, natural…"></div>
        </div>
        <div class="field"><label for="b-notes">Notes</label><textarea id="b-notes"></textarea></div>
      </details>
      ${bagFields()}
      <button class="btn primary block" type="submit">Save beans &amp; open bag</button>
    </form>`;
  const roast = document.getElementById("b-roast");
  segmented(roast);
  document.getElementById("bean-form").onsubmit = async (e) => {
    e.preventDefault();
    const roast_level = segValue(roast);
    if (!roast_level) { toast("Pick a roast level", true); return; }
    const v = (id) => document.getElementById(id).value;
    // One request creates the bean and its bag together, so a failure can't leave a bean without a bag.
    busy(e.target, async () => afterBagOpened(await api("/api/bags/new-bean", { json: {
      bean: {
        upc, name: v("b-name"), roaster: v("b-roaster"), roast_level,
        origin: v("b-origin"), process: v("b-process"), notes: v("b-notes"),
      },
      ...bagDates(),
    } })));
  };
  next.scrollIntoView({ behavior: "smooth" });
  document.getElementById("b-name").focus();
}

// ---------------------------------------------------------------- bags

async function renderBags() {
  const bags = await api("/api/bags");
  const item = (b) => `
    <div class="card list-item">
      <div class="grow">
        <div style="font-weight:650">${esc(b.name)}</div>
        <div class="muted small">${esc(b.roaster)}${b.roaster ? " · " : ""}${esc(b.roast_level)}</div>
        <div class="muted small">${b.upc ? `UPC ${esc(b.upc)}` : "No barcode"}</div>
        <div class="small" style="margin-top:4px">
          ${b.finished_on ? `<span class="tag">finished ${esc(b.finished_on)}</span>` : `<span class="tag open">open</span>`}
          opened ${esc(b.opened_on)} · ${b.shot_count} shot${b.shot_count === 1 ? "" : "s"}
        </div>
      </div>
      <div style="display:flex;flex-direction:column;gap:6px">
        ${b.finished_on
          ? `<button class="btn small" data-act="reopen" data-id="${b.id}">Reopen</button>`
          : `<button class="btn small" data-act="use" data-id="${b.id}">Log</button>
             <button class="btn small" data-act="finish" data-id="${b.id}">Finish</button>`}
        ${b.shot_count ? `<button class="btn small" data-act="history" data-id="${b.id}">Shots</button>` : ""}
      </div>
    </div>`;
  const open = bags.filter((b) => !b.finished_on), done = bags.filter((b) => b.finished_on);
  $view.innerHTML = `
    <button class="btn primary block" id="new-bag" style="margin-bottom:8px">+ Open a bag</button>
    <h2>Open</h2>
    ${open.length ? open.map(item).join("") : `<p class="muted">No open bags.</p>`}
    ${done.length ? `<h2>Finished</h2>${done.map(item).join("")}` : ""}
  `;
  document.getElementById("new-bag").onclick = () => renderNewBag();
  $view.querySelectorAll("[data-act]").forEach((b) => b.onclick = async () => {
    const id = +b.dataset.id;
    try {
      if (b.dataset.act === "use") { store.set("bagId", id); go("log"); }
      else if (b.dataset.act === "history") go("history", id);
      else {
        await api(`/api/bags/${id}/${b.dataset.act}`, { method: "POST" });
        toast(b.dataset.act === "finish" ? "Bag finished" : "Bag reopened");
        renderBags();
      }
    } catch (err) { toast(err.message, true); }
  });
}

// ---------------------------------------------------------------- history

async function renderHistory(bagId = null) {
  const [bags, shots] = await Promise.all([
    api("/api/bags"),
    api(`/api/shots${bagId ? `?bag_id=${bagId}` : ""}`),
  ]);
  $view.innerHTML = `
    <div class="field">
      <select id="bag-filter">
        <option value="">All bags</option>
        ${bags.filter((b) => b.shot_count).map((b) => `<option value="${b.id}" ${b.id === bagId ? "selected" : ""}>
          ${esc(b.name)} — opened ${esc(b.opened_on)}</option>`).join("")}
      </select>
    </div>
    ${shots.length ? shots.map((s) => `
      <div class="card list-item">
        <div class="grow">
          <div class="row" style="justify-content:space-between">
            <b>${num(s.dose)}g → ${num(s.yield_g)}g · ${num(s.time_s)}s</b>
            <span class="stars">${stars(s.rating)}</span>
          </div>
          <div class="small" style="margin-top:2px">
            Grind ${raw(s.grind)} · 1:${(s.yield_g / s.dose).toFixed(2)}
            ${s.preinfusion_s !== null ? ` · ${num(s.preinfusion_s)}s pre-inf · ${num(s.time_s - s.preinfusion_s)}s full` : ""}
            ${s.taste ? `<span class="tag ${esc(s.taste)}">${esc(s.taste)}</span>` : ""}
          </div>
          <div class="muted small">${bagId ? "" : esc(s.bean_name) + " · "}${fmtWhen(s.created_at)}</div>
          ${s.notes ? `<div class="small" style="margin-top:6px;white-space:pre-wrap">${esc(s.notes)}</div>` : ""}
        </div>
        <button class="btn small danger" data-del="${s.id}" aria-label="Delete shot">✕</button>
      </div>`).join("") : `<div class="empty"><div class="big">📋</div><p class="muted">No shots yet.</p></div>`}
  `;
  document.getElementById("bag-filter").onchange = (e) => renderHistory(e.target.value ? +e.target.value : null);
  $view.querySelectorAll("[data-del]").forEach((b) => b.onclick = async () => {
    if (!confirm("Delete this shot?")) return;
    try { await api(`/api/shots/${b.dataset.del}`, { method: "DELETE" }); renderHistory(bagId); }
    catch (err) { toast(err.message, true); }
  });
}

// ---------------------------------------------------------------- settings

async function renderSettings() {
  const [s, { roast_levels: levels }] = await Promise.all([api("/api/settings"), loadState()]);
  $view.innerHTML = `
    <form class="card" id="settings">
      <h2>Grinder</h2>
      <div class="field">
        <label>Finer direction</label>
        <div class="seg" id="finer">
          <button data-v="1" class="${s.lower_is_finer ? "on" : ""}">Lower = finer</button>
          <button data-v="0" class="${s.lower_is_finer ? "" : "on"}">Higher = finer</button>
        </div>
      </div>
      <div class="grid2">
        <div class="field"><label for="step">One step</label>
          <input id="step" type="number" inputmode="decimal" step="any" min="0" required value="${raw(s.grind_step)}"></div>
        <div class="field"><label for="dgrind">Starting grind <span class="muted">(opt.)</span></label>
          <input id="dgrind" type="number" inputmode="decimal" step="any" value="${raw(s.default_grind)}"></div>
      </div>
      <h2>Shot targets</h2>
      <div class="grid2">
        <div class="field"><label for="tmin">Too fast under (s)</label>
          <input id="tmin" type="number" inputmode="decimal" step="any" required value="${raw(s.time_min)}"></div>
        <div class="field"><label for="tmax">Too slow over (s)</label>
          <input id="tmax" type="number" inputmode="decimal" step="any" required value="${raw(s.time_max)}"></div>
      </div>
      <div class="field"><label for="ddose">Default dose with no history (g)</label>
        <input id="ddose" type="number" inputmode="decimal" step="any" required value="${raw(s.default_dose)}"></div>
      <h2>Advanced mode</h2>
      <p class="muted small" style="margin-top:-4px">Manual brewing: hold the button to pre-infuse, release for full
        pressure, press again at the target yield. Adds target yield and pre-infusion to recommendations.</p>
      <div class="field">
        <div class="seg" id="adv">
          <button data-v="0" class="${s.advanced_mode ? "" : "on"}">Off</button>
          <button data-v="1" class="${s.advanced_mode ? "on" : ""}">On</button>
        </div>
      </div>
      <div id="adv-fields" ${s.advanced_mode ? "" : "hidden"}>
        <div class="grid2">
          <div class="field"><label for="emin">Too fast under (s)</label>
            <input id="emin" type="number" inputmode="decimal" step="any" required value="${raw(s.extract_min)}"></div>
          <div class="field"><label for="emax">Too slow over (s)</label>
            <input id="emax" type="number" inputmode="decimal" step="any" required value="${raw(s.extract_max)}"></div>
        </div>
        <p class="muted small" style="margin-top:-6px">Measured after pre-infusion ends.</p>
        <div class="field"><label for="rstep">Ratio change per sour/bitter shot</label>
          <input id="rstep" type="number" inputmode="decimal" step="any" min="0" required value="${raw(s.ratio_step)}"></div>
        <div class="roast-grid">
          <div></div><label>Ratio 1:</label><label>Pre-inf (s)</label>
          ${levels.map((level, i) => `
            <label for="rd-ratio-${i}">${esc(level)}</label>
            <input id="rd-ratio-${i}" type="number" inputmode="decimal" step="any" min="1" max="4"
              placeholder="${raw(s.roast_manual_builtin[level]?.ratio)}" value="${raw(s.roast_defaults[level]?.ratio)}">
            <input id="rd-pre-${i}" type="number" inputmode="decimal" step="any" min="0" aria-label="${esc(level)} pre-infusion"
              placeholder="${raw(s.roast_manual_builtin[level]?.preinfusion)}" value="${raw(s.roast_defaults[level]?.preinfusion)}">`).join("")}
        </div>
        <p class="muted small" style="margin-top:-6px">Blank uses the value shown. Ratio and pre-infusion are only
          learned from manual shots.</p>
      </div>
      <h2>Starting point by roast</h2>
      <p class="muted small" style="margin-top:-4px">Used for new beans when you have no shots of that roast level yet.
        Leave blank to use the defaults above.</p>
      <div class="roast-grid">
        <div></div><label>Dose (g)</label><label>Grind</label>
        ${levels.map((level, i) => `
          <label for="rd-dose-${i}">${esc(level)}</label>
          <input id="rd-dose-${i}" type="number" inputmode="decimal" step="any" min="0"
            placeholder="${raw(s.default_dose)}" value="${raw(s.roast_defaults[level]?.dose)}">
          <input id="rd-grind-${i}" type="number" inputmode="decimal" step="any" aria-label="${esc(level)} grind"
            placeholder="${raw(s.default_grind) || "—"}" value="${raw(s.roast_defaults[level]?.grind)}">`).join("")}
      </div>
      <button class="btn primary block" type="submit">Save settings</button>
    </form>
    <p class="muted small">Recommendations: a shot rated 4+ is repeated. Otherwise sour or fast shots go one step finer,
      bitter or slow shots go one step coarser (taste wins over time), and a half step is used if a full step would
      land on a setting that already went the other way. In advanced mode, manual shots are judged on time after
      pre-infusion: out of range moves the grind, in range but sour/bitter lengthens/shortens the ratio. A new bean starts from your last bag of it, then your best
      recent shot of the same roast level, then the roast starting point above.</p>
  `;
  const finer = document.getElementById("finer");
  segmented(finer);
  const advSeg = document.getElementById("adv");
  segmented(advSeg, (v) => { document.getElementById("adv-fields").hidden = v !== "1"; });
  document.getElementById("settings").onsubmit = async (e) => {
    e.preventDefault();
    const v = (id) => document.getElementById(id).value;
    const optNum = (id) => (v(id) === "" ? null : +v(id));
    const btn = e.target.querySelector('button[type="submit"]');
    btn.disabled = true;
    try {
      await api("/api/settings", { method: "PUT", json: {
        lower_is_finer: segValue(finer) === "1",
        grind_step: +v("step"),
        default_grind: optNum("dgrind"),
        time_min: +v("tmin"), time_max: +v("tmax"),
        default_dose: +v("ddose"),
        advanced_mode: segValue(advSeg) === "1",
        extract_min: +v("emin"), extract_max: +v("emax"),
        ratio_step: +v("rstep"),
        roast_defaults: Object.fromEntries(levels.map((level, i) => [level, {
          dose: optNum(`rd-dose-${i}`), grind: optNum(`rd-grind-${i}`),
          ratio: optNum(`rd-ratio-${i}`), preinfusion: optNum(`rd-pre-${i}`),
        }])),
      } });
      toast("Settings saved");
    } catch (err) { toast(err.message, true); }
    finally { btn.disabled = false; }
  };
}

go("log");
