// App del usuario: solicitud, espera de aprobación y QR rotativo.
(function () {
  "use strict";
  const { CFG, $, b64u, ahora, kv, cripto, qrAcceso, backend, modoPrueba, verificarEstado, toast, dibujarQR, esInstalada, registrarSW } = window.Acceso;

  const K_CLAVE = "u_clave";
  const K_PERFIL = "u_perfil";
  const vistas = ["vInstalar", "vSolicitud", "vPendiente", "vAprobado", "vSinAcceso"];
  const mostrar = (id) => vistas.forEach((v) => $("#" + v).classList.toggle("oculto", v !== id));

  let perfil = null;
  let sondeo = null;

  $("#nombreLocal").textContent = CFG.NOMBRE_LOCAL;
  if (modoPrueba) $("#avisoPrueba").classList.remove("oculto");
  registrarSW();

  // ------------------------------------------------------------ arranque
  async function iniciar() {
    perfil = await kv.get(K_PERFIL);
    const permitirNavegador = new URLSearchParams(location.search).has("navegador");
    if (!perfil && !esInstalada() && !permitirNavegador) return vistaInstalar();
    pintar();
    if (perfil && perfil.estado !== "nuevo") revisarEstado(true);
  }

  function pintar() {
    clearInterval(sondeo);
    if (!perfil) return vistaSolicitud();
    if (perfil.estado === "pendiente") {
      $("#pFoto").src = perfil.foto;
      $("#pNombre").textContent = perfil.nombre;
      $("#pCodigo").textContent = perfil.codigo;
      mostrar("vPendiente");
      sondeo = setInterval(() => revisarEstado(true), 10000);
    } else if (perfil.estado === "aprobado") {
      $("#aFoto").src = perfil.foto;
      $("#aNombre").textContent = perfil.nombre;
      ocultarQR();
      mostrar("vAprobado");
    } else {
      const revocado = perfil.estado === "revocado";
      $("#sEtiqueta").textContent = revocado ? "Acceso dado de baja" : "Solicitud rechazada";
      $("#sTexto").textContent = revocado
        ? "El administrador dio de baja el acceso de este celular."
        : "El administrador no aprobó la solicitud. Puedes enviar una nueva si fue un error.";
      mostrar("vSinAcceso");
    }
  }

  // ------------------------------------------------------------ instalar
  let eventoInstalar = null;
  function vistaInstalar() {
    const ios = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
    $("#pasosIOS").classList.toggle("oculto", !ios);
    $("#pasosAndroid").classList.toggle("oculto", ios);
    mostrar("vInstalar");
  }
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    eventoInstalar = e;
    $("#btnInstalar").classList.remove("oculto");
  });
  $("#btnInstalar").onclick = async () => {
    if (!eventoInstalar) return;
    eventoInstalar.prompt();
    await eventoInstalar.userChoice;
    eventoInstalar = null;
    $("#btnInstalar").classList.add("oculto");
  };
  window.addEventListener("appinstalled", () => $("#instalada").classList.remove("oculto"));

  // ------------------------------------------------------------ solicitud
  let streamSelfie = null;
  let fotoDataURL = null;

  function vistaSolicitud() {
    fotoDataURL = null;
    $("#fotoPrevia").classList.add("oculto");
    validar();
    mostrar("vSolicitud");
  }
  function validar() {
    $("#btnEnviar").disabled = !($("#inNombre").value.trim().length >= 3 && fotoDataURL);
  }
  $("#inNombre").addEventListener("input", validar);

  $("#btnCamara").onclick = async () => {
    try {
      streamSelfie = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "user", width: { ideal: 720 }, height: { ideal: 720 } }, audio: false });
      const v = $("#video");
      v.srcObject = streamSelfie;
      await v.play();
      $("#cajaCamara").classList.remove("oculto");
      $("#fotoPrevia").classList.add("oculto");
      $("#btnCapturar").classList.remove("oculto");
      $("#btnCamara").classList.add("oculto");
    } catch (e) {
      // Si no hay permiso de cámara en vivo, usa la cámara del sistema
      $("#inArchivo").click();
    }
  };
  $("#btnCapturar").onclick = () => {
    const v = $("#video");
    fotoDataURL = recortar(v, v.videoWidth, v.videoHeight, true);
    cerrarCamara();
    mostrarFoto();
  };
  $("#inArchivo").onchange = (e) => {
    const f = e.target.files[0];
    if (!f) return;
    const img = new Image();
    img.onload = () => { fotoDataURL = recortar(img, img.naturalWidth, img.naturalHeight, false); mostrarFoto(); };
    img.src = URL.createObjectURL(f);
  };
  function recortar(fuente, w, h, espejo) {
    const lado = 360, s = Math.min(w, h);
    const c = document.createElement("canvas");
    c.width = lado; c.height = lado;
    const ctx = c.getContext("2d");
    if (espejo) { ctx.translate(lado, 0); ctx.scale(-1, 1); }
    ctx.drawImage(fuente, (w - s) / 2, (h - s) / 2, s, s, 0, 0, lado, lado);
    return c.toDataURL("image/jpeg", 0.75);
  }
  function cerrarCamara() {
    if (streamSelfie) streamSelfie.getTracks().forEach((t) => t.stop());
    streamSelfie = null;
    $("#cajaCamara").classList.add("oculto");
    $("#btnCapturar").classList.add("oculto");
    $("#btnCamara").classList.remove("oculto");
  }
  function mostrarFoto() {
    $("#fotoPrevia").src = fotoDataURL;
    $("#fotoPrevia").classList.remove("oculto");
    $("#btnCamara").textContent = "Tomar otra foto";
    validar();
  }

  $("#btnEnviar").onclick = async () => {
    const boton = $("#btnEnviar");
    boton.disabled = true;
    boton.textContent = "Enviando…";
    try {
      const config = await backend.getConfig();
      if (!config || !config.admin_ecdh_pub) throw new Error("El administrador aún no ha activado el sistema.");
      const nombre = $("#inNombre").value.trim().replace(/\s+/g, " ");
      // La clave privada se crea aquí y nunca puede salir de este dispositivo
      const claves = await cripto.nuevaClaveDispositivo();
      const pub = await cripto.pubRaw(claves.publicKey);
      const uid = await cripto.uidDe(pub);
      const codigo = String(crypto.getRandomValues(new Uint32Array(1))[0] % 9000 + 1000);
      const contenido = JSON.stringify({ uid, pub, nombre, foto: fotoDataURL, codigo, t: ahora() });
      const sobre = await cripto.cifrarParaAdmin(config.admin_ecdh_pub, contenido);
      await backend.insertSolicitud({ uid, sobre });
      await kv.set(K_CLAVE, claves);
      perfil = { estado: "pendiente", uid, pub, nombre, foto: fotoDataURL, codigo, adminPub: config.admin_sign_pub };
      await kv.set(K_PERFIL, perfil);
      pintar();
    } catch (e) {
      toast(e.message || "No se pudo enviar", "mal");
    } finally {
      boton.textContent = "Enviar solicitud";
      validar();
    }
  };

  // ------------------------------------------------------------ estado
  async function revisarEstado(silencioso) {
    if (!perfil || !perfil.uid) return;
    try {
      const fila = await backend.getEstado(perfil.uid);
      const d = await verificarEstado(perfil.adminPub, fila, perfil.uid);
      $("#pRevisado").textContent = "Última revisión: " + new Date().toLocaleTimeString();
      if (d && d.estado !== perfil.estado && ["aprobado", "rechazado", "revocado"].includes(d.estado)) {
        perfil.estado = d.estado;
        await kv.set(K_PERFIL, perfil);
        pintar();
        if (d.estado === "aprobado") toast("¡Tu acceso fue aprobado!", "ok");
      } else if (!silencioso) {
        toast("Aún pendiente");
      }
    } catch (e) {
      if (!silencioso) toast("Sin conexión. Intenta de nuevo.", "mal");
    }
  }
  $("#btnRevisar").onclick = () => revisarEstado(false);

  async function reiniciar() {
    await kv.del(K_CLAVE);
    await kv.del(K_PERFIL);
    perfil = null;
    $("#inNombre").value = "";
    $("#btnCamara").textContent = "Abrir cámara";
    pintar();
  }
  $("#btnCancelar").onclick = async () => {
    if (confirm("¿Cancelar la solicitud? Tendrás que enviar una nueva.")) await reiniciar();
  };
  $("#btnNueva").onclick = reiniciar;

  // ------------------------------------------------------------ QR rotativo
  let temporizador = null;
  let bloqueoPantalla = null;

  async function generarQR() {
    const claves = await kv.get(K_CLAVE);
    if (!claves) { toast("No se encontró la clave de este celular", "mal"); return ocultarQR(); }
    const ts = ahora();
    const texto = await qrAcceso.crear(claves.privateKey, perfil.uid, ts);
    dibujarQR($("#qr"), texto);
    return ts;
  }
  async function mostrarQR() {
    $("#btnMostrar").classList.add("oculto");
    $("#cajaQR").classList.remove("oculto");
    const dur = CFG.DURACION_QR;
    let restante = dur;
    await generarQR();
    const pintarCuenta = () => {
      $("#segundos").textContent = restante;
      $("#barra").style.width = (restante / dur) * 100 + "%";
    };
    pintarCuenta();
    clearInterval(temporizador);
    temporizador = setInterval(async () => {
      restante--;
      if (restante <= 0) { restante = dur; await generarQR(); }
      pintarCuenta();
    }, 1000);
    try { bloqueoPantalla = await navigator.wakeLock.request("screen"); } catch (e) {}
    revisarEstado(true); // de paso confirma que no lo dieron de baja
  }
  function ocultarQR() {
    clearInterval(temporizador);
    temporizador = null;
    $("#qr").innerHTML = "";
    $("#cajaQR").classList.add("oculto");
    $("#btnMostrar").classList.remove("oculto");
    if (bloqueoPantalla) { bloqueoPantalla.release().catch(() => {}); bloqueoPantalla = null; }
  }
  $("#btnMostrar").onclick = mostrarQR;
  $("#btnOcultar").onclick = ocultarQR;
  // Al salir de la app el QR se cierra; al volver hay que tocar "Mostrar QR" otra vez
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) ocultarQR();
    else if (perfil && perfil.estado !== "nuevo") revisarEstado(true);
  });
  window.addEventListener("pagehide", ocultarQR);

  iniciar();
})();
