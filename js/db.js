/**
 * db.js – Local Database Layer
 * Provides CRUD operations over localStorage with a clean API.
 */

const DB = (() => {
  const KEYS = {
    clients:       'sm_clients',
    subscriptions: 'sm_subscriptions',
    payments:      'sm_payments',
    services:      'sm_services',
    alerts:        'sm_alerts',
    activity_logs: 'sm_activity_logs',
    auth:          'sm_auth',
    settings:      'sm_settings',
    netflix_codes: 'sm_netflix_codes',
  };
  let _changeHandler = null;

  // --- Generic helpers ---
  function _get(key) {
    try { return JSON.parse(localStorage.getItem(key)) || []; }
    catch { return []; }
  }
  function _set(key, data) {
    localStorage.setItem(key, JSON.stringify(data));
    if (_changeHandler) _changeHandler();
  }
  function _getOne(key) {
    try { return JSON.parse(localStorage.getItem(key)) || {}; }
    catch { return {}; }
  }

  // --- ID Generator ---
  function generateId(prefix = '') {
    return prefix + Date.now().toString(36).toUpperCase() + Math.random().toString(36).slice(2,5).toUpperCase();
  }

  // =================== CLIENTS ===================
  const clients = {
    getAll() { return _get(KEYS.clients); },
    getById(id) { return this.getAll().find(c => c.id === id) || null; },
    add(data) {
      const all = this.getAll();
      const count = all.length + 1;
      const item = {
        id: 'CLI-' + String(count).padStart(4, '0') + '-' + Date.now().toString(36).toUpperCase().slice(-3),
        ...data,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      all.push(item);
      _set(KEYS.clients, all);
      return item;
    },
    update(id, data) {
      const all = this.getAll();
      const idx = all.findIndex(c => c.id === id);
      if (idx === -1) return null;
      all[idx] = { ...all[idx], ...data, updatedAt: new Date().toISOString() };
      _set(KEYS.clients, all);
      return all[idx];
    },
    delete(id) {
      const all = this.getAll().filter(c => c.id !== id);
      _set(KEYS.clients, all);
    },
    search(query) {
      const q = query.toLowerCase();
      return this.getAll().filter(c =>
        c.id.toLowerCase().includes(q) ||
        (c.name || '').toLowerCase().includes(q) ||
        (c.whatsapp || '').toLowerCase().includes(q) ||
        (c.service || '').toLowerCase().includes(q) ||
        (c.status || '').toLowerCase().includes(q)
      );
    },
  };

  // =================== SUBSCRIPTIONS ===================
  const subscriptions = {
    getAll() { return _get(KEYS.subscriptions); },
    getById(id) { return this.getAll().find(s => s.id === id) || null; },
    add(data) {
      const all = this.getAll();
      const item = {
        id: generateId('SUB-'),
        ...data,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      all.push(item);
      _set(KEYS.subscriptions, all);
      return item;
    },
    update(id, data) {
      const all = this.getAll();
      const idx = all.findIndex(s => s.id === id);
      if (idx === -1) return null;
      all[idx] = { ...all[idx], ...data, updatedAt: new Date().toISOString() };
      _set(KEYS.subscriptions, all);
      return all[idx];
    },
    delete(id) {
      _set(KEYS.subscriptions, this.getAll().filter(s => s.id !== id));
    },
    // Compute used slots for a given subscriptionId from clients
    getUsedSlots(subscriptionId) {
      return DB.clients.getAll().filter(c =>
        c.subscriptionId === subscriptionId && c.status !== 'expired'
      ).length;
    },
    getClientsForSub(subscriptionId) {
      return DB.clients.getAll().filter(c => c.subscriptionId === subscriptionId);
    },
    getAvailableSlots(subscriptionId) {
      const sub = this.getById(subscriptionId);
      if (!sub) return 0;
      return Math.max(0, (Number(sub.slots) || 0) - this.getUsedSlots(subscriptionId));
    },
  };

  // =================== PAYMENTS ===================
  const payments = {
    getAll() { return _get(KEYS.payments); },
    getById(id) { return this.getAll().find(p => p.id === id) || null; },
    add(data) {
      const all = this.getAll();
      const item = {
        id: generateId('PAY-'),
        reference: data.reference || ('PAY-' + new Date().getFullYear() + '-' + String(all.length + 1).padStart(4,'0')),
        ...data,
        createdAt: new Date().toISOString(),
      };
      all.push(item);
      _set(KEYS.payments, all);
      return item;
    },
    update(id, data) {
      const all = this.getAll();
      const idx = all.findIndex(p => p.id === id);
      if (idx === -1) return null;
      all[idx] = { ...all[idx], ...data };
      _set(KEYS.payments, all);
      return all[idx];
    },
    delete(id) {
      _set(KEYS.payments, this.getAll().filter(p => p.id !== id));
    },
    getByClient(clientId) {
      return this.getAll().filter(p => p.clientId === clientId);
    },
    getTotalRevenue() {
      return this.getAll().reduce((sum, p) => sum + (Number(p.amount) || 0), 0);
    },
  };

  // =================== SERVICES ===================
  const services = {
    getAll() { return _get(KEYS.services); },
    getById(id) { return this.getAll().find(s => s.id === id) || null; },
    getByName(name) { return this.getAll().find(s => s.name.toLowerCase() === name.toLowerCase()) || null; },
    add(data) {
      const all = this.getAll();
      const item = {
        id: generateId('SVC-'),
        ...data,
        createdAt: new Date().toISOString(),
      };
      all.push(item);
      _set(KEYS.services, all);
      return item;
    },
    update(id, data) {
      const all = this.getAll();
      const idx = all.findIndex(s => s.id === id);
      if (idx === -1) return null;
      all[idx] = { ...all[idx], ...data };
      _set(KEYS.services, all);
      return all[idx];
    },
    delete(id) {
      _set(KEYS.services, this.getAll().filter(s => s.id !== id));
    },
  };

  // =================== ACTIVITY LOGS ===================
  const activityLogs = {
    getAll() { return _get(KEYS.activity_logs); },
    add(type, description, meta = {}) {
      const all = this.getAll();
      const item = {
        id: generateId('LOG-'),
        type,
        description,
        meta,
        timestamp: new Date().toISOString(),
      };
      all.unshift(item); // newest first
      if (all.length > 500) all.splice(500); // cap logs
      _set(KEYS.activity_logs, all);
      return item;
    },
    clear() { _set(KEYS.activity_logs, []); },
    filterByType(type) {
      return type ? this.getAll().filter(l => l.type === type) : this.getAll();
    },
  };

  // =================== NETFLIX CODES (AUTOMATION) ===================
  const netflixCodes = {
    getAll() { return _get(KEYS.netflix_codes); },
    getById(id) { return this.getAll().find(c => c.id === id) || null; },
    add(data) {
      const all = this.getAll();
      const now = new Date();
      const expiresAt = data.expiresAt || new Date(now.getTime() + 15 * 60 * 1000).toISOString();
      const item = {
        id: generateId('NFC-'),
        code: String(data.code).trim(),
        email: data.email || '',
        subscriptionId: data.subscriptionId || '',
        clientId: data.clientId || '',
        clientName: data.clientName || 'Tous les profils',
        householdLink: data.householdLink || '',
        source: data.source || 'Email automatique',
        receivedAt: now.toISOString(),
        expiresAt: expiresAt,
        status: 'active',
      };
      all.unshift(item);
      if (all.length > 50) all.splice(50);
      _set(KEYS.netflix_codes, all);
      activityLogs.add('netflix_code', `Code temporaire Netflix ${item.code} reçu pour ${item.email}`);
      return item;
    },
    getLatest(emailOrSubId) {
      const all = this.getAll();
      if (!all.length) return null;
      if (!emailOrSubId) return all[0];
      return all.find(c => c.email === emailOrSubId || c.subscriptionId === emailOrSubId) || null;
    },
    delete(id) {
      const all = this.getAll().filter(c => c.id !== id);
      _set(KEYS.netflix_codes, all);
    },
    clear() {
      _set(KEYS.netflix_codes, []);
    }
  };

  // =================== AUTH ===================
  const auth = {
    _data() { return _getOne(KEYS.auth); },
    init() {
      const data = this._data();
      const username = data.username || 'admin';
      if (!data.username || data.password) {
        localStorage.setItem(KEYS.auth, JSON.stringify({ username }));
      }
    },
    update(username) { settings.set({ adminUsername: username }); },
    getUsername() {
      return settings.get().adminUsername || this._data().username || 'admin';
    },
  };

  // =================== SETTINGS ===================
  const settings = {
    get() { return _getOne(KEYS.settings); },
    set(data) { _set(KEYS.settings, { ...this.get(), ...data }); },
  };

  // =================== DEFAULT SERVICES ===================
  function seed() {
    if (services.getAll().length === 0) {
      services.add({ name: 'Netflix', color: '#e50914', defaultPrice: 2500 });
      services.add({ name: 'Spotify', color: '#1db954', defaultPrice: 1500 });
      services.add({ name: 'YouTube Premium', color: '#ff0000', defaultPrice: 1500 });
      services.add({ name: 'Disney+', color: '#113ccf', defaultPrice: 2000 });
      services.add({ name: 'Amazon Prime', color: '#00a8e1', defaultPrice: 1500 });
    }
  }

  // =================== EXPORT / IMPORT ===================
  function exportAll() {
    return {
      clients:       clients.getAll(),
      subscriptions: subscriptions.getAll(),
      payments:      payments.getAll(),
      services:      services.getAll(),
      activityLogs:  activityLogs.getAll(),
      netflixCodes:  netflixCodes ? netflixCodes.getAll() : [],
      settings:      settings.get(),
      exportedAt:    new Date().toISOString(),
      version:       '1.0',
    };
  }

  function importAll(data) {
    if (data.clients)       _set(KEYS.clients, data.clients);
    if (data.subscriptions) _set(KEYS.subscriptions, data.subscriptions);
    if (data.payments)      _set(KEYS.payments, data.payments);
    if (data.services)      _set(KEYS.services, data.services);
    if (data.activityLogs)  _set(KEYS.activity_logs, data.activityLogs);
    if (data.netflixCodes)  _set(KEYS.netflix_codes, data.netflixCodes);
    if (data.settings)      _set(KEYS.settings, data.settings);
  }

  function setChangeHandler(handler) {
    _changeHandler = handler;
  }

  // Initialize
  auth.init();
  seed();

  return { clients, subscriptions, payments, services, activityLogs, auth, settings, netflixCodes, exportAll, importAll, setChangeHandler };
})();
