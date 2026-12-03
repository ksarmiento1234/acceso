# Sistema de acceso con QR — Guía de puesta en marcha

Tres apps web instalables en el celular, todas en la misma carpeta:

| Archivo | Para quién | Qué hace |
|---|---|---|
| `index.html` | Personas autorizadas | Solicitar acceso y mostrar el QR que cambia cada 30 s |
| `admin.html` | Administrador | Aprobar, rechazar y dar de baja; vincular al guardia |
| `guardia.html` | Guardia | Solo escanear y ver verde/rojo con foto y nombre |

Costo: **S/ 0** (GitHub Pages + plan gratuito de Supabase).

---

## Fase 1 — Probar en modo prueba (opcional, 10 min)

Con `js/config.js` vacío, todo funciona en un solo navegador sin internet.
Sirve para ver las pantallas y el flujo antes de configurar nada.

1. Publica la carpeta (Fase 3) o ábrela con un servidor local.
2. Abre `admin.html` → **Crear claves nuevas**.
3. Abre `index.html?navegador=1` → nombre + foto → **Enviar solicitud**.
4. Vuelve a `admin.html` → aprueba la solicitud con el código.
5. En `index.html` → **Revisar ahora** → **Mostrar QR**.

> En modo prueba el guardia necesita escanear desde otro dispositivo, así que la prueba real de la puerta se hace después de la Fase 2.

---

## Fase 2 — Base de datos gratuita (Supabase, 15 min)

1. Crea una cuenta en **supabase.com** y un proyecto nuevo (región: São Paulo es la más cercana a Perú).
2. Ve a **SQL Editor**, abre `supabase.sql`, cambia `CORREO_DEL_ADMIN@ejemplo.com` por el correo del administrador y presiona **Run**.
3. Ve a **Authentication → Users → Add user → Create new user**: el mismo correo y una contraseña segura. Marca **Auto confirm user**.
4. Ve a **Authentication → Sign In / Providers** y **desactiva "Allow new users to sign up"**, para que nadie más pueda crear cuentas.
5. Ve a **Project Settings → API** y copia **Project URL** y la clave **anon public**.
6. Pégalas en `js/config.js`:
   ```js
   SUPABASE_URL: "https://xxxx.supabase.co",
   SUPABASE_ANON_KEY: "eyJhbGciOi...",
   NOMBRE_LOCAL: "Nombre de tu local",
   ```

La clave *anon* puede ser pública: las reglas de la base de datos solo dejan escribir al administrador. Además, todo lo sensible va cifrado y firmado.

---

## Fase 3 — Publicar gratis (GitHub Pages, 10 min)

1. Crea una cuenta en **github.com**.
2. **New repository** → nombre `acceso` → **Public** → Create.
3. **Add file → Upload files** → arrastra **el contenido** de la carpeta (no la carpeta misma) → **Commit changes**.
4. **Settings → Pages** → *Source: Deploy from a branch* → *Branch: main / (root)* → Save.
5. En 1 o 2 minutos tu app estará en `https://TU-USUARIO.github.io/acceso/`.

Enlaces:
- Usuarios: `https://TU-USUARIO.github.io/acceso/`
- Administrador: `https://TU-USUARIO.github.io/acceso/admin.html`
- Guardia: `https://TU-USUARIO.github.io/acceso/guardia.html`

---

## Fase 4 — Activar al administrador (5 min)

1. En el celular del administrador abre el enlace de `admin.html` e **instálala** (Chrome: ⋮ → Instalar app · iPhone/Safari: Compartir → Agregar a pantalla de inicio).
2. Ábrela desde las apps e inicia sesión con el correo y la contraseña de la Fase 2.
3. Toca **Crear claves nuevas**.
4. Ve a **Ajustes → Descargar respaldo**, ponle una contraseña y guarda el archivo en tu correo o en Drive. **Es la única forma de recuperar el sistema si pierdes el celular.**

---

## Fase 5 — Vincular al guardia (2 min)

1. En el celular del guardia abre el enlace de `guardia.html` e instálala.
2. El administrador abre **Guardia → Mostrar QR de vinculación**.
3. El guardia toca **Escanear QR de vinculación**.
4. Listo: verás **"Lista al día"**. La lista se actualiza sola cada minuto y también funciona sin internet con la última versión guardada.

---

## Fase 6 — Registrar a las personas

1. Envía el enlace de usuarios por WhatsApp.
2. Cada persona instala la app, la abre desde sus apps, escribe su nombre, se toma la foto y toca **Enviar solicitud**.
3. Le aparece un **código de 4 dígitos**: te lo envía por WhatsApp.
4. En **Solicitudes** apruebas la que tenga ese mismo código.
5. En la puerta: la persona toca **Mostrar QR**, el guardia escanea y ve **verde con foto y nombre**.

---

## Uso diario

- **Dar de baja:** Administrador → Autorizados → Dar de baja. Deja de funcionar en menos de 1 minuto.
- **Cambio de celular:** la persona envía una solicitud nueva desde el celular nuevo; das de baja el anterior.
- **Si alguien borra la app**, pierde su clave y debe solicitar acceso otra vez.
- **Hora automática:** todos los celulares (sobre todo el del guardia) deben tenerla activada.

## Qué protege y qué no

| Situación | Resultado |
|---|---|
| Captura de pantalla o QR reenviado | Rechazado (vence en ~30 s y cada QR sirve una sola vez) |
| Instalar con el mismo enlace en otro celular | Le pide una solicitud nueva |
| QR modificado o inventado | "QR falsificado" |
| Persona dada de baja | "No autorizado" |
| Alguien presta su celular desbloqueado | **Lo detecta el guardia con la foto** |

## Mantenimiento

- **Supabase gratuito pausa el proyecto tras 7 días sin actividad.** Mientras el verificador del guardia esté abierto, se mantiene activo. Si se pausara, entra a supabase.com y presiona *Restore*.
- **Si cambias archivos**, sube la nueva versión a GitHub y cambia `VERSION` en `sw.js` (por ejemplo `acceso-v2`) para que los celulares la descarguen.
