// App del guardia: solo verifica. La lista llega firmada por el administrador y se sincroniza sola.
(function () {
  "use strict";
  const { CFG, $, esc, b64u, ahora, kv, cripto, qrAcceso, backend, modoPrueba, abrirLista, toast, crearEscaner, registrarSW } = window.Acceso;
  const K_VINC = "g_vinculo", K_LISTA = "g_lista", K_USADOS = "g_usados", K_HIST = "g_historial";
  const SYNC_MS = 60000;

  let vinculo = null;  // { adminPub, claveLista }
  let lista = null;    // { v, usuarios, sincronizado }
  let usados = {};     // uid -> último ts aceptado (evita reutilizar un QR)
  let historial = [];
  let claveLista = null;
  let escaner = null;
  let pausado = false;

  $("#nombreLocal").textContent = CFG.NOMBRE_LOCAL;
  if (modoPrueba) $("#avisoPrueba").classList.remove("oculto");
  registrarSW();

  async function iniciar() {
    vinculo = await kv.get(K_VINC);
    if (!vinculo) {
      $("#vVincular").classList.remove("oculto");
      $("#vPrincipal").classList.add("oculto");
      return;
    }
    claveLista = await cripto.importarClaveLista(vinculo.claveLista);
    lista = (await kv.get(K_LISTA)) || null;
    usados = (await kv.get(K_USADOS)) || {};
    historial = (await kv.get(K_HIST)) || [];
    $("#vVincular").classList.add("oculto");
    $("#vPrincipal").classList.remove("oculto");
    pintarHistorial();
    pintarInfo();
    await sincronizar();
    setInterval(sincronizar, SYNC_MS);
    setInterval(pintarInfo, 15000);
  }

  // ------------------------------------------------------------ vincular
  $("#btnVincular").onclick = async () => {
    const caja = $("#camVinculo");
    caja.classList.remove("oculto");
    const esc_ = crearEscaner(caja.querySelector("video"), async (texto) => {
      const partes = texto.split(".");
      if (partes[0] !== "AV1" || partes.length !== 3) return toast("Ese no es un QR de vinculación", "mal");
      esc_.detener();
      try {
        await cripto.importarPubFirma(partes[1]);
        await cripto.importarClaveLista(partes[2]);
        await kv.set(K_VINC, { adminPub: partes[1], claveLista: partes[2] });
        await kv.del(K_LISTA);
        await kv.del(K_USADOS);
        toast("Celular vinculado", "ok");
        location.reload();
      } catch (e) { toast("QR de vinculación inválido", "mal"); }
    });
    try { await esc_.iniciar(); $("#btnVincular").classList.add("oculto"); }
    catch (e) { toast("No se pudo abrir la cámara. Revisa los permisos.", "mal"); }
  };

  $("#btnDesvincular").onclick = async () => {
    if (!confirm("Este celular dejará de verificar accesos hasta que lo vincules de nuevo. ¿Continuar?")) return;
    for (const k of [K_VINC, K_LISTA, K_USADOS, K_HIST]) await kv.del(k);
    location.reload();
  };

  // ------------------------------------------------------------ sincronizar
  async function sincronizar() {
    try {
      const fila = await backend.getLista();
      if (!fila) throw new Error("El administrador aún no publicó la lista");
      const contenido = await abrirLista(fila, vinculo.adminPub, claveLista);
      // Nunca aceptar una versión más antigua que la que ya tenemos
      if (!lista || contenido.v >= lista.v) {
        lista = { v: contenido.v, usuarios: contenido.usuarios, sincronizado: Date.now() };
      } else {
        lista.sincronizado = Date.now();
      }
      await kv.set(K_LISTA, lista);
      pintarInfo();
    } catch (e) {
      pintarInfo(e.message);
    }
  }
  function pintarInfo(error) {
    const et = $("#estadoSync");
    if (!lista) {
      et.className = "etiqueta mal";
      et.textContent = error ? "Sin lista" : "Sincronizando…";
      $("#infoLista").textContent = error || "";
      return;
    }
    const min = Math.floor((Date.now() - lista.sincronizado) / 60000);
    const viejo = min >= 5;
    et.className = "etiqueta " + (viejo ? "pend" : "ok");
    et.textContent = viejo ? `Sin actualizar hace ${min} min` : "Lista al día";
    $("#infoLista").textContent = `${lista.usuarios.length} autorizados · v${lista.v}`;
  }
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && vinculo) sincronizar();
    if (document.hidden) detenerEscaneo();
  });

  // ------------------------------------------------------------ verificar
  async function verificar(texto) {
    if (!lista) return { ok: false, titulo: "Sin lista", detalle: "Conecta a internet para descargar la lista de autorizados." };
    const p = qrAcceso.leer(texto);
    if (!p) return { ok: false, titulo: "QR no válido", detalle: "Este código no es un acceso." };
    const u = lista.usuarios.find((x) => x.uid === p.uid);
    if (!u) return { ok: false, titulo: "No autorizado", detalle: "Este celular no tiene un acceso vigente." };
    const pub = await cripto.importarPubFirma(u.pub);
    const valida = await cripto.verificar(pub, p.firma, qrAcceso.mensaje(p.uid, p.ts));
    if (!valida) return { ok: false, titulo: "QR falsificado", detalle: "La firma no corresponde al celular registrado." };
    const edad = ahora() - p.ts;
    if (edad > CFG.DURACION_QR + CFG.TOLERANCIA_RELOJ || edad < -CFG.TOLERANCIA_RELOJ)
      return { ok: false, titulo: "QR vencido", detalle: "Pide que lo vuelva a mostrar. Si persiste, revisa que ambos celulares tengan la hora automática.", u };
    if (usados[p.uid] && p.ts <= usados[p.uid])
      return { ok: false, titulo: "QR ya utilizado", detalle: "Este código ya se usó. Pide que espere a que se renueve.", u };
    usados[p.uid] = p.ts;
    // limpiar marcas viejas
    const lim = ahora() - 3600;
    for (const k in usados) if (usados[k] < lim) delete usados[k];
    await kv.set(K_USADOS, usados);
    return { ok: true, titulo: "Acceso permitido", detalle: "Confirma que la persona coincide con la foto.", u };
  }

  async function registrar(r) {
    historial.unshift({ t: Date.now(), ok: r.ok, nombre: r.u ? r.u.nombre : "—", motivo: r.titulo });
    historial = historial.slice(0, 50);
    await kv.set(K_HIST, historial);
    pintarHistorial();
  }
  function pintarHistorial() {
    if (!historial.length) return;
    $("#historial").innerHTML = historial.slice(0, 15).map((h) =>
      `<div style="display:flex;justify-content:space-between;gap:8px;padding:4px 0;border-bottom:1px solid var(--borde)">
        <span>${h.ok ? "✅" : "⛔"} ${esc(h.nombre)}</span>
        <span>${new Date(h.t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</span></div>`).join("");
  }

  function mostrarResultado(r) {
    const el = $("#resultado");
    el.className = "resultado " + (r.ok ? "ok" : "mal");
    $("#rIcono").textContent = r.ok ? "✓" : "✕";
    $("#rTitulo").textContent = r.titulo;
    $("#rDetalle").textContent = r.detalle;
    const conFoto = r.u && r.ok;
    $("#rFoto").classList.toggle("oculto", !conFoto);
    if (conFoto) $("#rFoto").src = r.u.foto;
    $("#rNombre").textContent = r.u ? r.u.nombre : "";
    if (navigator.vibrate) navigator.vibrate(r.ok ? 120 : [80, 60, 80, 60, 200]);
  }
  $("#btnCerrarRes").onclick = () => {
    $("#resultado").className = "resultado oculto";
    pausado = false;
  };

  async function alLeer(texto) {
    if (pausado) return;
    pausado = true;
    const r = await verificar(texto);
    await registrar(r);
    mostrarResultado(r);
  }

  // ------------------------------------------------------------ escáner
  $("#btnEscanear").onclick = async () => {
    if (escaner) return detenerEscaneo();
    escaner = crearEscaner($("#camAcceso video"), alLeer);
    try {
      await escaner.iniciar();
      $("#btnEscanear").textContent = "Detener cámara";
      $("#btnEscanear").className = "sec";
    } catch (e) {
      escaner = null;
      toast("No se pudo abrir la cámara. Revisa los permisos.", "mal");
    }
  };
  function detenerEscaneo() {
    if (escaner) escaner.detener();
    escaner = null;
    $("#btnEscanear").textContent = "Escanear acceso";
    $("#btnEscanear").className = "";
  }

  // Gancho para pruebas automáticas
  window.__verificarAcceso = async (t) => { const r = await verificar(t); return { ok: r.ok, titulo: r.titulo }; };

  iniciar();
})();
