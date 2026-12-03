// App del administrador: activa el sistema, aprueba/rechaza/revoca y vincula al guardia.
(function () {
  "use strict";
  const { CFG, $, esc, b64u, kv, cripto, backend, modoPrueba, firmarEstado, abrirLista, sellarLista, toast, dibujarQR, registrarSW } = window.Acceso;
  const subtle = crypto.subtle;
  const K = "a_claves";
  const vistas = ["vLogin", "vActivar", "vPrincipal"];
  const mostrar = (id) => vistas.forEach((v) => $("#" + v).classList.toggle("oculto", v !== id));

  let claves = null; // { firmaPriv, firmaPub, ecdhPriv, ecdhPub, lista }
  let lista = null;  // { v, usuarios: [] }
  let sondeo = null;

  $("#nombreLocal").textContent = CFG.NOMBRE_LOCAL;
  if (modoPrueba) $("#avisoPrueba").classList.remove("oculto");
  registrarSW();

  async function iniciar() {
    const s = await backend.sesion();
    if (!s) return mostrar("vLogin");
    $("#infoSesion").textContent = "Sesión: " + (s.email || "");
    claves = await kv.get(K);
    if (!claves) {
      const cfg = await backend.getConfig().catch(() => null);
      $("#yaActivo").classList.toggle("oculto", !(cfg && cfg.admin_sign_pub));
      return mostrar("vActivar");
    }
    mostrar("vPrincipal");
    await cargarTodo();
    clearInterval(sondeo);
    sondeo = setInterval(cargarSolicitudes, 15000);
  }

  // ------------------------------------------------------------ login
  $("#btnLogin").onclick = async () => {
    try {
      await backend.login($("#inEmail").value.trim(), $("#inPass").value);
      iniciar();
    } catch (e) { toast(e.message, "mal"); }
  };

  // ------------------------------------------------------------ activación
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
      claves = {
        firmaPriv: await subtle.importKey("jwk", datos.firmaPriv, { name: "ECDSA", namedCurve: "P-256" }, true, ["sign"]),
        firmaPub: datos.firmaPub,
        ecdhPriv: await subtle.importKey("jwk", datos.ecdhPriv, { name: "ECDH", namedCurve: "P-256" }, true, ["deriveKey"]),
        ecdhPub: datos.ecdhPub,
        lista: await cripto.importarClaveLista(datos.lista),
      };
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
    lista = (await abrirLista(await backend.getLista(), claves.firmaPub, claves.lista)) || { v: 1, usuarios: [] };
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
        ${repetido ? `<p style="color:var(--aviso);font-size:14px">⚠ Ya existe un acceso aprobado con este nombre en otro celular. Si es un cambio de equipo, da de baja el anterior.</p>` : ""}
        <p class="suave">Aprueba solo si la persona te envió este mismo código.</p>
        <div class="fila"><button class="peligro" data-a="rechazar">Rechazar</button><button class="ok" data-a="aprobar">Aprobar</button></div>`;
      el.querySelector('[data-a="aprobar"]').onclick = () => aprobar(fila, d);
      el.querySelector('[data-a="rechazar"]').onclick = () => rechazar(fila, d);
      cont.appendChild(el);
    }
  }
  $("#btnRecargarSol").onclick = cargarTodo;

  async function guardarLista(nueva) {
    await backend.setLista(await sellarLista(nueva, claves.firmaPriv, claves.lista));
    lista = nueva;
    pintarAutorizados();
  }

  async function aprobar(fila, d) {
    if (!confirm(`¿Aprobar el acceso de ${d.nombre} (código ${d.codigo})?`)) return;
    try {
      await cargarLista(); // siempre partir de la versión más reciente
      const usuarios = lista.usuarios.filter((u) => u.uid !== d.uid);
      usuarios.push({ uid: d.uid, pub: d.pub, nombre: d.nombre, foto: d.foto, alta: new Date().toISOString() });
      await guardarLista({ v: lista.v + 1, usuarios });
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
    if (!confirm(`¿Dar de baja el acceso de ${u.nombre}? Dejará de funcionar en menos de un minuto.`)) return;
    try {
      await cargarLista();
      await guardarLista({ v: lista.v + 1, usuarios: lista.usuarios.filter((x) => x.uid !== u.uid) });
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
        <button class="peligro">Dar de baja</button>`;
      el.querySelector("button").onclick = () => revocar(u);
      cont.appendChild(el);
    });
  }

  // ------------------------------------------------------------ guardia
  async function textoVinculo() {
    const k = b64u.de(await subtle.exportKey("raw", claves.lista));
    return `AV1.${claves.firmaPub}.${k}`;
  }
  let vinculoTimer = null;
  $("#btnVinculo").onclick = async () => {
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
    const p1 = prompt("Crea una contraseña para el respaldo (mínimo 8 caracteres):");
    if (!p1) return;
    if (p1.length < 8) return toast("La contraseña debe tener al menos 8 caracteres", "mal");
    if (prompt("Repite la contraseña:") !== p1) return toast("Las contraseñas no coinciden", "mal");
    const datos = {
      firmaPriv: await subtle.exportKey("jwk", claves.firmaPriv), firmaPub: claves.firmaPub,
      ecdhPriv: await subtle.exportKey("jwk", claves.ecdhPriv), ecdhPub: claves.ecdhPub,
      lista: b64u.de(await subtle.exportKey("raw", claves.lista)),
    };
    const archivo = await cripto.cifrarConClave(p1, JSON.stringify(datos));
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([archivo], { type: "application/json" }));
    a.download = "respaldo-acceso-admin.json";
    a.click();
    $("#estadoRespaldo").textContent = "Respaldo descargado " + new Date().toLocaleString();
  };
  $("#btnSalir").onclick = async () => { await backend.logout(); location.reload(); };
  $("#btnBorrar").onclick = async () => {
    if (!confirm("Se borrarán las claves de este celular. Solo podrás recuperarlas con tu respaldo. ¿Continuar?")) return;
    await kv.del(K);
    location.reload();
  };

  iniciar();
})();
