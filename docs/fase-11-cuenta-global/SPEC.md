# Spec Fase 11 · Cuenta global: la libreta cifrada sincronizada con la wallet

- **Estado:** **Aprobado** el 2026-12-04 (`P-29`), con el pedido del usuario: "haz las dos" (la sincronía y que no se
  bloquee al cerrar Chrome), sobre lo que decidió el 3-dic (las claves solo en Bitwarden, sincronía cifrada en
  `agentpey.com/cuenta` con ingreso por wallet, que otra persona pueda usarla y confiar).
- **Rama base:** `main` · **Tareas:** T210 en adelante (la Fase 10 terminó en T209)
- **Repos:** el servidor y el panel servido viven aquí (`apps/web`); la extensión de Chrome y la fuente del panel viven en
  `~/agentes/cuenta-global` (`extension/`, `app/cuenta-global.html`, que `app/build-web.py` arma en `web/cuenta/`).

## 1. Objetivo

Cuenta global es una libreta de todas las cuentas de una persona (sitio, correo usado, fecha de creación, último ingreso,
si cobra y con qué tarjeta), que la extensión de Chrome llena sola al registrarse en un sitio. Las contraseñas **no** están
ahí: quedan en Bitwarden. La libreta se cifra en el dispositivo con una frase maestra (PBKDF2-SHA256 600.000 → AES-256-GCM).

Esta fase hace que la misma libreta esté en la extensión y en `agentpey.com/cuenta` de cualquier equipo, **sin que AgentPey
pueda leerla**: el servidor guarda solo el documento cifrado, a nombre de la wallet de Stellar que firma el ingreso.

## 2. Tareas

### T210 · Sincronía cifrada con ingreso por wallet

- [x] `POST /api/cuenta/sesion`: ingreso con la firma SEP-53 del desafío de `/api/wallet/challenge` (el mismo de todo
  AgentPey). Devuelve un token de 30 días; se guarda solo su SHA-256. `DELETE` lo cierra.
- [x] `GET/PUT /api/cuenta/boveda` con `Authorization: Bearer`: lee o reemplaza la libreta cifrada de esa wallet. Solo
  acepta el documento cifrado (`{v,kdf,salt,iv,ct,at}`, zod estricto, `ct` hasta 900 KB). Cada escritura nombra la
  revisión sobre la que se hizo; una escritura sobre una vieja recibe 409 y la revisión actual.
- [x] Postgres: `cuenta_sesiones` y `cuenta_bovedas` en la base del piloto (`DATABASE_URL`), creadas al primer uso.
- [x] Panel: "Conectar wallet", sincroniza al guardar, "Traer mi libreta con mi wallet" en un equipo nuevo, juntar dos
  libretas creadas aparte (con la frase de la nube), "Vincular la extensión" (le pasa el token por `postMessage` a la
  extensión, que solo lo acepta desde `https://agentpey.com/cuenta/`).
- [x] Extensión 0.2.0: sincroniza al guardar, al abrir y cada 15 minutos; juntar con frase; desvincular.
- [x] Juntar dos copias: por cuenta gana la editada más tarde (`mod`); una cuenta borrada (`borradas`) no vuelve si no se
  editó después; los datos personales igual.
- [x] Tests: `apps/web/src/cuenta-sync.test.ts` (8) y la prueba de punta a punta en Chrome ([evidencia](evidencia/T210.md)).
- [ ] En producción: el usuario vincula su extensión y abre el panel en otro equipo.

### T211 · No bloquear al cerrar Chrome (solo la extensión)

- [x] Opción "No bloquear al cerrar Chrome", apagada por defecto. Encendida, la llave queda también en el almacenamiento
  local de la extensión y se usa al abrir Chrome; "Bloquear" la borra igual. Apagada, no queda guardada.

### T212 · Ver la wallet en el panel

- [x] `GET /api/cuenta/wallet` (con la sesión de Cuenta global): saldos y últimos 15 pagos de la wallet de la sesión, leídos
  de Horizon testnet. Una cuenta que no existe todavía se dice así.
- [x] Panel: sección "Mi wallet" con saldos y movimientos, cada uno con su link a stellar.expert.

### T213 · Enviar un pago que firma la propia wallet

- [x] `POST /api/cuenta/pago/preparar`: arma la transacción **sin firmar** desde la wallet de la sesión. Destino G… o nombre
  `alguien*dominio` (SEP-2); XLM o USDC de testnet; nota opcional. Revisa saldo, que el destino exista (o lo crea con al
  menos 1 XLM) y que acepte USDC.
- [x] `POST /api/cuenta/pago/enviar`: reenvía a la red solo un sobre firmado con una sola operación de pago o creación de
  cuenta, cuya fuente es la wallet de la sesión. Cualquier otra cosa se rechaza.
- [x] Panel: "Revisar" muestra el resumen en palabras; "Firmar en mi wallet y enviar" pide la firma a Varial (Freighter) o
  xBull, comprueba que sea la misma wallet de la sesión, y muestra el link del pago. LOBSTR no se usa para firmar
  (firma para mainnet, `T143`).
- [x] Tests: `cuenta-wallet.test.ts` (6) y la prueba de punta a punta, ahora 19/19.
- [ ] En producción: el usuario ve su wallet y envía un pago de prueba en testnet firmado con Varial.

## 3. Qué queda fuera

- Recuperar la libreta sin la frase: no existe, a propósito.
- Código abierto, página de seguridad y Chrome Web Store (etapa 4).
- Mainnet: la wallet solo firma un mensaje; no hay transacciones.
