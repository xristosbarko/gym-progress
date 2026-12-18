// Sync with the user's own Google Drive (hidden appDataFolder). No backend, no secrets:
// the user signs in with Google in the browser and we get a short-lived access token (~1 hour)
// that can ONLY touch files this app creates. The token is kept in memory only.
(function () {
  const CLIENT_ID = (window.GP_CONFIG && window.GP_CONFIG.GOOGLE_CLIENT_ID || '').trim();
  const SCOPE = 'https://www.googleapis.com/auth/drive.appdata';
  const FILE_NAME = 'gym-progress.json';
  const ENABLED_KEY = 'gp-sync-enabled';
  const DIRTY_KEY = 'gp-sync-dirty';
  const DRIVE = 'https://www.googleapis.com/drive/v3';
  const UPLOAD = 'https://www.googleapis.com/upload/drive/v3';

  let app = null;            // { getState(), applyMerged(state) } from index.html
  let tokenClient = null;
  let token = null, tokenExp = 0;
  let fileId = null;
  let running = null, again = false;
  let timer = null;
  let status = 'off';        // off | idle | syncing | ok | needs-auth | offline | error
  let lastSync = null;
  let pendingAuth = null;    // { resolve, reject } for the pending token request

  const enabled = () => localStorage.getItem(ENABLED_KEY) === '1';
  const dirty = () => localStorage.getItem(DIRTY_KEY) === '1';
  const tokenValid = () => token && Date.now() < tokenExp;

  class AuthError extends Error {}

  /* ---------- UI ---------- */
  function setStatus(s) { status = s; render(); }
  function render() {
    const btn = document.getElementById('syncBtn');
    const out = document.getElementById('syncOffBtn');
    if (!btn) return;
    if (!CLIENT_ID) { btn.classList.add('hidden'); out.classList.add('hidden'); return; }
    btn.classList.remove('hidden');
    out.classList.toggle('hidden', !enabled());
    const time = lastSync ? lastSync.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }) : '';
    const map = {
      off: ['☁', 'Sync', 'Connect Google Drive to sync between devices'],
      idle: ['☁', dirty() ? 'Sync •' : 'Sync', 'Tap to sync now'],
      syncing: ['⟳', 'Sync…', 'Syncing…'],
      ok: ['✓', time, 'Synced at ' + time + ' — tap to sync now'],
      'needs-auth': ['☁', 'Sync •', 'Session expired — tap to sync'],
      offline: ['⚠', 'Offline', 'No connection — will sync when back online'],
      error: ['⚠', 'Sync', 'Sync failed — tap to retry']
    };
    const [icon, label, title] = map[status] || map.off;
    btn.innerHTML = '';
    btn.append(icon + ' ');
    const span = document.createElement('span');
    span.textContent = label;
    btn.append(span);
    btn.title = title;
    btn.classList.toggle('syncing', status === 'syncing');
  }

  /* ---------- Google Identity Services ---------- */
  function loadGis() {
    return new Promise((resolve, reject) => {
      if (window.google && google.accounts && google.accounts.oauth2) return resolve();
      const s = document.createElement('script');
      s.src = 'https://accounts.google.com/gsi/client';
      s.async = true;
      s.onload = resolve;
      s.onerror = () => reject(new Error('Google sign-in failed to load'));
      document.head.appendChild(s);
    });
  }

  function initClient() {
    tokenClient = google.accounts.oauth2.initTokenClient({
      client_id: CLIENT_ID,
      scope: SCOPE,
      callback: r => {
        const p = pendingAuth; pendingAuth = null;
        if (!p) return;
        if (r.error || !google.accounts.oauth2.hasGrantedAllScopes(r, SCOPE)) {
          p.reject(new AuthError(r.error || 'Drive permission was not granted'));
        } else {
          token = r.access_token;
          tokenExp = Date.now() + (Number(r.expires_in) - 60) * 1000;
          p.resolve();
        }
      },
      error_callback: e => {
        const p = pendingAuth; pendingAuth = null;
        if (p) p.reject(new AuthError(e && e.type || 'auth error'));
      }
    });
  }

  // Opens the Google popup. Must be called from a user tap (otherwise the browser blocks it).
  function requestToken() {
    return new Promise((resolve, reject) => {
      if (!tokenClient) return reject(new Error('Google sign-in is still loading, try again'));
      pendingAuth = { resolve, reject };
      tokenClient.requestAccessToken({ prompt: enabled() ? '' : 'consent' });
    });
  }

  /* ---------- Drive REST ---------- */
  async function api(url, opts = {}) {
    const res = await fetch(url, { ...opts, headers: { Authorization: 'Bearer ' + token, ...(opts.headers || {}) } });
    if (res.status === 401 || res.status === 403 && /auth|scope|permission/i.test(await res.clone().text())) {
      token = null;
      throw new AuthError('token');
    }
    if (!res.ok) throw new Error('Drive ' + res.status);
    return res;
  }

  async function findFile() {
    const q = encodeURIComponent(`name='${FILE_NAME}' and trashed=false`);
    const res = await api(`${DRIVE}/files?spaces=appDataFolder&q=${q}&orderBy=createdTime&fields=files(id)&pageSize=10`);
    const { files } = await res.json();
    return files && files.length ? files[0].id : null;
  }

  async function readRemote() {
    if (!fileId) fileId = await findFile();
    if (!fileId) return { workouts: [] };
    const res = await api(`${DRIVE}/files/${fileId}?alt=media`);
    let data = null;
    try { data = JSON.parse(await res.text()); } catch (e) {}
    return GPMerge.sanitizeState(data) || { workouts: [] };
  }

  async function writeRemote(state) {
    const body = JSON.stringify(state);
    if (fileId) {
      await api(`${UPLOAD}/files/${fileId}?uploadType=media`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body
      });
      return;
    }
    const b = 'gp' + Math.random().toString(36).slice(2);
    const meta = JSON.stringify({ name: FILE_NAME, parents: ['appDataFolder'], mimeType: 'application/json' });
    const multipart =
      `--${b}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n` +
      `--${b}\r\nContent-Type: application/json\r\n\r\n${body}\r\n--${b}--`;
    const res = await api(`${UPLOAD}/files?uploadType=multipart&fields=id`, {
      method: 'POST', headers: { 'Content-Type': 'multipart/related; boundary=' + b }, body: multipart
    });
    fileId = (await res.json()).id;
  }

  /* ---------- Sync ---------- */
  async function doSync() {
    const remote = await readRemote();
    const merged = GPMerge.mergeStates(app.getState(), remote);
    app.applyMerged(merged); // merges again with the current state, so changes made meanwhile are not lost
    const finalState = app.getState();
    if (!fileId || !GPMerge.sameState(finalState, remote)) await writeRemote(finalState);
    localStorage.removeItem(DIRTY_KEY);
  }

  // interactive = true only when called from a user tap (allowed to open the Google popup)
  function syncNow(interactive = false) {
    if (!CLIENT_ID || !enabled() || !app) return Promise.resolve();
    if (running) { again = true; return running; }
    running = (async () => {
      try {
        if (!navigator.onLine) return setStatus('offline');
        if (!tokenValid()) {
          if (!interactive) return setStatus('needs-auth');
          setStatus('syncing');
          await requestToken();
        }
        do {
          again = false;
          setStatus('syncing');
          try {
            await doSync();
          } catch (e) {
            if (!(e instanceof AuthError) || !interactive) throw e;
            await requestToken(); // token expired or was revoked — request a new one and retry once
            await doSync();
          }
        } while (again);
        lastSync = new Date();
        setStatus('ok');
      } catch (e) {
        console.warn('[sync]', e);
        if (e instanceof AuthError) setStatus('needs-auth');
        else setStatus(navigator.onLine ? 'error' : 'offline');
        if (interactive) app.toast('⚠ Sync: ' + (e instanceof AuthError ? 'please sign in with Google again' : e.message));
      } finally {
        running = null;
      }
    })();
    return running;
  }

  // Called on every local change.
  function schedule() {
    if (!CLIENT_ID || !enabled()) return;
    localStorage.setItem(DIRTY_KEY, '1');
    if (running) { again = true; return; }
    clearTimeout(timer);
    timer = setTimeout(() => syncNow(false), 2000);
    if (status !== 'syncing') render();
  }

  async function connect() {
    const wasEnabled = enabled();
    try {
      await loadGis();
      if (!tokenClient) initClient();
      localStorage.setItem(ENABLED_KEY, '1');
      await syncNow(true);
      if (status === 'ok' && !wasEnabled) app.toast('☁ Connected to Google Drive');
      else if (!wasEnabled && !tokenValid()) { localStorage.removeItem(ENABLED_KEY); setStatus('off'); }
      render();
    } catch (e) {
      if (!wasEnabled) localStorage.removeItem(ENABLED_KEY);
      app.toast('⚠ ' + e.message);
      render();
    }
  }

  function disconnect() {
    if (!confirm('Disconnect Google Drive? Your data stays on this device and in Drive.')) return;
    if (token && window.google) google.accounts.oauth2.revoke(token, () => {});
    token = null; tokenExp = 0; fileId = null;
    localStorage.removeItem(ENABLED_KEY);
    localStorage.removeItem(DIRTY_KEY);
    lastSync = null;
    setStatus('off');
    app.toast('Disconnected from Google Drive');
  }

  function init(appApi) {
    app = appApi;
    if (!CLIENT_ID) return render();
    status = enabled() ? 'needs-auth' : 'off';
    render();
    document.getElementById('syncBtn').addEventListener('click', () => {
      if (!enabled() || !tokenClient) connect();
      else syncNow(true);
    });
    document.getElementById('syncOffBtn').addEventListener('click', disconnect);
    if (enabled()) loadGis().then(initClient).catch(() => setStatus('offline'));
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') syncNow(false); });
    window.addEventListener('online', () => syncNow(false));
    window.addEventListener('offline', () => { if (enabled()) setStatus('offline'); });
  }

  window.Sync = { init, schedule, syncNow };
})();
