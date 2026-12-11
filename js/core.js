// Núcleo compartido: utilidades, criptografía, almacenamiento local y backend.
(function () {
  "use strict";
  const CFG = window.ACCESO_CONFIG;
  const enc = new TextEncoder();
  const dec = new TextDecoder();
  const subtle = crypto.subtle;

  // ---------------------------------------------------------------- utilidades
  const b64u = {
    de(bytes) {
      const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
      let s = "";
      for (let i = 0; i < u8.length; i++) s += String.fromCharCode(u8[i]);
      return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    },
    a(str) {
      str = str.replace(/-/g, "+").replace(/_/g, "/");
      while (str.length % 4) str += "=";
      const s = atob(str);
      const u8 = new Uint8Array(s.length);
      for (let i = 0; i < s.length; i++) u8[i] = s.charCodeAt(i);
      return u8;
    },
  };
  const ahora = () => Math.floor(Date.now() / 1000);
  const $ = (sel, raiz = document) => raiz.querySelector(sel);
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  // ------------------------------------------------------------ IndexedDB (kv)
  const DB_NOMBRE = "acceso-db";
  function abrirDB() {
    return new Promise((ok, mal) => {
      const r = indexedDB.open(DB_NOMBRE, 1);
      r.onupgradeneeded = () => r.result.createObjectStore("kv");
      r.onsuccess = () => ok(r.result);
      r.onerror = () => mal(r.error);
    });
  }
  const kv = {
    async get(k) {
      const db = await abrirDB();
      return new Promise((ok, mal) => {
        const r = db.transaction("kv").objectStore("kv").get(k);
        r.onsuccess = () => ok(r.result);
        r.onerror = () => mal(r.error);
      });
    },
    async set(k, v) {
      const db = await abrirDB();
      return new Promise((ok, mal) => {
        const t = db.transaction("kv", "readwrite");
        t.objectStore("kv").put(v, k);
        t.oncomplete = () => ok();
        t.onerror = () => mal(t.error);
      });
    },
    async del(k) {
      const db = await abrirDB();
      return new Promise((ok, mal) => {
        const t = db.transaction("kv", "readwrite");
        t.objectStore("kv").delete(k);
        t.oncomplete = () => ok();
        t.onerror = () => mal(t.error);
      });
    },
  };

  // ------------------------------------------------------------ criptografía
  const ECDSA = { name: "ECDSA", namedCurve: "P-256" };
  const FIRMA = { name: "ECDSA", hash: "SHA-256" };
  const ECDH = { name: "ECDH", namedCurve: "P-256" };

  const cripto = {
    // Claves del usuario: la privada NO es exportable (queda atada al dispositivo).
    nuevaClaveDispositivo: () => subtle.generateKey(ECDSA, false, ["sign", "verify"]),
    // Claves del administrador: exportables para poder hacer respaldo cifrado.
    nuevaClaveFirmaAdmin: () => subtle.generateKey(ECDSA, true, ["sign", "verify"]),
    nuevaClaveEcdhAdmin: () => subtle.generateKey(ECDH, true, ["deriveKey"]),
    nuevaClaveLista: () => subtle.generateKey({ name: "AES-GCM", length: 256 }, true, ["encrypt", "decrypt"]),

    async pubRaw(clave) {
      return b64u.de(await subtle.exportKey("raw", clave));
    },
    importarPubFirma: (raw) => subtle.importKey("raw", b64u.a(raw), ECDSA, false, ["verify"]),
    importarPubEcdh: (raw) => subtle.importKey("raw", b64u.a(raw), ECDH, false, []),
    importarClaveLista: (raw) => subtle.importKey("raw", b64u.a(raw), { name: "AES-GCM" }, true, ["encrypt", "decrypt"]),

    async uidDe(pubRaw) {
      const h = new Uint8Array(await subtle.digest("SHA-256", b64u.a(pubRaw)));
      return b64u.de(h.slice(0, 12)); // 16 caracteres
    },
    async firmar(privada, texto) {
      return new Uint8Array(await subtle.sign(FIRMA, privada, typeof texto === "string" ? enc.encode(texto) : texto));
    },
    async verificar(pub, firma, texto) {
      try {
        return await subtle.verify(FIRMA, pub, firma, typeof texto === "string" ? enc.encode(texto) : texto);
      } catch (e) {
        return false;
      }
    },
    async cifrarAES(clave, texto) {
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const ct = await subtle.encrypt({ name: "AES-GCM", iv }, clave, enc.encode(texto));
      return JSON.stringify({ iv: b64u.de(iv), ct: b64u.de(ct) });
    },
    async descifrarAES(clave, sobre) {
      const o = JSON.parse(sobre);
      const pt = await subtle.decrypt({ name: "AES-GCM", iv: b64u.a(o.iv) }, clave, b64u.a(o.ct));
      return dec.decode(pt);
    },
    // Cifrado para el administrador (ECIES: ECDH efímero + AES-GCM)
    async cifrarParaAdmin(adminEcdhPubRaw, texto) {
      const adminPub = await cripto.importarPubEcdh(adminEcdhPubRaw);
      const efimera = await subtle.generateKey(ECDH, true, ["deriveKey"]);
      const aes = await subtle.deriveKey({ name: "ECDH", public: adminPub }, efimera.privateKey, { name: "AES-GCM", length: 256 }, false, ["encrypt"]);
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const ct = await subtle.encrypt({ name: "AES-GCM", iv }, aes, enc.encode(texto));
      return JSON.stringify({ epk: await cripto.pubRaw(efimera.publicKey), iv: b64u.de(iv), ct: b64u.de(ct) });
    },
    async descifrarComoAdmin(adminEcdhPriv, sobre) {
      const o = JSON.parse(sobre);
      const epk = await cripto.importarPubEcdh(o.epk);
      const aes = await subtle.deriveKey({ name: "ECDH", public: epk }, adminEcdhPriv, { name: "AES-GCM", length: 256 }, false, ["decrypt"]);
      const pt = await subtle.decrypt({ name: "AES-GCM", iv: b64u.a(o.iv) }, aes, b64u.a(o.ct));
      return dec.decode(pt);
    },
    // Respaldo protegido con contraseña (PBKDF2 + AES-GCM)
    async cifrarConClave(password, texto) {
      const sal = crypto.getRandomValues(new Uint8Array(16));
      const base = await subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveKey"]);
      const aes = await subtle.deriveKey({ name: "PBKDF2", salt: sal, iterations: 250000, hash: "SHA-256" }, base, { name: "AES-GCM", length: 256 }, false, ["encrypt"]);
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const ct = await subtle.encrypt({ name: "AES-GCM", iv }, aes, enc.encode(texto));
      return JSON.stringify({ tipo: "respaldo-acceso", v: 1, sal: b64u.de(sal), iv: b64u.de(iv), ct: b64u.de(ct) });
    },
    async descifrarConClave(password, sobre) {
      const o = JSON.parse(sobre);
      const base = await subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveKey"]);
      const aes = await subtle.deriveKey({ name: "PBKDF2", salt: b64u.a(o.sal), iterations: 250000, hash: "SHA-256" }, base, { name: "AES-GCM", length: 256 }, false, ["decrypt"]);
      return dec.decode(await subtle.decrypt({ name: "AES-GCM", iv: b64u.a(o.iv) }, aes, b64u.a(o.ct)));
    },
  };

  // ------------------------------------------------- QR de acceso (puerta)
  // Formato: "AC1." + base64url( uid[12] | ts[4] | firma[64] )
  const MENSAJE_ACCESO = (uid, ts) => `ACCESO|${uid}|${ts}`;
  const qrAcceso = {
    async crear(privada, uid, ts) {
      const firma = await cripto.firmar(privada, MENSAJE_ACCESO(uid, ts));
      const buf = new Uint8Array(12 + 4 + 64);
      buf.set(b64u.a(uid), 0);
      new DataView(buf.buffer).setUint32(12, ts);
      buf.set(firma, 16);
      return "AC1." + b64u.de(buf);
    },
    leer(texto) {
      if (typeof texto !== "string" || !texto.startsWith("AC1.")) return null;
      try {
        const buf = b64u.a(texto.slice(4));
        if (buf.length !== 80) return null;
        return {
          uid: b64u.de(buf.slice(0, 12)),
          ts: new DataView(buf.buffer).getUint32(12),
          firma: buf.slice(16),
        };
      } catch (e) {
        return null;
      }
    },
    mensaje: MENSAJE_ACCESO,
  };

  // ----------------------------------------------------------------- backend
  const modoPrueba = !CFG.SUPABASE_URL || !CFG.SUPABASE_ANON_KEY;

  // --- Modo prueba: todo en localStorage de este navegador
  const demo = {
    _l(k, def) {
      try { return JSON.parse(localStorage.getItem("demo_" + k)) ?? def; } catch (e) { return def; }
    },
    _g(k, v) { localStorage.setItem("demo_" + k, JSON.stringify(v)); },
    async sesion() { return { email: "admin@prueba" }; },
    async login() { return { email: "admin@prueba" }; },
    async logout() {},
    async getConfig() { return demo._l("config", null); },
    async setConfig(c) { demo._g("config", c); },
    async insertSolicitud(s) {
      const l = demo._l("solicitudes", []).filter((x) => x.uid !== s.uid);
      l.push({ ...s, id: crypto.randomUUID(), creado: new Date().toISOString() });
      demo._g("solicitudes", l);
    },
    async listSolicitudes() { return demo._l("solicitudes", []); },
    async deleteSolicitud(id) { demo._g("solicitudes", demo._l("solicitudes", []).filter((x) => x.id !== id)); },
    async getEstado(uid) { return demo._l("estados", {})[uid] || null; },
    async setEstado(e) { const m = demo._l("estados", {}); m[e.uid] = e; demo._g("estados", m); },
    async getLista() { return demo._l("lista", null); },
    async setLista(l) { demo._g("lista", l); },
    async actualizarLista(l, vAnterior) {
      const actual = demo._l("lista", null);
      if (!actual || actual.version !== vAnterior) return false;
      demo._g("lista", { ...actual, ...l });
      return true;
    },
    async miRol() { return demo._l("rol", "admin"); },
    async getClaves() { return demo._l("claves", null); },
    async setClaves(datos) { demo._g("claves", datos); },
    async listAprobadores() { return demo._l("aprobadores", []).map((email) => ({ email })); },
    async addAprobador(email) { demo._g("aprobadores", [...new Set([...demo._l("aprobadores", []), email])]); },
    async delAprobador(email) { demo._g("aprobadores", demo._l("aprobadores", []).filter((x) => x !== email)); },
  };

  // --- Supabase (REST, sin librerías)
  const sb = {
    base: (CFG.SUPABASE_URL || "").replace(/\/+$/, ""),
    async _token() {
      const s = await kv.get("sb_sesion");
      return s && s.access_token;
    },
    async _fetch(ruta, opts = {}, conSesion = false, reintento = true) {
      const h = { apikey: CFG.SUPABASE_ANON_KEY, "Content-Type": "application/json", ...(opts.headers || {}) };
      const tok = conSesion ? await sb._token() : null;
      // Con sesión se envía el token del admin; sin sesión basta la clave pública (apikey).
      // Así funciona tanto con la clave "publishable" nueva como con la "anon" antigua.
      if (tok) h.Authorization = "Bearer " + tok;
      const r = await fetch(sb.base + ruta, { ...opts, headers: h });
      if (r.status === 401 && conSesion && reintento) {
        if (await sb._refrescar()) return sb._fetch(ruta, opts, conSesion, false);
      }
      if (!r.ok) {
        let det = "";
        try { det = (await r.json()).message || ""; } catch (e) {}
        throw new Error(`Error del servidor (${r.status}) ${det}`);
      }
      const t = await r.text();
      return t ? JSON.parse(t) : null;
    },
    async _refrescar() {
      const s = await kv.get("sb_sesion");
      if (!s || !s.refresh_token) return false;
      const r = await fetch(sb.base + "/auth/v1/token?grant_type=refresh_token", {
        method: "POST",
        headers: { apikey: CFG.SUPABASE_ANON_KEY, "Content-Type": "application/json" },
        body: JSON.stringify({ refresh_token: s.refresh_token }),
      });
      if (!r.ok) { await kv.del("sb_sesion"); return false; }
      await kv.set("sb_sesion", await r.json());
      return true;
    },
    async sesion() {
      const s = await kv.get("sb_sesion");
      return s ? { email: s.user && s.user.email } : null;
    },
    async login(email, password) {
      const r = await fetch(sb.base + "/auth/v1/token?grant_type=password", {
        method: "POST",
        headers: { apikey: CFG.SUPABASE_ANON_KEY, "Content-Type": "application/json" },
        body: JSON.stringify({ email, password }),
      });
      if (!r.ok) throw new Error("Correo o contraseña incorrectos");
      const s = await r.json();
      await kv.set("sb_sesion", s);
      return { email: s.user && s.user.email };
    },
    async logout() { await kv.del("sb_sesion"); },
    async getConfig() {
      const r = await sb._fetch("/rest/v1/config?id=eq.1&select=*");
      return r && r[0] ? r[0] : null;
    },
    async setConfig(c) {
      await sb._fetch("/rest/v1/config", { method: "POST", headers: { Prefer: "resolution=merge-duplicates" }, body: JSON.stringify({ id: 1, ...c }) }, true);
    },
    async insertSolicitud(s) {
      await sb._fetch("/rest/v1/solicitudes", { method: "POST", body: JSON.stringify(s) });
    },
    async listSolicitudes() {
      return sb._fetch("/rest/v1/solicitudes?select=*&order=creado.asc", {}, true);
    },
    async deleteSolicitud(id) {
      await sb._fetch("/rest/v1/solicitudes?id=eq." + encodeURIComponent(id), { method: "DELETE" }, true);
    },
    async getEstado(uid) {
      const r = await sb._fetch("/rest/v1/estados?uid=eq." + encodeURIComponent(uid) + "&select=*");
      return r && r[0] ? r[0] : null;
    },
    async setEstado(e) {
      await sb._fetch("/rest/v1/estados", { method: "POST", headers: { Prefer: "resolution=merge-duplicates" }, body: JSON.stringify(e) }, true);
    },
    async getLista() {
      const r = await sb._fetch("/rest/v1/lista?id=eq.1&select=*");
      return r && r[0] ? r[0] : null;
    },
    async setLista(l) {
      await sb._fetch("/rest/v1/lista", { method: "POST", headers: { Prefer: "resolution=merge-duplicates" }, body: JSON.stringify({ id: 1, ...l }) }, true);
    },
    // Guarda solo si nadie cambió la lista desde que se leyó (varios aprobadores a la vez)
    async actualizarLista(l, vAnterior) {
      const r = await sb._fetch("/rest/v1/lista?id=eq.1&version=eq." + encodeURIComponent(vAnterior),
        { method: "PATCH", headers: { Prefer: "return=representation" }, body: JSON.stringify(l) }, true);
      return Array.isArray(r) && r.length > 0;
    },
    async miRol() {
      return sb._fetch("/rest/v1/rpc/mi_rol", { method: "POST", body: "{}" }, true);
    },
    async getClaves() {
      const r = await sb._fetch("/rest/v1/claves?id=eq.1&select=datos", {}, true);
      return r && r[0] ? r[0].datos : null;
    },
    async setClaves(datos) {
      await sb._fetch("/rest/v1/claves", { method: "POST", headers: { Prefer: "resolution=merge-duplicates" }, body: JSON.stringify({ id: 1, datos, actualizado: new Date().toISOString() }) }, true);
    },
    async listAprobadores() {
      return (await sb._fetch("/rest/v1/aprobadores?select=email&order=email.asc", {}, true)) || [];
    },
    async addAprobador(email) {
      await sb._fetch("/rest/v1/aprobadores", { method: "POST", headers: { Prefer: "resolution=merge-duplicates" }, body: JSON.stringify({ email }) }, true);
    },
    async delAprobador(email) {
      await sb._fetch("/rest/v1/aprobadores?email=eq." + encodeURIComponent(email), { method: "DELETE" }, true);
    },
  };

  const backend = modoPrueba ? demo : sb;

  // --------------------------------------------------- estados firmados
  async function firmarEstado(privFirmaAdmin, uid, estado) {
    const dato = JSON.stringify({ uid, estado, t: ahora() });
    return { uid, dato, firma: b64u.de(await cripto.firmar(privFirmaAdmin, dato)) };
  }
  async function verificarEstado(adminPubRaw, fila, uidEsperado) {
    if (!fila) return null;
    const pub = await cripto.importarPubFirma(adminPubRaw);
    if (!(await cripto.verificar(pub, b64u.a(fila.firma), fila.dato))) return null;
    const d = JSON.parse(fila.dato);
    return d.uid === uidEsperado ? d : null;
  }

  // --------------------------------------------------- lista de autorizados
  // fila = { version, datos (AES-GCM), firma (ECDSA sobre datos) }
  async function abrirLista(fila, adminPubRaw, claveLista) {
    if (!fila) return null;
    const pub = await cripto.importarPubFirma(adminPubRaw);
    if (!(await cripto.verificar(pub, b64u.a(fila.firma), fila.datos))) throw new Error("Firma de la lista inválida");
    const contenido = JSON.parse(await cripto.descifrarAES(claveLista, fila.datos));
    return contenido; // { v, usuarios: [...] }
  }
  async function sellarLista(contenido, privFirmaAdmin, claveLista) {
    const datos = await cripto.cifrarAES(claveLista, JSON.stringify(contenido));
    const firma = b64u.de(await cripto.firmar(privFirmaAdmin, datos));
    return { version: contenido.v, datos, firma, actualizado: new Date().toISOString() };
  }

  // ----------------------------------------------------------------- UI
  function toast(msg, tipo = "") {
    let t = $("#toast");
    if (!t) {
      t = document.createElement("div");
      t.id = "toast";
      document.body.appendChild(t);
    }
    t.textContent = msg;
    t.className = "mostrar " + tipo;
    clearTimeout(t._h);
    t._h = setTimeout(() => (t.className = ""), 3500);
  }
  function dibujarQR(contenedor, texto, nivel = "M") {
    const qr = qrcode(0, nivel);
    qr.addData(texto);
    qr.make();
    contenedor.innerHTML = qr.createSvgTag({ cellSize: 6, margin: 3, scalable: true });
  }
  function esInstalada() {
    return window.matchMedia("(display-mode: standalone)").matches || window.navigator.standalone === true;
  }
  function registrarSW() {
    if ("serviceWorker" in navigator && location.protocol !== "file:") {
      navigator.serviceWorker.register("sw.js").catch(() => {});
    }
  }
  // Escáner de QR con la cámara trasera (usa jsQR)
  function crearEscaner(video, alLeer) {
    let stream = null, activo = false, ultimo = "", ultimoT = 0;
    const lienzo = document.createElement("canvas");
    const ctx = lienzo.getContext("2d", { willReadFrequently: true });
    async function iniciar() {
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" } }, audio: false });
      video.srcObject = stream;
      video.setAttribute("playsinline", "");
      await video.play();
      activo = true;
      requestAnimationFrame(cuadro);
    }
    function cuadro() {
      if (!activo) return;
      if (video.readyState === video.HAVE_ENOUGH_DATA) {
        const w = video.videoWidth, h = video.videoHeight;
        const lado = Math.min(w, h, 720);
        lienzo.width = lado; lienzo.height = lado;
        const s = Math.min(w, h);
        ctx.drawImage(video, (w - s) / 2, (h - s) / 2, s, s, 0, 0, lado, lado);
        const img = ctx.getImageData(0, 0, lado, lado);
        const r = jsQR(img.data, lado, lado, { inversionAttempts: "dontInvert" });
        if (r && r.data) {
          const t = Date.now();
          if (r.data !== ultimo || t - ultimoT > 4000) {
            ultimo = r.data; ultimoT = t;
            alLeer(r.data);
          }
        }
      }
      requestAnimationFrame(cuadro);
    }
    function detener() {
      activo = false;
      if (stream) stream.getTracks().forEach((t) => t.stop());
      stream = null;
    }
    return { iniciar, detener };
  }

  window.Acceso = { CFG, b64u, ahora, $, esc, kv, cripto, qrAcceso, backend, modoPrueba, firmarEstado, verificarEstado, abrirLista, sellarLista, toast, dibujarQR, esInstalada, registrarSW, crearEscaner };
})();
