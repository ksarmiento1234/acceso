// App del administrador y de los aprobadores.
//  · Administrador principal: activa el sistema, aprueba/rechaza/da de baja,
//    vincula al guardia y gestiona aprobadores.
//  · Aprobador: solo aprueba o rechaza solicitudes. Al iniciar sesión recibe
//    las claves de trabajo desde el servidor (no necesita respaldo).
(function () {
  "use strict";
  const { CFG, $, esc, b64u, kv, cripto, backend, modoPrueba, firmarEstado, abrirLista, sellarLista, toast, dibujarQR, registrarSW } = window.Acceso;
  const subtle = crypto.subtle;
  const K = "a_claves";
  const vistas = ["vLogin", "vActivar", "vAviso", "vPrincipal"];
  const mostrar = (id) => vistas.forEach((v) => $("#" + v).classList.toggle("oculto", v !== id));

  let claves = null;      // { firmaPriv, firmaPub, ecdhPriv, ecdhPub, lista }
  let lista = null;       // { v, usuarios: [] }
  let listaExiste = false;
  let sondeo = null;
  let rol = null;         // "admin" | "aprobador"
  const esAdmin = () => rol === "admin";

  $("#nombreLocal").textContent = CFG.NOMBRE_LOCAL;
  if (modoPrueba) $("#avisoPrueba").classList.remove("oculto");
  registrarSW();

  // ------------------------------------------------------------ claves
  async function exportarClaves(c) {
    return {
      firmaPriv: await subtle.exportKey("jwk", c.firmaPriv), firmaPub: c.firmaPub,
      ecdhPriv: await subtle.exportKey("jwk", c.ecdhPriv), ecdhPub: c.ecdhPub,
      lista: b64u.de(await subtle.exportKey("raw", c.lista)),
    };
  }
  async function importarClaves(d, exportable) {
    return {
      firmaPriv: await subtle.importKey("jwk", d.firmaPriv, { name: "ECDSA", namedCurve: "P-256" }, exportable, ["sign"]),
      firmaPub: d.firmaPub,
      ecdhPriv: await subtle.importKey("jwk", d.ecdhPriv, { name: "ECDH", namedCurve: "P-256" }, exportable, ["deriveKey"]),
      ecdhPub: d.ecdhPub,
      lista: await cripto.importarClaveLista(d.lista),
    };
  }
  async function clavesDelServidor() {
    const t = await backend.getClaves();
    return t ? JSON.parse(t) : null;
  }
  // El admin deja sus claves en el servidor para que los aprobadores (y él mismo
  // en otro celular) solo tengan que iniciar sesión.
  async function compartirClaves(cfg) {
    if (!cfg || cfg.admin_sign_pub !== claves.firmaPub) return;
    const local = await exportarClaves(claves);
    const remoto = await clavesDelServidor().catch(() => null);
    if (remoto && remoto.firmaPub === local.firmaPub && remoto.ecdhPub === local.ecdhPub && remoto.lista === local.lista) return;
    await backend.setClaves(JSON.stringify(local));
  }

  // ------------------------------------------------------------ inicio
  function aviso(texto) {
    $("#txtAviso").textContent = texto;
    mostrar("vAviso");
  }
  function aplicarRol(email) {
    document.body.classList.toggle("rol-aprobador", !esAdmin());
    $("#tituloRol").textContent = esAdmin() ? "Administrador" : "Aprobador";
    $("#infoSesion").textContent = `Sesión: ${email || ""} · ${esAdmin() ? "Administrador principal" : "Aprobador"}`;
  }

  async function iniciar() {
    clearInterval(sondeo);
    const s = await backend.sesion();
    if (!s) return mostrar("vLogin");
    let cfg;
    try {
      rol = await backend.miRol();
      cfg = await backend.getConfig();
    } catch (e) {
      if (!(await backend.sesion())) return mostrar("vLogin"); // la sesión venció
      return aviso("No se pudo conectar con el servidor. Revisa tu internet y toca Reintentar. Detalle: " + e.message);
    }
    if (rol !== "admin" && rol !== "aprobador") {
      return aviso(`La cuenta ${s.email || ""} no tiene permisos en este sistema. Pide al administrador principal que te agregue como aprobador.`);
    }
    aplicarRol(s.email);

    try {
      if (esAdmin()) {
        claves = await kv.get(K);
        if (!claves && cfg && cfg.admin_sign_pub) {
          // Celular nuevo del admin: recuperar las claves del servidor
          const d = await clavesDelServidor().catch(() => null);
          if (d && d.firmaPub === cfg.admin_sign_pub) {
            claves = await importarClaves(d, true);
            await kv.set(K, claves);
            toast("Claves recuperadas del servidor", "ok");
          }
        }
        if (!claves) {
          $("#yaActivo").classList.toggle("oculto", !(cfg && cfg.admin_sign_pub));
          return mostrar("vActivar");
        }
        await compartirClaves(cfg).catch((e) => toast("No se pudieron compartir las claves con los aprobadores: " + e.message, "mal"));
        cargarAprobadores();
      } else {
        const d = await clavesDelServidor();
        if (!d || !cfg || d.firmaPub !== cfg.admin_sign_pub) {
          return aviso("El administrador principal todavía no habilitó a los aprobadores. Pídele que abra su app una vez y luego toca Reintentar.");
        }
        claves = await importarClaves(d, false);
      }
    } catch (e) {
      return aviso("No se pudieron cargar las claves: " + e.message);
    }

    mostrar("vPrincipal");
    await cargarTodo();
    sondeo = setInterval(cargarSolicitudes, 15000);
  }
  $("#btnReintentar").onclick = iniciar;
  $("#btnSalirAviso").onclick = async () => { await backend.logout(); location.reload(); };

  // ------------------------------------------------------------ login
  $("#btnLogin").onclick = async () => {
    try {
      await backend.login($("#inEmail").value.trim(), $("#inPass").value);
      iniciar();
    } catch (e) { toast(e.message, "mal"); }
  };

  // ------------------------------------------------------------ activación (solo admin)
  $("#btnActivar").onclick = async () => {
    if (!$("#yaActivo").classList.contains("oculto") &&
        !confirm("Esto invalidará todos los accesos actuales. ¿Continuar?")) return;
    try {
      const f = await cripto.nuevaClaveFirmaAdmin();
      const e = await cripto.nuevaClaveEcdhAdmin();
      claves = {
        firmaPriv: f.privateKey, firmaPub: await cripto.pubRaw(f.publicKey),
        ecdhPriv: e.privateKey, ecdhPub: await cripto.pubRaw(e.publicKey),
        lista: await cripto.nuevaClaveLista(),
      };
      await publicarConfig(true);
      await kv.set(K, claves);
      toast("Sistema activado. Descarga tu respaldo en Ajustes.", "ok");
      iniciar();
    } catch (err) { toast(err.message, "mal"); }
  };

  async function publicarConfig(listaNueva) {
    await backend.setConfig({ admin_sign_pub: claves.firmaPub, admin_ecdh_pub: claves.ecdhPub, actualizado: new Date().toISOString() });
    if (listaNueva) await backend.setLista(await sellarLista({ v: 1, usuarios: [] }, claves.firmaPriv, claves.lista));
  }

  $("#btnRestaurar").onclick = () => $("#inRespaldo").click();
  $("#inRespaldo").onchange = async (ev) => {
    const f = ev.target.files[0];
    if (!f) return;
    const pass = prompt("Contraseña del respaldo:");
    if (!pass) return;
    try {
      const datos = JSON.parse(await cripto.descifrarConClave(pass, await f.text()));
      claves = await importarClaves(datos, true);
      const cfg = await backend.getConfig();
      if (!cfg || !cfg.admin_sign_pub) {
        await publicarConfig(!(await backend.getLista()));
      } else if (cfg.admin_sign_pub !== claves.firmaPub) {
        if (!confirm("Este respaldo no coincide con el sistema activo. ¿Reemplazar el sistema con este respaldo?")) return;
        await publicarConfig(false);
      }
      await kv.set(K, claves);
      toast("Respaldo restaurado", "ok");
      iniciar();
    } catch (e) {
      toast("No se pudo restaurar: contraseña o archivo incorrecto", "mal");
    } finally { ev.target.value = ""; }
  };

  // ------------------------------------------------------------ pestañas
  document.querySelectorAll(".tabs button").forEach((b) => {
    b.onclick = () => {
      document.querySelectorAll(".tabs button").forEach((x) => x.classList.toggle("activa", x === b));
      document.querySelectorAll(".tab").forEach((t) => t.classList.toggle("oculto", t.id !== b.dataset.tab));
      if (b.dataset.tab !== "tGuardia") ocultarVinculo();
    };
  });

  // ------------------------------------------------------------ datos
  async function cargarLista() {
    const fila = await backend.getLista();
    listaExiste = !!fila;
    lista = (await abrirLista(fila, claves.firmaPub, claves.lista)) || { v: 1, usuarios: [] };
    pintarAutorizados();
  }
  async function cargarTodo() {
    try {
      await cargarLista();
      await cargarSolicitudes();
    } catch (e) { toast(e.message, "mal"); }
  }

  async function cargarSolicitudes() {
    let filas;
    try { filas = await backend.listSolicitudes(); } catch (e) { return toast(e.message, "mal"); }
    const cont = $("#listaSol");
    const items = [];
    for (const f of filas || []) {
      try {
        const d = JSON.parse(await cripto.descifrarComoAdmin(claves.ecdhPriv, f.sobre));
        // Integridad: el uid debe corresponder a la clave pública enviada
        if (d.uid !== f.uid || (await cripto.uidDe(d.pub)) !== d.uid) continue;
        items.push({ fila: f, d });
      } catch (e) { /* solicitud ilegible o de otro sistema: se ignora */ }
    }
    $("#nSol").textContent = items.length ? `(${items.length})` : "";
    if (!items.length) {
      cont.innerHTML = `<div class="tarjeta centro suave">No hay solicitudes pendientes.</div>`;
      return;
    }
    cont.innerHTML = "";
    for (const { fila, d } of items) {
      const repetido = lista && lista.usuarios.find((u) => u.nombre.toLowerCase() === d.nombre.toLowerCase());
      const el = document.createElement("div");
      el.className = "tarjeta";
      el.innerHTML = `
        <div class="persona">
          <img src="${esc(d.foto)}" alt="">
          <div class="info"><b>${esc(d.nombre)}</b>
            <span class="suave">${new Date(d.t * 1000).toLocaleString()}</span></div>
        </div>
        <p class="suave" style="margin-top:10px">Código de solicitud</p>
        <div class="codigo" style="font-size:34px">${esc(d.codigo)}</div>
        ${repetido ? `<p style="color:var(--aviso);font-size:14px">⚠ Ya existe un acceso aprobado con este nombre en otro celular. ${esAdmin() ? "Si es un cambio de equipo, da de baja el anterior." : "Si es un cambio de equipo, avisa al administrador principal para que dé de baja el anterior."}</p>` : ""}
        <p class="suave">Aprueba solo si la persona te envió este mismo código.</p>
        <div class="fila"><button class="peligro" data-a="rechazar">Rechazar</button><button class="ok" data-a="aprobar">Aprobar</button></div>`;
      el.querySelector('[data-a="aprobar"]').onclick = () => aprobar(fila, d);
      el.querySelector('[data-a="rechazar"]').onclick = () => rechazar(fila, d);
      cont.appendChild(el);
    }
  }
  $("#btnRecargarSol").onclick = cargarTodo;

  // Cambia la lista partiendo siempre de la versión más reciente. Si otra persona
  // la modificó en el mismo instante, se vuelve a leer y se reintenta.
  async function modificarLista(cambio) {
    for (let intento = 0; intento < 5; intento++) {
      await cargarLista();
      const nueva = { v: lista.v + 1, usuarios: cambio(lista.usuarios) };
      const sellada = await sellarLista(nueva, claves.firmaPriv, claves.lista);
      let ok;
      if (!listaExiste && esAdmin()) { await backend.setLista(sellada); ok = true; }
      else ok = await backend.actualizarLista(sellada, lista.v);
      if (ok) { lista = nueva; pintarAutorizados(); return; }
      await new Promise((r) => setTimeout(r, 300 + Math.random() * 700));
    }
    throw new Error("No se pudo guardar el cambio. Revisa tu conexión e intenta de nuevo.");
  }

  async function aprobar(fila, d) {
    if (!confirm(`¿Aprobar el acceso de ${d.nombre} (código ${d.codigo})?`)) return;
    try {
      await modificarLista((usuarios) => [
        ...usuarios.filter((u) => u.uid !== d.uid),
        { uid: d.uid, pub: d.pub, nombre: d.nombre, foto: d.foto, alta: new Date().toISOString() },
      ]);
      await backend.setEstado(await firmarEstado(claves.firmaPriv, d.uid, "aprobado"));
      await backend.deleteSolicitud(fila.id);
      toast(`${d.nombre} aprobado`, "ok");
      cargarSolicitudes();
    } catch (e) { toast(e.message, "mal"); }
  }
  async function rechazar(fila, d) {
    if (!confirm(`¿Rechazar la solicitud de ${d.nombre}?`)) return;
    try {
      await backend.setEstado(await firmarEstado(claves.firmaPriv, d.uid, "rechazado"));
      await backend.deleteSolicitud(fila.id);
      toast("Solicitud rechazada");
      cargarSolicitudes();
    } catch (e) { toast(e.message, "mal"); }
  }
  async function revocar(u) {
    if (!esAdmin()) return;
    if (!confirm(`¿Dar de baja el acceso de ${u.nombre}? Dejará de funcionar en menos de un minuto.`)) return;
    try {
      await modificarLista((usuarios) => usuarios.filter((x) => x.uid !== u.uid));
      await backend.setEstado(await firmarEstado(claves.firmaPriv, u.uid, "revocado"));
      toast(`${u.nombre} dado de baja`);
    } catch (e) { toast(e.message, "mal"); }
  }

  function pintarAutorizados() {
    const cont = $("#listaAut");
    if (!lista || !lista.usuarios.length) {
      cont.innerHTML = `<div class="tarjeta centro suave">Todavía no hay personas autorizadas.</div>`;
      return;
    }
    cont.innerHTML = `<p class="suave">${lista.usuarios.length} persona(s) autorizada(s) · versión de lista ${lista.v}</p>`;
    [...lista.usuarios].sort((a, b) => a.nombre.localeCompare(b.nombre)).forEach((u) => {
      const el = document.createElement("div");
      el.className = "tarjeta";
      el.innerHTML = `
        <div class="persona"><img src="${esc(u.foto)}" alt="">
          <div class="info"><b>${esc(u.nombre)}</b><span class="suave">Desde ${new Date(u.alta).toLocaleDateString()}</span></div>
        </div>
        ${esAdmin() ? `<button class="peligro">Dar de baja</button>` : ""}`;
      if (esAdmin()) el.querySelector("button").onclick = () => revocar(u);
      cont.appendChild(el);
    });
  }

  // ------------------------------------------------------------ aprobadores (solo admin)
  async function cargarAprobadores() {
    const cont = $("#listaAprob");
    let filas;
    try { filas = await backend.listAprobadores(); }
    catch (e) { cont.innerHTML = `<p class="suave">No se pudo cargar la lista de aprobadores.</p>`; return; }
    if (!filas.length) { cont.innerHTML = `<p class="suave">Todavía no hay aprobadores.</p>`; return; }
    cont.innerHTML = "";
    for (const { email } of filas) {
      const el = document.createElement("div");
      el.className = "fila";
      el.style.alignItems = "center";
      el.innerHTML = `<span style="flex:3;overflow:hidden;text-overflow:ellipsis">${esc(email)}</span>
        <button class="peligro" style="margin-top:6px;padding:10px">Quitar</button>`;
      el.querySelector("button").onclick = async () => {
        if (!confirm(`¿Quitar a ${email} como aprobador? Perderá el acceso de inmediato.`)) return;
        try { await backend.delAprobador(email); toast("Aprobador quitado"); cargarAprobadores(); }
        catch (e) { toast(e.message, "mal"); }
      };
      cont.appendChild(el);
    }
  }
  $("#btnAgregarAprob").onclick = async () => {
    const email = $("#inAprob").value.trim().toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return toast("Escribe un correo válido", "mal");
    try {
      await backend.addAprobador(email);
      $("#inAprob").value = "";
      toast("Aprobador agregado. Recuerda crear su usuario en Supabase.", "ok");
      cargarAprobadores();
    } catch (e) { toast(e.message, "mal"); }
  };

  // ------------------------------------------------------------ guardia (solo admin)
  async function textoVinculo() {
    const k = b64u.de(await subtle.exportKey("raw", claves.lista));
    return `AV1.${claves.firmaPub}.${k}`;
  }
  let vinculoTimer = null;
  $("#btnVinculo").onclick = async () => {
    if (!esAdmin()) return;
    const caja = $("#qrVinculo");
    if (!caja.classList.contains("oculto")) return ocultarVinculo();
    dibujarQR(caja, await textoVinculo(), "M");
    caja.classList.remove("oculto");
    $("#btnVinculo").textContent = "Ocultar QR";
    clearTimeout(vinculoTimer);
    vinculoTimer = setTimeout(ocultarVinculo, 120000);
  };
  function ocultarVinculo() {
    $("#qrVinculo").classList.add("oculto");
    $("#qrVinculo").innerHTML = "";
    $("#btnVinculo").textContent = "Mostrar QR de vinculación";
  }
  document.addEventListener("visibilitychange", () => { if (document.hidden) ocultarVinculo(); });

  // ------------------------------------------------------------ ajustes
  $("#btnRespaldo").onclick = async () => {
    if (!esAdmin()) return;
    const p1 = prompt("Crea una contraseña para el respaldo (mínimo 8 caracteres):");
    if (!p1) return;
    if (p1.length < 8) return toast("La contraseña debe tener al menos 8 caracteres", "mal");
    if (prompt("Repite la contraseña:") !== p1) return toast("Las contraseñas no coinciden", "mal");
    const archivo = await cripto.cifrarConClave(p1, JSON.stringify(await exportarClaves(claves)));
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([archivo], { type: "application/json" }));
    a.download = "respaldo-acceso-admin.json";
    a.click();
    $("#estadoRespaldo").textContent = "Respaldo descargado " + new Date().toLocaleString();
  };
  $("#btnSalir").onclick = async () => { await backend.logout(); location.reload(); };
  $("#btnBorrar").onclick = async () => {
    if (!confirm("Se borrarán las claves de este celular. Al volver a entrar se recuperarán del servidor (o con tu respaldo). ¿Continuar?")) return;
    await kv.del(K);
    location.reload();
  };

  iniciar();
})();
