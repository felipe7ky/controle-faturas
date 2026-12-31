/**
 * Private Google Drive Sync Module (Client-Side OAuth2 via Google Identity Services)
 * Scope: https://www.googleapis.com/auth/drive.file (accesses ONLY files created by this app!)
 * Stores a single private JSON file: "controle-faturas-dados.json" in the user's own Google Drive.
 */

const DriveSync = (() => {
  const SCOPE = "https://www.googleapis.com/auth/drive.file";
  const FILE_NAME = "controle-faturas-dados.json";
  const CFG_KEY = "controle_faturas_drive_cfg_v1";

  let tokenClient = null;
  let accessToken = null;
  let tokenExpiresAt = 0;
  let cachedFileId = null;
  let gisLoaded = false;

  function loadConfig() {
    const pre = (window.__APP_CONFIG__ && window.__APP_CONFIG__.googleClientId) || "";
    try {
      const raw = localStorage.getItem(CFG_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (!parsed.clientId && pre) parsed.clientId = pre;
        return parsed;
      }
    } catch {
      // ignore
    }
    return { clientId: pre, fileId: null, userEmail: "" };
  }

  function saveConfig(patch) {
    const cur = loadConfig();
    const next = { ...cur, ...patch };
    try {
      localStorage.setItem(CFG_KEY, JSON.stringify(next));
    } catch {
      // ignore
    }
    if (next.fileId) cachedFileId = next.fileId;
    return next;
  }

  function getClientId() {
    return (loadConfig().clientId || "").trim();
  }

  function isConnected() {
    return !!accessToken && Date.now() < tokenExpiresAt - 15000;
  }

  function ensureGisScript() {
    return new Promise((resolve, reject) => {
      if (window.google && window.google.accounts && window.google.accounts.oauth2) {
        gisLoaded = true;
        resolve();
        return;
      }
      if (gisLoaded) {
        resolve();
        return;
      }
      const existing = document.querySelector('script[src*="accounts.google.com/gsi/client"]');
      if (existing) {
        existing.addEventListener("load", () => { gisLoaded = true; resolve(); });
        existing.addEventListener("error", () => reject(new Error("Falha ao carregar Google Identity Services.")));
        return;
      }
      const s = document.createElement("script");
      s.src = "https://accounts.google.com/gsi/client";
      s.async = true;
      s.defer = true;
      s.onload = () => { gisLoaded = true; resolve(); };
      s.onerror = () => reject(new Error("Sem conexão para carregar login do Google."));
      document.head.appendChild(s);
    });
  }

  async function signIn({ interactive = true } = {}) {
    const clientId = getClientId();
    if (!clientId) {
      throw new Error("Client ID do Google não configurado.");
    }
    await ensureGisScript();

    return new Promise((resolve, reject) => {
      tokenClient = window.google.accounts.oauth2.initTokenClient({
        client_id: clientId,
        scope: SCOPE,
        callback: (resp) => {
          if (resp.error) {
            reject(new Error(resp.error_description || resp.error));
            return;
          }
          accessToken = resp.access_token;
          tokenExpiresAt = Date.now() + Number(resp.expires_in || 3600) * 1000;
          resolve(accessToken);
        },
        error_callback: (err) => {
          reject(new Error((err && err.message) || "Login cancelado ou bloqueado pelo navegador."));
        }
      });

      tokenClient.requestAccessToken({ prompt: interactive ? "consent" : "" });
    });
  }

  function signOut() {
    if (accessToken && window.google && window.google.accounts && window.google.accounts.oauth2) {
      try {
        window.google.accounts.oauth2.revoke(accessToken);
      } catch {
        // ignore
      }
    }
    accessToken = null;
    tokenExpiresAt = 0;
  }

  async function driveFetch(url, options = {}) {
    if (!isConnected()) {
      throw new Error("Sessão do Google Drive expirada. Clique em Reconectar.");
    }
    const headers = {
      Authorization: `Bearer ${accessToken}`,
      ...(options.headers || {})
    };
    const res = await fetch(url, { ...options, headers });
    if (res.status === 401) {
      accessToken = null;
      tokenExpiresAt = 0;
      throw new Error("Sessão do Google Drive expirada. Faça login novamente.");
    }
    if (!res.ok) {
      const txt = await res.text().catch(() => "");
      throw new Error(`Erro Google Drive (${res.status}): ${txt.slice(0, 180)}`);
    }
    return res;
  }

  async function findDataFile() {
    const cfg = loadConfig();
    const q = encodeURIComponent(`name='${FILE_NAME}' and trashed=false`);
    const url = `https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name,modifiedTime)&orderBy=modifiedTime desc&pageSize=5`;
    const res = await driveFetch(url);
    const json = await res.json();
    const files = json.files || [];
    if (files.length > 0) {
      cachedFileId = files[0].id;
      saveConfig({ fileId: cachedFileId });
      return files[0];
    }
    // Check if cached fileId still exists
    if (cfg.fileId) {
      try {
        const chk = await driveFetch(`https://www.googleapis.com/drive/v3/files/${cfg.fileId}?fields=id,name,modifiedTime,trashed`);
        const meta = await chk.json();
        if (meta && !meta.trashed) {
          cachedFileId = meta.id;
          return meta;
        }
      } catch {
        // ignore
      }
    }
    cachedFileId = null;
    return null;
  }

  async function downloadData() {
    const file = await findDataFile();
    if (!file) return { exists: false, data: null, file: null };
    const res = await driveFetch(`https://www.googleapis.com/drive/v3/files/${file.id}?alt=media`);
    const data = await res.json();
    return { exists: true, data, file };
  }

  async function uploadData(dbObj) {
    const payload = JSON.stringify(dbObj, null, 2);
    let fileId = cachedFileId;
    if (!fileId) {
      const existing = await findDataFile();
      if (existing) fileId = existing.id;
    }

    if (fileId) {
      // Update existing file content
      const url = `https://www.googleapis.com/upload/drive/v3/files/${fileId}?uploadType=media&fields=id,modifiedTime`;
      const res = await driveFetch(url, {
        method: "PATCH",
        headers: { "Content-Type": "application/json; charset=utf-8" },
        body: payload
      });
      const meta = await res.json();
      cachedFileId = meta.id;
      saveConfig({ fileId: meta.id });
      return meta;
    }

    // Create new file with multipart upload
    const boundary = "-------controlefaturas" + Date.now();
    const metadata = JSON.stringify({
      name: FILE_NAME,
      mimeType: "application/json",
      description: "Banco de dados privado do app Controle de Faturas (Nubank & Inter)"
    });

    const multipartBody =
      `--${boundary}\r\n` +
      `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
      `${metadata}\r\n` +
      `--${boundary}\r\n` +
      `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
      `${payload}\r\n` +
      `--${boundary}--`;

    const url = `https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,modifiedTime`;
    const res = await driveFetch(url, {
      method: "POST",
      headers: { "Content-Type": `multipart/related; boundary=${boundary}` },
      body: multipartBody
    });
    const meta = await res.json();
    cachedFileId = meta.id;
    saveConfig({ fileId: meta.id });
    return meta;
  }

  return {
    FILE_NAME,
    loadConfig,
    saveConfig,
    getClientId,
    isConnected,
    signIn,
    signOut,
    findDataFile,
    downloadData,
    uploadData
  };
})();
