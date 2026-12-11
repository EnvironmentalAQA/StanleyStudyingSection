/* Stanley Studying account: one sign-in (Google or email + password) for the hub and every study site,
   with the progress each site keeps in localStorage synced to Firestore so it follows the user across
   sites and devices.

   Every site is served from https://environmentalaqa.github.io/<Repo>/, one origin, so localStorage and
   the Firebase sign-in are already shared by all of them; this script only has to copy the sites' keys
   to and from the user's own Firestore documents.

   Loaded on every page with <script src="/StanleyStudyingSection/account.js" defer></script>.
   Firebase is only downloaded once someone signs in (or presses the button), so pages stay light for
   everyone else.

   Firestore layout: users/{uid}/sites/{site}_{shard}  { v: {key: value}, t: {key: ms} }
   A key that is in t but not in v was deleted.  Keys are spread over SHARDS documents per site so no
   document gets near Firestore's 1 MiB limit. */
(function () {
  "use strict";
  if (window.StanleyAccount) return;

  // ---- Firebase web config (public values: safe to publish) -------------------------------------
  const CONFIG = {
    apiKey: "AIzaSyAkrjBlA5Ebha2D8w_JWud1g_DUy6sb4rg",
    authDomain: "stanley-studying.firebaseapp.com",
    projectId: "stanley-studying",
    appId: "1:273386707847:web:045b76b88450657b495122",
  };
  const SDK = "https://www.gstatic.com/firebasejs/13.4.0/";

  // ---- what to sync ------------------------------------------------------------------------------
  // localStorage prefix -> Firestore site name.  Spanish was generated from the Politics site and
  // shares its "edxpol:" prefix; the question ids differ, so both live in one place.
  const PREFIXES = {
    "ocrchem:": "ocrchem", "aqabio:": "aqabio", "aqaphys:": "aqaphys", "aqapsy:": "aqapsy",
    "edxmaths:": "edxmaths", "edxfm:": "edxfm", "edxgeog:": "edxgeog", "edxpol:": "edxpol",
    "ocrpe:": "ocrpe", "envsci.": "envsci", "tmua.": "tmua", "tara.": "tara",
    "ocranc:": "ocranc", "ocrhist:": "ocrhist", "edxbus:": "edxbus", "edxecon:": "edxecon",
    "edxmus:": "edxmus", "edxcn:": "edxcn", "edxfr:": "edxfr", "edxlit:": "edxlit",
    "aqacs:": "aqacs", "aqacm:": "aqacm", "aqadrama:": "aqadrama", "aqadt:": "aqadt",
  };
  // repo path -> its prefix, to know whether a change that arrives concerns the page on screen
  const PATHS = {
    OCRChemistry: "ocrchem:", AQABiology: "aqabio:", AQAPhysics: "aqaphys:", AQAPsychology: "aqapsy:",
    EdexcelMaths: "edxmaths:", EdexcelFurtherMaths: "edxfm:", EdexcelGeography: "edxgeog:",
    EdexcelPolitics: "edxpol:", EdexcelSpanish: "edxpol:", OCRPE: "ocrpe:",
    EnvironmentalScience: "envsci.", TMUA: "tmua.", TARA: "tara.",
    OCRAncientHistory: "ocranc:", OCRHistory: "ocrhist:", EdexcelBusiness: "edxbus:", EdexcelEconomics: "edxecon:",
    EdexcelMusic: "edxmus:", EdexcelChinese: "edxcn:", EdexcelFrench: "edxfr:", EdexcelEnglishLiterature: "edxlit:",
    AQAComputerScience: "aqacs:", AQACoreMaths: "aqacm:", AQADrama: "aqadrama:", AQAProductDesign: "aqadt:",
  };
  const SKIP = /(^|[:.])(theme|tab|pdfmode)$/;   // per-device look and layout, not progress
  const SHARDS = 4;
  const META = "__stanley:sync";          // {uid, email, name, t: {key: ms}} - not itself synced
  const DEBOUNCE = 1500;

  const configured = !!(CONFIG.apiKey && CONFIG.projectId);
  const raw = {   // the real Storage methods, so our own writes are not queued for upload
    get: Storage.prototype.getItem, set: Storage.prototype.setItem, rem: Storage.prototype.removeItem,
    key: Storage.prototype.key, clear: Storage.prototype.clear,
  };
  const LSget = k => { try { return raw.get.call(localStorage, k); } catch (e) { return null; } };
  const LSset = (k, v) => { try { raw.set.call(localStorage, k, v); } catch (e) {} };
  const LSrem = k => { try { raw.rem.call(localStorage, k); } catch (e) {} };
  const prefixOf = k => { for (const p in PREFIXES) if (k.startsWith(p)) return p; return null; };
  const synced = k => typeof k === "string" && prefixOf(k) !== null && !SKIP.test(k);
  const shardOf = k => { let h = 0; for (let i = 0; i < k.length; i++) h = (h * 31 + k.charCodeAt(i)) | 0; return Math.abs(h) % SHARDS; };
  const docId = k => PREFIXES[prefixOf(k)] + "_" + shardOf(k);
  const meta = () => { try { return JSON.parse(LSget(META) || "null") || {}; } catch (e) { return {}; } };
  const saveMeta = m => LSset(META, JSON.stringify(m));
  const allKeys = () => { const out = []; try { for (let i = 0; i < localStorage.length; i++) { const k = raw.key.call(localStorage, i); if (synced(k)) out.push(k); } } catch (e) {} return out; };
  const seg0 = location.pathname.split("/")[1] || "";
  const here = PATHS[seg0] || null, HUB = seg0 === "StanleyStudyingSection";
  const LOADED = Date.now();
  let touched = false;
  addEventListener("pointerdown", () => { touched = true; }, { capture: true, passive: true });
  addEventListener("keydown", () => { touched = true; }, { capture: true, passive: true });

  // ---- state ------------------------------------------------------------------------------------
  let fb = null, user = null, unsub = null, ready = false;
  let pending = new Map(), timer = null, status = "", lastSync = 0;
  const listeners = new Set();
  const emit = () => { listeners.forEach(f => { try { f(api.state()); } catch (e) {} }); paint(); };

  // ---- record the sites' own writes --------------------------------------------------------------
  Storage.prototype.setItem = function (k, v) {
    raw.set.call(this, k, v);
    if (this === localStorage && synced(k)) queue(k);
  };
  Storage.prototype.removeItem = function (k) {
    raw.rem.call(this, k);
    if (this === localStorage && synced(k)) queue(k);
  };
  Storage.prototype.clear = function () {
    const ks = this === localStorage ? allKeys() : [];
    raw.clear.call(this);
    ks.forEach(queue);
  };
  function queue(k) {
    const m = meta();
    if (!m.uid) return;                  // not signed in: nothing to sync
    m.t = m.t || {}; m.t[k] = Date.now(); saveMeta(m);
    pending.set(k, true);
    status = "saving"; emit();
    clearTimeout(timer); timer = setTimeout(flush, DEBOUNCE);
  }

  async function flush() {
    clearTimeout(timer); timer = null;
    if (!user || !fb || !pending.size) return;
    const keys = [...pending.keys()]; pending = new Map();
    const m = meta(), docs = {};
    for (const k of keys) {
      const id = docId(k), v = LSget(k);
      const d = docs[id] || (docs[id] = { v: {}, t: {} });
      d.v[k] = v === null ? fb.deleteField() : v;
      d.t[k] = (m.t && m.t[k]) || Date.now();
    }
    try {
      await Promise.all(Object.entries(docs).map(([id, d]) =>
        fb.setDoc(fb.doc(fb.db, "users", user.uid, "sites", id), d, { merge: true })));
      lastSync = Date.now(); status = pending.size ? "saving" : "synced";
    } catch (e) {
      keys.forEach(k => pending.set(k, true));   // try again later
      status = "error"; console.warn("[Stanley account] save failed", e);
      timer = setTimeout(flush, 15000);
    }
    emit();
  }
  addEventListener("pagehide", () => { if (pending.size) flush(); });
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden" && pending.size) flush(); });

  // ---- merging ------------------------------------------------------------------------------------
  const isObj = x => x && typeof x === "object" && !Array.isArray(x);
  function deepMerge(a, b) {          // b wins where both have a non-object value
    const out = Object.assign({}, a);
    for (const k in b) out[k] = isObj(a[k]) && isObj(b[k]) ? deepMerge(a[k], b[k]) : b[k];
    return out;
  }
  function mergeValues(remote, local) {   // two JSON objects (e.g. a progress map): keep both sides' entries
    try {
      const r = JSON.parse(remote), l = JSON.parse(local);
      if (isObj(r) && isObj(l)) return JSON.stringify(deepMerge(r, l));
    } catch (e) {}
    return null;
  }

  // Apply one Firestore snapshot of all the user's site documents.
  function applySnapshot(snap) {
    const m = meta(); m.t = m.t || {};
    const first = !m.firstDone;
    const remote = {};                   // key -> {v, t}
    snap.forEach(d => { const x = d.data() || {}; const t = x.t || {}, v = x.v || {}; for (const k in t) remote[k] = { v: k in v ? v[k] : null, t: t[k] }; });
    const changedHere = [];
    const set = (k, v) => { if (v === null) LSrem(k); else LSset(k, v); if (!here || prefixOf(k) === here) changedHere.push(k); };
    for (const k in remote) {
      if (!synced(k)) continue;
      const r = remote[k], local = LSget(k), lt = m.t[k] || 0;
      if (first) {                       // first sign-in on this device: union of both sides
        if (local === null) { if (r.v !== null) set(k, r.v); m.t[k] = r.t; }
        else if (r.v === null || r.v === local) { m.t[k] = Math.max(lt, r.t); if (r.v === null) pending.set(k, true); }
        else { const mv = mergeValues(r.v, local); if (mv !== null) { if (mv !== local) set(k, mv); m.t[k] = Date.now(); pending.set(k, true); } else { set(k, r.v); m.t[k] = r.t; } }
      } else if (r.t > lt) {             // newer on the server
        if (pending.has(k) && local !== null && r.v !== null) {   // edited here too: keep both
          const mv = mergeValues(r.v, local);
          if (mv !== null) { if (mv !== local) set(k, mv); m.t[k] = Date.now(); continue; }
        }
        if (r.v !== local) set(k, r.v);
        m.t[k] = r.t; pending.delete(k);
      } else if (r.t < lt && !pending.has(k)) {
        pending.set(k, true);           // newer here (changed while offline): upload it
      }
    }
    // keys this device has that the account has never seen
    for (const k of allKeys()) if (!(k in remote)) { if (!m.t[k]) m.t[k] = Date.now(); pending.set(k, true); }
    m.firstDone = true; saveMeta(m);
    lastSync = Date.now(); status = pending.size ? "saving" : "synced";
    ready = true; emit();
    if (pending.size) { clearTimeout(timer); timer = setTimeout(flush, 300); }
    if (changedHere.length) refreshPage(changedHere);
  }

  // The sites read localStorage when the page loads, so new progress shows after a reload.
  function refreshPage(keys) {
    if (HUB) return;                     // the hub shows no progress
    let last = 0; try { last = +sessionStorage.getItem("__stanley:reload") || 0; } catch (e) {}
    if (!touched && Date.now() - LOADED < 6000 && Date.now() - last > 15000) {
      try { sessionStorage.setItem("__stanley:reload", String(Date.now())); } catch (e) {}
      location.reload(); return;
    }
    toast("Progress from your account has arrived.", "Reload", () => location.reload());
  }

  // ---- Firebase -----------------------------------------------------------------------------------
  let loading = null;
  function load() {
    if (!configured) return Promise.reject(new Error("not configured"));
    if (loading) return loading;
    loading = Promise.all([import(SDK + "firebase-app.js"), import(SDK + "firebase-auth.js"), import(SDK + "firebase-firestore.js")])
      .then(([A, U, F]) => {
        const app = A.initializeApp(CONFIG, "stanley");
        fb = {
          auth: U.getAuth(app), U, db: F.getFirestore(app),
          doc: F.doc, setDoc: F.setDoc, deleteField: F.deleteField, collection: F.collection, onSnapshot: F.onSnapshot,
        };
        U.onAuthStateChanged(fb.auth, onUser);
        return fb;
      });
    loading.catch(e => { loading = null; console.warn("[Stanley account] could not load Firebase", e); status = "error"; emit(); });
    return loading;
  }

  function onUser(u) {
    if (unsub) { unsub(); unsub = null; }
    user = u; ready = false;
    if (!u) {
      const m = meta();
      if (m.uid) { flush(); saveMeta({}); }
      status = ""; emit(); return;
    }
    const m = meta();
    if (m.uid !== u.uid) saveMeta({ uid: u.uid, t: {}, firstDone: false });   // new account on this device: merge
    const n = meta(); n.email = u.email || ""; n.name = u.displayName || ""; saveMeta(n);
    status = "syncing"; emit();
    unsub = fb.onSnapshot(fb.collection(fb.db, "users", u.uid, "sites"), applySnapshot,
      e => { status = "error"; console.warn("[Stanley account] sync failed", e); emit(); });
  }

  const ERR = {
    "auth/invalid-email": "That email address doesn't look right.",
    "auth/missing-password": "Enter a password.",
    "auth/weak-password": "Use a password of at least 6 characters.",
    "auth/email-already-in-use": "There is already an account with that email. Sign in instead.",
    "auth/invalid-credential": "Wrong email or password.",
    "auth/wrong-password": "Wrong email or password.",
    "auth/user-not-found": "No account with that email. Create one instead.",
    "auth/too-many-requests": "Too many tries. Wait a minute and try again.",
    "auth/popup-closed-by-user": "The Google window was closed before signing in.",
    "auth/popup-blocked": "The browser blocked the Google window. Allow pop-ups for this site and try again.",
    "auth/network-request-failed": "No connection. Check your internet and try again.",
  };
  const errText = e => ERR[e && e.code] || (e && e.message) || "Something went wrong.";

  // ---- UI -----------------------------------------------------------------------------------------
  const CSS = `
.sacct-btn{display:inline-flex;align-items:center;gap:6px;background:rgba(255,255,255,.1);border:1px solid rgba(255,255,255,.28);color:#fff;border-radius:8px;padding:5px 10px;cursor:pointer;font:inherit;font-size:.88rem;margin-left:6px;line-height:1.2;white-space:nowrap}
.sacct-btn:hover{background:rgba(255,255,255,.2)}
.sacct-btn.sacct-light{background:#f1f3f7;border-color:#cfd5df;color:#1d2433}.sacct-btn.sacct-light:hover{background:#e4e8ef}.sacct-btn.sacct-light .sacct-av{background:#1d2433;color:#fff}
.sacct-btn .sacct-av{width:20px;height:20px;border-radius:50%;background:#fff;color:#1d2433;display:inline-flex;align-items:center;justify-content:center;font-size:.72rem;font-weight:700;overflow:hidden}
.sacct-btn .sacct-av img{width:100%;height:100%;object-fit:cover}
.sacct-btn .sacct-dot{width:7px;height:7px;border-radius:50%;background:#7bd389}.sacct-btn .sacct-dot.saving,.sacct-btn .sacct-dot.syncing{background:#f2c14e}.sacct-btn .sacct-dot.error{background:#ff7b72}
.sacct-float{position:fixed;left:14px;bottom:14px;z-index:9998;background:#1d2433;border-color:#1d2433;box-shadow:0 3px 12px rgba(0,0,0,.25)}
.sacct-ov{position:fixed;inset:0;z-index:9999;background:rgba(10,14,20,.55);display:flex;align-items:center;justify-content:center;padding:16px}
.sacct-box{background:#fff;color:#1d2433;width:100%;max-width:400px;border-radius:14px;padding:22px 24px;box-shadow:0 20px 60px rgba(0,0,0,.35);font:16px/1.45 system-ui,-apple-system,"Segoe UI",sans-serif;position:relative}
.sacct-box h2{margin:0 0 4px;font-size:1.25rem}.sacct-box p{margin:0 0 14px;color:#5d6470;font-size:.92rem}
.sacct-box .sacct-x{position:absolute;right:12px;top:10px;border:0;background:none;font-size:1.4rem;cursor:pointer;color:#5d6470}
.sacct-box button.sacct-g{width:100%;display:flex;align-items:center;justify-content:center;gap:10px;border:1px solid #d5d8de;background:#fff;border-radius:9px;padding:9px;font:inherit;font-weight:600;cursor:pointer;color:#1d2433}
.sacct-box button.sacct-g:hover{background:#f4f6f8}
.sacct-or{display:flex;align-items:center;gap:10px;color:#8a909b;font-size:.82rem;margin:14px 0}.sacct-or:before,.sacct-or:after{content:"";flex:1;height:1px;background:#e2e4e8}
.sacct-box label{display:block;font-size:.85rem;font-weight:600;margin:8px 0 3px}
.sacct-box input{width:100%;box-sizing:border-box;font:inherit;padding:8px 10px;border:1px solid #d5d8de;border-radius:8px;background:#fff;color:#1d2433}
.sacct-row{display:flex;gap:8px;margin-top:14px}.sacct-row button{flex:1}
.sacct-p{border:0;border-radius:9px;padding:9px 12px;font:inherit;font-weight:600;cursor:pointer;background:#1d2433;color:#fff}.sacct-p:hover{opacity:.9}
.sacct-s{border:1.5px solid #1d2433;border-radius:9px;padding:8px 12px;font:inherit;font-weight:600;cursor:pointer;background:#fff;color:#1d2433}
.sacct-link{background:none;border:0;color:#2f5d8a;cursor:pointer;font:inherit;font-size:.85rem;padding:0;margin-top:10px;text-decoration:underline}
.sacct-msg{margin-top:10px;font-size:.88rem;min-height:1.2em}.sacct-msg.err{color:#c2413b}.sacct-msg.ok{color:#2f8f4e}
.sacct-who{display:flex;align-items:center;gap:12px;margin:6px 0 12px}.sacct-who .sacct-av{width:40px;height:40px;border-radius:50%;background:#1d2433;color:#fff;display:flex;align-items:center;justify-content:center;font-weight:700;overflow:hidden}.sacct-who .sacct-av img{width:100%;height:100%;object-fit:cover}
.sacct-who b{display:block}.sacct-who span{color:#5d6470;font-size:.88rem}
.sacct-st{font-size:.88rem;background:#f1f5f3;border-radius:8px;padding:8px 10px;color:#2d3a34}
.sacct-toast{position:fixed;left:50%;bottom:18px;transform:translateX(-50%);z-index:9999;background:#1d2433;color:#fff;border-radius:10px;padding:10px 14px;display:flex;gap:12px;align-items:center;box-shadow:0 6px 20px rgba(0,0,0,.3);font:15px system-ui,-apple-system,"Segoe UI",sans-serif}
.sacct-toast button{background:#fff;color:#1d2433;border:0;border-radius:7px;padding:5px 10px;font:inherit;font-weight:600;cursor:pointer}
@media print{.sacct-btn,.sacct-toast,.sacct-ov{display:none!important}}`;
  const GLOGO = '<svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true"><path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z"/><path fill="#FF3D00" d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/><path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-7.9l-6.5 5C9.5 39.6 16.2 44 24 44z"/><path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z"/></svg>';
  const esc = s => String(s || "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const initial = () => { const m = meta(); const s = (user && (user.displayName || user.email)) || m.name || m.email || "?"; return s.trim().charAt(0).toUpperCase(); };
  const avatar = () => user && user.photoURL ? `<img src="${esc(user.photoURL)}" alt="" referrerpolicy="no-referrer">` : esc(initial());

  let btn = null;
  function mount() {
    if (!configured || btn) return;
    const st = document.createElement("style"); st.textContent = CSS; document.head.appendChild(st);
    btn = document.createElement("button"); btn.type = "button"; btn.className = "sacct-btn"; btn.id = "sacctBtn";
    btn.onclick = () => open();
    const own = document.querySelectorAll("[data-stanley-account]");   // a page with its own account button (the hub)
    if (!place() && !own.length) { btn.classList.add("sacct-float"); document.body.appendChild(btn); }
    // Single-page sites (TARA) redraw their header on every view: put the button back when that happens.
    // While no header is on screen (a test in progress) it simply stays away.
    if (!btn.classList.contains("sacct-float"))
      new MutationObserver(() => { if (!btn.isConnected) place(); }).observe(document.body, { childList: true, subtree: true });
    own.forEach(el => el.addEventListener("click", e => { e.preventDefault(); open(); }));
    document.querySelectorAll("[data-stanley-account-box]").forEach(el => { el.hidden = false; });
    paint();
  }
  function place() {
    let nav = null;
    for (const sel of ["header.top nav", "header nav", "nav.main", "header .wrap"]) { nav = document.querySelector(sel); if (nav) break; }
    if (!nav) return false;
    const tb = nav.querySelector("#themebtn, #themeBtn, .tbtn, .icon-btn");
    tb ? tb.parentNode.insertBefore(btn, tb) : nav.appendChild(btn);
    btn.classList.toggle("sacct-light", lightBehind(nav));   // the button is drawn for dark headers; TARA's is white
    return true;
  }
  function lightBehind(el) {
    for (; el && el.nodeType === 1; el = el.parentElement) {
      const m = getComputedStyle(el).backgroundColor.match(/[\d.]+/g);
      if (m && (m.length < 4 || +m[3] > 0.5)) return (0.299 * m[0] + 0.587 * m[1] + 0.114 * m[2]) / 255 > 0.6;
    }
    return true;   // nothing painted behind it: the page background, usually light
  }
  function paint() {
    if (!btn) return;
    const m = meta();
    if (user || m.uid) btn.innerHTML = `<span class="sacct-av">${avatar()}</span><span class="sacct-dot ${status}"></span>`, btn.title = "Your Stanley Studying account" + (status === "error" ? " (sync problem)" : "");
    else btn.innerHTML = "Sign in", btn.title = "Sign in to save your progress across sites and devices";
    document.querySelectorAll("[data-stanley-account-label]").forEach(el => { el.textContent = user ? "Account: " + (user.displayName || user.email) : (m.uid ? "Your account" : "Sign in or create an account"); });
    if (ov) { if (shown !== viewKey()) render(); else { const el = ov.querySelector(".sacct-st"); if (el) el.textContent = statusText(); } }
  }

  let ov = null, view = "in", shown = "";
  const viewKey = () => user ? "user:" + user.uid : view;   // re-draw only when this changes, so typing and messages survive
  function statusText() {
    const when = lastSync ? new Date(lastSync).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "";
    return { syncing: "Fetching your progress…", saving: "Saving…", synced: "All progress saved to your account" + (when ? " (" + when + ")" : "") + ".",
             error: "Can't reach your account right now; changes are kept on this device and saved when the connection is back." }[status] || "";
  }
  function open() {
    if (!configured) return;
    if (ov) return;
    ov = document.createElement("div"); ov.className = "sacct-ov";
    ov.addEventListener("click", e => { if (e.target === ov) close(); });
    document.addEventListener("keydown", onKey);
    document.body.appendChild(ov);
    render();
    load().catch(() => {});
  }
  function close() { if (ov) { ov.remove(); ov = null; shown = ""; document.removeEventListener("keydown", onKey); } }
  function onKey(e) { if (e.key === "Escape") close(); }
  function msg(t, ok) { const el = ov && ov.querySelector(".sacct-msg"); if (el) { el.textContent = t; el.className = "sacct-msg " + (ok ? "ok" : "err"); } }

  function render() {
    if (!ov) return;
    shown = viewKey();
    if (user) {
      const s = statusText();
      ov.innerHTML = `<div class="sacct-box" role="dialog" aria-modal="true" aria-label="Your account"><button class="sacct-x" aria-label="Close">&times;</button>
        <h2>Your account</h2><div class="sacct-who"><span class="sacct-av">${avatar()}</span><div><b>${esc(user.displayName || "Signed in")}</b><span>${esc(user.email || "")}</span></div></div>
        <div class="sacct-st">${esc(s)}</div>
        <p style="margin-top:12px">You stay signed in on every Stanley Studying site in this browser, and your questions, scores, marks and built papers follow you to any device you sign in on.</p>
        <div class="sacct-row"><button class="sacct-s" data-a="out">Sign out</button><button class="sacct-p" data-a="close">Done</button></div>
        <div class="sacct-msg"></div></div>`;
    } else if (view === "reset") {
      ov.innerHTML = `<div class="sacct-box" role="dialog" aria-modal="true" aria-label="Reset password"><button class="sacct-x" aria-label="Close">&times;</button>
        <h2>Reset your password</h2><p>We'll email you a link to choose a new one.</p>
        <label for="sacctE">Email</label><input id="sacctE" type="email" autocomplete="email">
        <div class="sacct-row"><button class="sacct-p" data-a="reset">Send reset email</button></div>
        <button class="sacct-link" data-a="back">Back to sign in</button><div class="sacct-msg"></div></div>`;
    } else {
      ov.innerHTML = `<div class="sacct-box" role="dialog" aria-modal="true" aria-label="Sign in"><button class="sacct-x" aria-label="Close">&times;</button>
        <h2>Stanley Studying account</h2><p>One account for every Stanley Studying site. Sign in and your progress follows you across sites and devices.</p>
        <button class="sacct-g" data-a="google">${GLOGO} Continue with Google</button>
        <div class="sacct-or">or with email</div>
        <label for="sacctE">Email</label><input id="sacctE" type="email" autocomplete="email">
        <label for="sacctP">Password</label><input id="sacctP" type="password" autocomplete="current-password">
        <div class="sacct-row"><button class="sacct-p" data-a="in">Sign in</button><button class="sacct-s" data-a="up">Create account</button></div>
        <button class="sacct-link" data-a="forgot">Forgot password?</button><div class="sacct-msg"></div></div>`;
    }
    ov.querySelector(".sacct-x").onclick = close;
    ov.querySelectorAll("[data-a]").forEach(b => b.onclick = () => act(b.dataset.a));
    const pw = ov.querySelector("#sacctP"); if (pw) pw.addEventListener("keydown", e => { if (e.key === "Enter") act("in"); });
  }

  async function act(a) {
    if (a === "close") return close();
    if (a === "forgot") { view = "reset"; return render(); }
    if (a === "back") { view = "in"; return render(); }
    const email = (ov.querySelector("#sacctE") || {}).value || "", pass = (ov.querySelector("#sacctP") || {}).value || "";
    try {
      const f = await load(), U = f.U;
      if (a === "google") { msg("Opening Google…", true); await U.signInWithPopup(f.auth, new U.GoogleAuthProvider()); }
      else if (a === "in") { msg("Signing in…", true); await U.signInWithEmailAndPassword(f.auth, email.trim(), pass); }
      else if (a === "up") { msg("Creating your account…", true); await U.createUserWithEmailAndPassword(f.auth, email.trim(), pass); }
      else if (a === "reset") { await U.sendPasswordResetEmail(f.auth, email.trim()); msg("Sent. Check your inbox (and spam) for the link.", true); return; }
      else if (a === "out") { await flush(); await U.signOut(f.auth); view = "in"; close(); toast("Signed out. Progress already on this device stays here."); return; }
    } catch (e) { msg(errText(e)); }
  }

  let toastEl = null;
  function toast(text, label, fn) {
    if (toastEl) toastEl.remove();
    toastEl = document.createElement("div"); toastEl.className = "sacct-toast"; toastEl.innerHTML = `<span>${esc(text)}</span>`;
    if (label) { const b = document.createElement("button"); b.textContent = label; b.onclick = fn; toastEl.appendChild(b); }
    document.body.appendChild(toastEl);
    const el = toastEl; setTimeout(() => { if (el === toastEl && !label) { el.remove(); toastEl = null; } }, 5000);
  }

  // ---- public API (the hub's account card and tests use it) --------------------------------------
  const api = {
    open, close, configured,
    state: () => ({ signedIn: !!user, uid: user && user.uid, email: user && user.email, name: user && user.displayName, status, ready, pending: pending.size, lastSync }),
    onChange: f => { listeners.add(f); return () => listeners.delete(f); },
    flush: () => flush(),
    ready: () => ready ? Promise.resolve(api.state()) : new Promise(r => { const off = api.onChange(s => { if (s.ready || !s.signedIn && !meta().uid) { off(); r(s); } }); }),
  };
  window.StanleyAccount = api;

  const start = () => { mount(); if (configured && meta().uid) load().catch(() => {}); };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start); else start();
})();
