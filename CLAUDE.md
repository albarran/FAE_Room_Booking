# Reserva de Espacios — FAE

Sistema de reserva de despachos y salas de reunión del Departamento de Fundamentos del Análisis Económico (UA).
Desarrollado inicialmente con Claude en claude.ai, continuable con Claude Code CLI.

---

## Arquitectura

### Stack
- **Frontend**: HTML/CSS/JS puro. Un único fichero `index.html`. Sin frameworks, sin build step.
- **Backend**: Google Apps Script desplegado como Web App (API REST).
- **Base de datos**: Google Sheets (3 pestañas: `users`, `bookings`, `allowlist`).
- **Hosting**: GitHub Pages, dos espejos sirviendo el mismo código y mismo backend:
  - `https://albarran.github.io/FAE_Room_Booking/` (cuenta `albarran`, origen)
  - `https://dfae-ua.github.io/FAE_Room_Booking/` (cuenta `dfae-ua`, mirror)

### Ficheros del repo
```
FAE_Room_Booking/
├── index.html              # Frontend (UI y lógica)
├── config.js               # CONFIG frontend: API, Client ID, ROOMS, SEMINARS
├── apps_script/
│   ├── Code.gs             # Backend Apps Script
│   ├── Config.gs           # CONFIG backend: SHEET_ID, ADMIN_EMAILS, Client ID...
│   └── appsscript.json     # Manifiesto Apps Script
├── .gitignore              # Excluye .clasp.json (script ID local)
├── CLAUDE.md               # Este fichero — contexto para Claude Code
├── SETUP.md                # Guía paso a paso para reproducir en otro repo
└── README.md               # Manual de usuario (no técnico)
```

**Toda configuración editable está en `config.js` y `apps_script/Config.gs`.**
Para reproducir en otro contexto: ver `SETUP.md`.

El backend (`apps_script/`) vive simultáneamente en este repo y en Google Drive.
Se sincronizan con [`clasp`](https://github.com/google/clasp).

---

## Google Sheet (base de datos)

**ID**: constante `SHEET_ID` de `apps_script/Config.gs`; la URL es `https://docs.google.com/spreadsheets/d/<SHEET_ID>/edit`
**Propietario**: pedro.albarran@gmail.com

⚠️ **IMPORTANTE — Seguridad**: la Sheet tiene acceso **Restringido** (solo el propietario).
Nunca cambiar a "Cualquiera con el enlace". El repo es público y el ID figura en
`Config.gs` y en el historial de git, así que la protección de los datos es ese
acceso restringido. No escribir en este repo nada que deba ser privado.

### Schema

**users**: `email | name | pass | session_token | session_expires | auth_type`
**bookings**: `room | date | start | end | email | note`
**allowlist**: `email`

- El acceso es solo con Google. La columna `pass` se conserva vacía porque el
  código direcciona `users` por índice de columna: no borrarla ni reordenar.
- `auth_type`: `google` en toda fila que ha entrado con Google. Las filas
  antiguas con `password` (o vacío) no pueden iniciar sesión y sus tokens
  se rechazan.
- `session_token`/`session_expires` los rellena `googleAuth`; `verifySession`
  los valida en cada request protegido y exige `auth_type=google`.
- Migración del schema antiguo (3 cols): ejecutar `migrateUsers()` una vez
  desde el editor de Apps Script.
- Contraseñas antiguas en texto plano: ejecutar `clearLegacyPasswords()` una
  vez desde el editor, siempre DESPUÉS de publicar el backend sin `login`. Vacía la columna `pass` sin borrar filas ni tocar las
  sesiones. Ninguna acción web la invoca.

---

## Google Apps Script (backend)

**URL del Web App**:
```
https://script.google.com/macros/s/AKfycby1-bZ0plQbpW6gTfgT0mdrYmf__zGfHNvQVMGhnZcT8iJ79MhUOBtrqNR6AxxkEZnC/exec
```

El código completo vive en `apps_script/Code.gs`. Para editarlo:

**Vía clasp (recomendado)** — edición local + git + push automático:
1. Editar `apps_script/Code.gs` en local.
2. `clasp push` → sube a Drive.
3. `clasp deploy --deploymentId <ID>` → publica en la URL `/exec`.
   (Ver "Despliegue con clasp" más abajo.)

**Vía editor web** (fallback):
1. Abrir la Sheet → Extensiones → Apps Script.
2. Pegar el contenido de `Code.gs`.
3. Guardar → Implementar → Administrar implementaciones → Nueva versión.
4. Si cambia la URL `/exec`, actualizar la constante `API` en `config.js`.

### Constantes a configurar en el Apps Script

```javascript
const SHEET_ID         = '<sheet-id>';
const ADMIN_EMAILS     = ['pedro.albarran@gmail.com'];
const GOOGLE_CLIENT_ID = '<...>.apps.googleusercontent.com';  // OAuth Client ID
const GOOGLE_AUTH_DOMAINS = ['gcloud.ua.es', 'gmail.com'];
const AUTO_ALLOWED_DOMAINS = ['gcloud.ua.es', 'gmail.com'];
```

### Endpoints

Todas las llamadas son POST con body JSON. Endpoints protegidos requieren
`sessionToken` (emitido por `googleAuth`) o, como fallback, `idToken` de Google en el body —
el backend los verifica server-side; no se acepta ya un `requester` desde el cliente.

| Action | Params | Auth | Descripción |
|--------|--------|------|-------------|
| `googleAuth` | `idToken` | público | Valida ID token Google, registra al usuario si es nuevo y devuelve `sessionToken` (7 días) |
| `logout` | `sessionToken` | público | Invalida la sesión actual |
| `getBookings` | `room?` | token | Lista reservas; `email` solo se devuelve al dueño o admin, el resto ve `userName` |
| `addBooking` | `room, date, start, end, note` | token | Reserva a nombre del caller verificado |
| `deleteBooking` | `room, date, start, end, email` | token | Borra (caller debe ser dueño o admin) |
| `getUsers` | — | token + admin | Lista usuarios |
| `deleteUser` | `email` | token + admin | Borra usuario y sus reservas |
| `getAllowlist` | — | token + admin | Lista emails autorizados |
| `addAllowlist` | `email` | token + admin | Añade email |
| `removeAllowlist` | `email` | token + admin | Quita email |

---

## Autenticación y permisos

- **Única vía de auth: Google Sign-In** (`@gcloud.ua.es`, `@gmail.com`): GSI client-side → ID token →
  backend valida en `https://oauth2.googleapis.com/tokeninfo` y comprueba `aud === GOOGLE_CLIENT_ID`.
  El backend **canjea el idToken por un `sessionToken` propio** (UUID v4, TTL 7 días,
  guardado en `users.session_token`) porque el idToken de Google caduca a la hora.
  - El frontend persiste el token en `localStorage['fae_session']`.
  - El login con email + contraseña y el registro se retiraron (acciones `login` y
    `register` eliminadas: sin sesión responden `No autenticado` y con sesión `Unknown action`).
- **Allowlist**: un email entra si es admin, si su dominio está en `AUTO_ALLOWED_DOMAINS`
  o si figura en la pestaña `allowlist`. En todos los casos el dominio debe estar
  además en `GOOGLE_AUTH_DOMAINS`.
- **Admin**: array `ADMIN_EMAILS` en `Config.gs`. Admin actual: `pedro.albarran@gmail.com`.
  Para añadir admins: modificar array + `clasp push` + `clasp deploy`.
- **Modelo de confianza**: el backend extrae el email del caller del token verificado,
  nunca del body. `addBooking` reserva siempre a nombre del caller verificado
  (el campo `email` del body se ignora).

### OAuth Client ID (Google Cloud Console)

1. https://console.cloud.google.com/ → proyecto (o crear uno).
2. APIs & Services → OAuth consent screen → External → rellenar nombre, soporte, etc.
   Añadir scope `email`, `profile`, `openid`. Add test users si está en modo Testing.
3. APIs & Services → Credentials → Create Credentials → OAuth client ID →
   Application type: **Web application**.
4. **Authorized JavaScript origins**:
   - `https://albarran.github.io` (producción)
   - `http://localhost:8000` (si pruebas en local)
5. Copiar el Client ID `<...>.apps.googleusercontent.com` y pegarlo en:
   - `apps_script/Config.gs` → constante `GOOGLE_CLIENT_ID`
   - `config.js` → constante `GOOGLE_CLIENT_ID`

---

## Despliegue con clasp

Setup inicial (una vez):
```bash
npm install -g @google/clasp     # requiere node ≥ 14
clasp login                       # abre OAuth Google
cd ~/Github/FAE_Room_Booking/apps_script
clasp clone <SCRIPT_ID>           # script ID está en la URL del editor Apps Script
# clasp crea .clasp.json (ignorado por git) con el script ID local
```

Editar y desplegar:
```bash
cd ~/Github/FAE_Room_Booking/apps_script
# editar Code.gs
clasp push                                # sube a Drive (sobrescribe el editor web)
clasp deployments                          # lista deployments existentes
clasp deploy --deploymentId <ID> -d "v2"  # actualiza el URL /exec con la versión nueva
```

El `<ID>` del deployment es estable: lo eligen la primera vez en
Apps Script editor → Deploy → New deployment → "Web app". Después
`clasp deploy --deploymentId <ID>` lo actualiza sin cambiar la URL.

---

## Espacios configurados

Definidos en el array `ROOMS` dentro de `config.js`:

| ID | Código | Nombre | Notas |
|----|--------|--------|-------|
| r1 | 0034PS066 | Ciencias Sociales 066 | Preferente para visitantes de seminarios. |
| r2 | 0034P2015 | Sala del café | Movimiento a las 9h y 13h. |
| r3 | 0036PS067 | Germán Bernacer 067 | — |
| r4 | 0034PS105 | Zulo | Solo emergencias. Sin ventanas. |

El array `BLOCKS` en `config.js` permite bloqueos de días enteros por rango
de fechas. Actualmente vacío (sep-2026: se retiró el bloqueo oct-nov de r1
para José Antonio Espín, que finalmente no viene este semestre).

## Seminarios bloqueados

Definidos en el array `SEMINARS` dentro de `config.js` (hardcoded, no en la Sheet).
Para añadir seminarios: editar el array `SEMINARS` en `config.js`.
El backend lee `SEMINARS` y `BLOCKS` del `config.js` publicado (`FRONTEND_CONFIG_URL` en `Config.gs`,
caché de 5 min) y rechaza las reservas que los pisen; no hay que desplegarlo al cambiar la lista.
Las entradas deben ser objetos planos con valores entre comillas simples o dobles, con las horas en dos cifras (`09:30`).

| ID | Espacio | Fecha | Horario | Ponente |
|----|---------|-------|---------|---------|
| — | r1 | 2026-06-03 | 14:30–16:00 | Gunes Gokmen |
| — | r1 | 2026-06-04 | 14:30–16:00 | Lukas Hack |
| — | r1 | 2026-06-11 | 14:30–16:00 | Marta Morazzoni |
| — | r1 | 2026-09-23 | 14:30–16:00 | Juan Vargas |
| — | r3 | 2026-10-14 | 14:30–16:00 | Olivier Marie |
| — | r3 | 2026-11-17 | 14:30–16:00 | Oskar Skans |

---

## Estado del frontend

### Pantallas
- `screen-login` — Login con Google
- `screen-overview` — Vista principal: Espacios (tarjetas) / Mes (4 espacios) / Semana (4 espacios)
- `screen-room` — Detalle de un espacio con vistas Día / Semana / Mes
- `screen-admin` — Panel admin: Usuarios / Reservas / Emails permitidos

### Estado global (`S`)
```js
S = {
  user: null,           // { email, name, isAdmin, authType }
  idToken: null,        // Google ID token (auth = 'google')
  sessionToken: null,   // session token propio (emitido por googleAuth)
  bookings: [],         // reservas de usuarios cargadas desde la Sheet
  userNames: {},        // cache email → nombre
  ovView: 'rooms',      // vista overview: 'rooms' | 'month' | 'week'
  ovMonth, ovYear,      // mes actual en overview
  ovWeekStart,          // Date del lunes de la semana en overview
  room: null,           // id del espacio activo ('r1'–'r4')
  roomView: 'month',    // vista room: 'day' | 'week' | 'month'
  roomMonth, roomYear,
  roomWeekStart,
  roomDay,              // string 'YYYY-MM-DD' para vista diaria
  selectedDate,         // fecha seleccionada (panel de reservas)
}
```

---

## Pendiente / Roadmap

- [x] Login con Google OAuth para `@gcloud.ua.es` y `@gmail.com`
- [x] Session tokens (sustituyen el `requester` falsificable)
- [x] Session token también para Google (canje en `googleAuth`; idToken caducaba a la hora)
- [x] Mostrar nombre en lugar de email en slots para usuarios no-admin
- [x] Auto-logout en cliente si el backend responde `No autenticado`
- [x] Escapado XSS (`esc()`) en todos los `innerHTML` con datos de usuario
- [x] `LockService` en `addBooking` (evita doble reserva por carrera)
- [x] El backend también rechaza reservas sobre seminarios y bloqueos
- [ ] Mover seminarios a la Sheet para gestión sin editar código
- [ ] Notificaciones por email al reservar/cancelar (Apps Script MailApp)
- [x] Retirada la vía de contraseña (`login`/`register`); solo Google
- [ ] Soporte para reservas recurrentes
- [ ] Exportar a .ics / Google Calendar

---

## Pruebas y trampas conocidas

```bash
cd ~/Github/FAE_Room_Booking
node tests/run.js && node tests/sem.js && node tests/vistas.js   # segundos; no tocan nada real
```

Ejecutan los `.gs` y el `index.html` reales contra una Sheet simulada. `run.js` cubre también
`FAE_Despachos_Compartidos`, que tiene que estar clonado al lado.

- La Sheet guarda «9:00» aunque el formulario envíe «09:00», y las horas se comparan como texto:
  leer siempre con `fmtTimeCell`/`fmtDateCell`, nunca la celda directa.
- `appendRow` interpreta `=`, `+`, `-`, `@` como fórmula: todo texto de usuario pasa por `plainText()`.
- Escribir o borrar filas, siempre bajo lock y con `SpreadsheetApp.flush()` antes de soltarlo.
- Backend y frontend se despliegan por separado: `apps_script/deploy.fish "mensaje"` y `git push`.
  Desplegar una versión nueva no actualiza otros despliegues activos (`clasp list-deployments`).
- El push a `dfae-ua` puede tardar unos 2 minutos sin mostrar nada (`gh` espera al llavero): no cortarlo.
- Por decisión de Pedro (2026-12-26), entra cualquier cuenta de Gmail y se puede reservar una hora ya
  pasada del día en curso.

---

## Cómo desplegar cambios

```bash
cd ~/Github/FAE_Room_Booking
git add RUTAS
git commit -m "descripción del cambio"
git push origin main
# GitHub Pages actualiza en ~1 minuto (en ambos espejos)
```

---

## Mirror dfae-ua + push doble

El repo se publica simultáneamente en dos cuentas GitHub para que la URL
visible sea `dfae-ua.github.io` (cuenta departamental) y siga existiendo
`albarran.github.io` (cuenta personal del responsable).

### ⚠️ Regla de oro

**Todo el trabajo se hace en `albarran`. `dfae-ua` es un mirror pasivo.**

- Edita siempre en local (cualquier máquina con el clone de `albarran`),
  haz commit y `git push origin main`. El push doble actualiza los dos
  repos en GitHub a la vez.
- **Nunca** edites ficheros directamente en `github.com/dfae-ua/...` (ni
  vía UI web, ni vía PRs aceptados en `dfae-ua`). Esos cambios no llegan
  a `albarran` y rompen el espejo.
- **Nunca** clones desde `dfae-ua` para trabajar — clona siempre desde
  `albarran` (los remotes documentados abajo asumen ese origen).
- Si alguna vez los dos repos divergen (no debería pasar): fuerza el
  estado de `albarran` sobre `dfae-ua` con
  `git push https://github.com/dfae-ua/FAE_Room_Booking.git main --force`.

- Cuentas:
  - `albarran` → repo `albarran/FAE_Room_Booking` → Pages `https://albarran.github.io/FAE_Room_Booking/`
  - `dfae-ua` (email `pedro.albarran.ua@gmail.com`) → repo `dfae-ua/FAE_Room_Booking` → Pages `https://dfae-ua.github.io/FAE_Room_Booking/`
- Backend único: ambos frontales llaman al mismo Apps Script (`API` en `config.js`).
- OAuth: el Client ID tiene como Authorized JavaScript origins
  `https://albarran.github.io` **y** `https://dfae-ua.github.io`.

### Cómo se configura el push doble

`gh auth status` debe listar las dos cuentas autenticadas (`albarran` por
SSH, `dfae-ua` por HTTPS+token — la misma SSH key no se puede registrar en
dos cuentas, por eso `dfae-ua` va por HTTPS).

⚠️ **`albarran` debe quedar como cuenta activa de gh** (es la cuenta
habitual para todo lo demás; `dfae-ua` solo se usa para este mirror).
El helper estándar de gh (`gh auth setup-git`) solo entrega el token de la
cuenta *activa*, así que el push al mirror usa un credential helper
por-repo que pide explícitamente el token de `dfae-ua` con
`gh auth token --user dfae-ua` (funciona sin cambiar la cuenta activa).

El remote `origin` apunta a `albarran` para `fetch`, y a **ambos** repos
para `push` (`pushurl` múltiple). El pushurl del mirror lleva el usuario
incrustado (`dfae-ua@`) para que git seleccione el helper correcto:

```bash
gh auth setup-git --hostname github.com   # helper gh para HTTPS en general
git remote set-url --add --push origin git@github.com:albarran/FAE_Room_Booking.git
git remote set-url --add --push origin https://dfae-ua@github.com/dfae-ua/FAE_Room_Booking.git
git config --local credential.'https://dfae-ua@github.com'.helper \
  '!f() { test "$1" = get || exit 0; echo username=dfae-ua; printf "password=%s\n" "$(gh auth token --user dfae-ua)"; }; f'
```

Tras esto, `git push origin main` actualiza los dos repos a la vez,
con `albarran` como cuenta activa. Si el push al mirror devuelve 403,
comprueba `gh auth status` (la sesión de `dfae-ua` puede haber caducado:
`gh auth login` de nuevo con esa cuenta).

### Reproducir el setup en otra máquina (p.ej. `hpfae19`)

⚠️ La configuración de remotes vive en `.git/config` y **no se clona**.
Hay que repetir el setup en cada máquina:

```bash
gh auth login --hostname github.com --git-protocol ssh --web    # cuenta albarran (SSH ya añadida)
gh auth login --hostname github.com --git-protocol https --web  # cuenta dfae-ua (HTTPS+token)
gh auth switch --user albarran            # albarran queda como cuenta activa
gh auth setup-git --hostname github.com
cd ~/Github
git clone git@github.com:albarran/FAE_Room_Booking.git
cd FAE_Room_Booking
git remote set-url --add --push origin git@github.com:albarran/FAE_Room_Booking.git
git remote set-url --add --push origin https://dfae-ua@github.com/dfae-ua/FAE_Room_Booking.git
git config --local credential.'https://dfae-ua@github.com'.helper \
  '!f() { test "$1" = get || exit 0; echo username=dfae-ua; printf "password=%s\n" "$(gh auth token --user dfae-ua)"; }; f'
git remote -v   # verifica los dos pushurl
```

## Cómo continuar con Claude Code

```bash
cd ~/Github/FAE_Room_Booking
claude
# Claude Code leerá CLAUDE.md automáticamente y tendrá todo el contexto
```
