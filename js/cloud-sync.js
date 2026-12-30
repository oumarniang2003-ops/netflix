/**
 * cloud-sync.js – Authenticated Firebase synchronization and one-time transfer.
 */

const CloudSync = (() => {
  const SESSION_KEY = 'sm_firebase_session';
  const AUTH_API = 'https://identitytoolkit.googleapis.com/v1';
  const TOKEN_API = 'https://securetoken.googleapis.com/v1';

  let _listenerInterval = null;
  let _pushTimer = null;
  let _pushInFlight = false;
  let _applyingCloudData = false;
  let _cloudReady = false;
  let _localChangeVersion = 0;
  let _lastCloudSnapshot = null;
  let _lastSyncError = '';

  function getFirebaseConfig() {
    return window.SUBMANAGER_FIREBASE_CONFIG || {};
  }

  function isConfigured() {
    const config = getFirebaseConfig();
    return Boolean(
      config.apiKey &&
      config.databaseURL &&
      config.allowedEmail &&
      config.databaseURL.startsWith('https://')
    );
  }

  function getSession() {
    try {
      return JSON.parse(localStorage.getItem(SESSION_KEY));
    } catch {
      return null;
    }
  }

  function saveSession(session) {
    localStorage.setItem(SESSION_KEY, JSON.stringify(session));
  }

  function clearSession() {
    localStorage.removeItem(SESSION_KEY);
  }

  async function responseData(response) {
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(data.error?.message || `HTTP ${response.status}`);
    }
    return data;
  }

  async function refreshSession(session) {
    const config = getFirebaseConfig();
    const response = await fetch(`${TOKEN_API}/token?key=${encodeURIComponent(config.apiKey)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: session.refreshToken,
      }),
    });
    const data = await responseData(response);
    const updatedSession = {
      ...session,
      idToken: data.id_token,
      refreshToken: data.refresh_token,
      expiresAt: Date.now() + Number(data.expires_in) * 1000,
    };
    saveSession(updatedSession);
    return updatedSession;
  }

  async function getValidSession() {
    const config = getFirebaseConfig();
    let session = getSession();
    if (!isConfigured() || !session) return null;
    if (session.email.toLowerCase() !== config.allowedEmail.toLowerCase()) {
      clearSession();
      return null;
    }
    if (session.expiresAt < Date.now() + 60000) {
      session = await refreshSession(session);
    }
    return session;
  }

  async function signInToCloud() {
    if (!isConfigured()) {
      throw new Error('Configurez apiKey, databaseURL et allowedEmail dans js/firebase-config.js.');
    }

    const config = getFirebaseConfig();
    const email = Utils.el('cloud-email')?.value.trim() || '';
    const password = Utils.el('cloud-password')?.value || '';
    if (!email || !password) throw new Error('Saisissez votre e-mail et votre mot de passe Firebase.');
    if (email.toLowerCase() !== config.allowedEmail.toLowerCase()) {
      throw new Error('Cet e-mail ne correspond pas à l’adresse autorisée dans la configuration.');
    }

    const response = await fetch(`${AUTH_API}/accounts:signInWithPassword?key=${encodeURIComponent(config.apiKey)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password, returnSecureToken: true }),
    });
    const data = await responseData(response);
    const lookupResponse = await fetch(`${AUTH_API}/accounts:lookup?key=${encodeURIComponent(config.apiKey)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ idToken: data.idToken }),
    });
    const account = await responseData(lookupResponse);
    if (!account.users?.[0]?.emailVerified) {
      throw new Error('Vérifiez votre adresse e-mail Firebase avant de vous connecter.');
    }

    saveSession({
      email: data.email,
      idToken: data.idToken,
      refreshToken: data.refreshToken,
      expiresAt: Date.now() + Number(data.expiresIn) * 1000,
    });
    Utils.el('cloud-password').value = '';
    updateCloudStatusBadge();

    const synced = await pullFromCloud(true);
    startCloudListener();
    if (synced) {
      UI.toast('Connexion Firebase active : synchronisation automatique démarrée.', 'success');
    } else {
      UI.toast('Connecté à Firebase, mais la synchronisation a échoué. Vérifiez les règles de la base.', 'error');
    }
  }

  async function updateAdminUsername(username) {
    if (!_cloudReady || !getSession()) {
      throw new Error('Connecte-toi au Cloud sur cet appareil avant de modifier le nom administrateur.');
    }
    if (!username.trim()) throw new Error('Saisis un nom administrateur.');
    DB.auth.update(username.trim());
    if (typeof Auth !== 'undefined') Auth.refreshProfile();
    clearTimeout(_pushTimer);
    const saved = await pushToCloud();
    if (!saved) throw new Error('Le nom a été modifié ici, mais sa synchronisation Cloud a échoué.');
  }

  function signOutFromCloud() {
    clearSession();
    _cloudReady = false;
    _lastCloudSnapshot = null;
    if (_listenerInterval) clearInterval(_listenerInterval);
    if (_pushTimer) clearTimeout(_pushTimer);
    updateCloudStatusBadge();
    UI.toast('Déconnecté du Cloud. Les données restent enregistrées sur cet appareil.', 'info');
  }

  function databaseUrl() {
    return `${getFirebaseConfig().databaseURL.replace(/\/+$/, '')}/submanager-data.json`;
  }

  async function authenticatedFetch(options = {}) {
    let session = await getValidSession();
    if (!session) throw new Error('Connectez-vous à Firebase sur cet appareil.');

    const request = async token => {
      const requestUrl = new URL(databaseUrl());
      requestUrl.searchParams.set('auth', token);
      return fetch(requestUrl, options);
    };

    let response = await request(session.idToken);
    if (response.status === 401) {
      session = await refreshSession(session);
      response = await request(session.idToken);
    }
    return response;
  }

  function schedulePush() {
    if (!_cloudReady || !getSession()) return;
    clearTimeout(_pushTimer);
    _pushTimer = setTimeout(() => pushToCloud(), 500);
  }

  function notifyLocalChange() {
    if (_applyingCloudData) return;
    _localChangeVersion += 1;
    schedulePush();
  }

  async function pushToCloud() {
    if (!_cloudReady || _pushInFlight) return false;

    const changeVersion = _localChangeVersion;
    const payload = DB.exportAll();
    _pushInFlight = true;
    try {
      const response = await authenticatedFetch({
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      await responseData(response);
      _lastCloudSnapshot = JSON.stringify(payload);
      _lastSyncError = '';
      updateCloudStatusBadge(true);
      return true;
    } catch (error) {
      _lastSyncError = error.message;
      console.warn('[CloudSync] Envoi Cloud échoué :', error);
      updateCloudStatusBadge(false);
      return false;
    } finally {
      _pushInFlight = false;
      if (changeVersion !== _localChangeVersion) schedulePush();
    }
  }

  async function pullFromCloud(silent = false) {
    if (_pushInFlight) return false;

    const changeVersion = _localChangeVersion;
    try {
      const response = await authenticatedFetch();
      const data = await responseData(response);
      if (!data) {
        _cloudReady = true;
        const saved = await pushToCloud();
        return saved;
      }
      if (!data.clients) throw new Error('La base Firebase contient des données au format invalide.');
      if (changeVersion !== _localChangeVersion) {
        _cloudReady = true;
        schedulePush();
        return false;
      }

      const snapshot = JSON.stringify(data);
      if (snapshot !== _lastCloudSnapshot) {
        _applyingCloudData = true;
        try {
          DB.importAll(data);
        } finally {
          _applyingCloudData = false;
        }
        _lastCloudSnapshot = snapshot;
        if (typeof Auth !== 'undefined') Auth.refreshProfile();
        const activePage = document.querySelector('.nav-item.active')?.dataset?.page || 'dashboard';
        if (typeof App !== 'undefined' && App.renderPage) App.renderPage(activePage);
        if (!silent) UI.toast(`Cloud synchronisé (${data.clients.length} clients)`, 'success');
      }
      _cloudReady = true;
      _lastSyncError = '';
      updateCloudStatusBadge(true);
      return true;
    } catch (error) {
      _lastSyncError = error.message;
      console.warn('[CloudSync] Récupération Cloud échouée :', error);
      updateCloudStatusBadge(false);
      return false;
    }
  }

  function startCloudListener() {
    if (_listenerInterval) clearInterval(_listenerInterval);
    _listenerInterval = setInterval(() => pullFromCloud(true), 8000);
  }

  function updateCloudStatusBadge(isConnected = false) {
    const config = getFirebaseConfig();
    const session = getSession();
    const ready = isConfigured() && Boolean(session);
    const label = !isConfigured()
      ? 'Cloud à configurer'
      : !session
        ? 'Cloud déconnecté'
        : isConnected
          ? 'Cloud synchronisé'
          : _lastSyncError
            ? 'Erreur Cloud'
            : 'Connexion Cloud…';

    const badge = Utils.el('cloud-status-indicator');
    if (badge) {
      badge.textContent = label;
      badge.style.color = isConnected ? '#10b981' : '#fbbf24';
    }

    const navBtn = Utils.el('open-sync-btn');
    if (navBtn) {
      navBtn.querySelector('.sync-btn-text').textContent = isConnected
        ? '☁️ Synchronisé'
        : '☁️ Synchronisation';
      navBtn.title = isConnected
        ? `Données synchronisées avec ${session?.email || config.allowedEmail}`
        : label;
    }

    const emailInput = Utils.el('cloud-email');
    if (emailInput && session) emailInput.value = session.email;
  }

  function encodeSyncData(data) {
    const json = JSON.stringify(data);
    return btoa(encodeURIComponent(json).replace(/%([0-9A-F]{2})/g, (_, hex) => String.fromCharCode(`0x${hex}`)));
  }

  function decodeSyncData(base64) {
    const json = decodeURIComponent(Array.prototype.map.call(atob(base64), char =>
      `%${('00' + char.charCodeAt(0).toString(16)).slice(-2)}`
    ).join(''));
    return JSON.parse(json);
  }

  function checkUrlSync() {
    const hash = window.location.hash;
    if (!hash || !hash.includes('sync=')) return false;

    try {
      const params = new URLSearchParams(hash.replace(/^#/, ''));
      const rawData = params.get('sync');
      if (!rawData) return false;
      const data = decodeSyncData(rawData);
      if (!data || (!data.clients && !data.subscriptions)) return false;

      DB.importAll(data);
      if (window.history?.replaceState) {
        window.history.replaceState(null, '', window.location.pathname + window.location.search);
      }
      UI.toast(`Transfert ponctuel importé : ${(data.clients || []).length} client(s).`, 'success', 6000);
      return true;
    } catch (error) {
      console.error('[CloudSync] Erreur de transfert :', error);
      UI.toast('Erreur lors de l’importation du lien de transfert.', 'error');
      return false;
    }
  }

  function getMagicSyncUrl() {
    const encoded = encodeSyncData(DB.exportAll());
    return `${window.location.origin}${window.location.pathname}#sync=${encoded}`;
  }

  function openSyncModal() {
    const info = Utils.el('sync-summary-info');
    if (info) {
      info.textContent = `${DB.clients.getAll().length} client(s), ${DB.subscriptions.getAll().length} compte(s). Le Cloud synchronise automatiquement après connexion.`;
    }

    const syncUrl = getMagicSyncUrl();
    const waBtn = Utils.el('sync-wa-send-btn');
    if (waBtn) {
      waBtn.href = `https://wa.me/?text=${encodeURIComponent(`Transfert ponctuel SubManager :\\n\\n${syncUrl}`)}`;
    }
    const qrImg = Utils.el('sync-qr-code-img');
    if (qrImg) {
      qrImg.src = `https://api.qrserver.com/v1/create-qr-code/?size=220x220&data=${encodeURIComponent(syncUrl)}`;
    }

    updateCloudStatusBadge();
    UI.openModal('sync-modal');
  }

  function copyMagicSyncLink() {
    Utils.copyToClipboard(getMagicSyncUrl(), 'Lien de transfert ponctuel copié.');
  }

  async function init() {
    checkUrlSync();
    DB.setChangeHandler(notifyLocalChange);

    const openBtn = Utils.el('open-sync-btn');
    if (openBtn) openBtn.addEventListener('click', openSyncModal);
    const copyBtn = Utils.el('sync-copy-link-btn');
    if (copyBtn) copyBtn.addEventListener('click', copyMagicSyncLink);
    const loginBtn = Utils.el('cloud-login-btn');
    if (loginBtn) {
      loginBtn.addEventListener('click', async () => {
        try {
          await signInToCloud();
        } catch (error) {
          UI.toast(`Connexion Firebase impossible : ${error.message}`, 'error', 6000);
        }
      });
    }
    const logoutBtn = Utils.el('cloud-logout-btn');
    if (logoutBtn) logoutBtn.addEventListener('click', signOutFromCloud);

    updateCloudStatusBadge();
    if (!isConfigured() || !getSession()) return;

    try {
      await getValidSession();
      await pullFromCloud(true);
      startCloudListener();
    } catch (error) {
      clearSession();
      _lastSyncError = error.message;
      console.warn('[CloudSync] Session Firebase expirée :', error);
      updateCloudStatusBadge(false);
    }
  }

  return {
    init,
    openSyncModal,
    copyMagicSyncLink,
    notifyLocalChange,
    pushToCloud,
    pullFromCloud,
    updateAdminUsername,
    getMagicSyncUrl,
  };
})();
