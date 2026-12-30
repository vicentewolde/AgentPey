# Revisión: partner-api, partner-sdk, ap2, ucp-stellar, resolve + configuración y entrega

Rama revisada: `revision-29dic` (= origin/main). Solo lectura; no se ejecutó nada contra red ni bases de datos. Ningún valor secreto aparece en este informe.

Alcance leído a fondo: `packages/partner-api/src/*`, `packages/partner-sdk/src/index.ts`, `packages/ap2/src/{verify,sd-jwt,checkout,schemas,keys,jcs}.ts`, `packages/ucp-stellar/src/{checkout,payers,amount,wire}.ts`, `packages/resolve/src/*`, y los puntos de `apps/web/src/partner-routes.ts` y `packages/directory/src/directory.ts` que ejecutan esas piezas. Más `render.yaml`, `.github/workflows`, `.gitignore`, `.env*.example`, `package.json`, `scripts/` (muestreo dirigido) y un escaneo de secretos de todos los archivos versionados.

Resumen de lo que está BIEN (para no repetirlo como hallazgo): las API keys se guardan como sha256 (192 bits de entropía, `ap_test_` + 24 bytes), se buscan por hash en índice y se comparan con `timingSafeEqual`; los 404 uniformes para recursos de otro partner están aplicados en todas las rutas leídas; el scope check es plano y exacto; el limitador de tasa falla cerrado en rutas costosas; la firma de webhooks usa HMAC + `timingSafeEqual` + ventana de 5 min; el verificador SD-JWT fija la clave por el que verifica (no por el token), verifica firma antes de divulgaciones y rechaza divulgaciones sobrantes, `alg` distinto, `_sd_alg` distinto y claves `__proto__`; el árbitro recibe reclamo y respuesta como JSON citado con `<` escapado, el monto se acota con `boundProposal` y el contrato lo vuelve a acotar; el dinero va en `bigint`; no hay `any` ni `throw new Error` genéricos en los paquetes de mi área (solo `UcpStellarError`/`AgentPassError`).

---

## Resumen de severidades

| Severidad | Cantidad |
|---|---|
| CRITICA | 0 |
| ALTA | 2 |
| MEDIA | 7 |
| BAJA | 9 |
| No verificados | 4 |

---

## ALTA

### PAR-01 · Idempotencia con carrera: dos `POST /v1/purchases` simultáneos con la misma clave pagan dos veces
- **Archivos:** `apps/web/src/partner-routes.ts:335-350` (`respondOrCache`), `:489-541` (`handleCreatePurchase`); `packages/partner-api/src/idempotency.ts:75-100`; `packages/directory/src/directory.ts:1118-1143`.
- **Qué pasa (llano):** la idempotencia funciona en tres pasos separados: (1) mirar si la clave ya existe, (2) ejecutar la compra, (3) guardar la respuesta. Nada "reserva" la clave en el paso 1. Si el partner reintenta (timeout de red, doble clic, un job duplicado) mientras la primera petición aún está pagando en Stellar, la segunda también ve "no existe" y paga otra vez. El `ON CONFLICT DO UPDATE` del paso 3 incluso deja que la segunda respuesta pise a la primera, así que ni siquiera queda rastro de que hubo dos.
- **Cómo se explota/falla:** un cliente que reintenta en paralelo (o un atacante con una key robada, que igual solo puede gastar dentro del Mandato) duplica pagos. El tope `perTx/perDay` del Mandato lo acota, pero dentro del tope es doble gasto real del tenant, justo lo que `Idempotency-Key` promete evitar. Además, si el proceso cae después de pagar y antes del paso 3 (o `createPurchase` falla tras `executePurchase`), el reintento paga de nuevo, y `respondOrCache` guarda como 500 un pago que sí ocurrió.
- **Arreglo:** reservar la clave de forma atómica antes de ejecutar (`INSERT ... ON CONFLICT DO NOTHING` con estado `in_progress`; si ya existe y está en curso devolver 409 `IdempotencyKeyInProgress`; actualizar a `done` con la respuesta al terminar). En caso de fallo después de `executePurchase`, registrar la compra de forma que el reintento la encuentre en vez de volver a pagar. Cambiar `DO UPDATE` por `DO NOTHING` y devolver la fila existente.
- **Test sugerido:** con un `directory` en memoria y un `executePurchase` que espera una promesa, lanzar dos `handleCreatePurchase` con la misma clave y comprobar que `executePurchase` se llama una sola vez.

### PAR-02 · El secreto del webhook queda en claro en la tabla de idempotencia (y se reenvía en cada reintento)
- **Archivos:** `apps/web/src/partner-routes.ts:664-695` (`handleCreateWebhookEndpoint` dentro de `respondOrCache`), `:335-350`; `packages/directory/src/directory.ts:1131-1138` (guarda `response_body` completo como JSON).
- **Qué pasa:** la respuesta de crear un endpoint contiene `secret` (el secreto con que se firman todos los eventos). La doc dice "se devuelve una sola vez, como una API key". Pero `respondOrCache` guarda el cuerpo completo en `directory_idempotency`, y un reintento con la misma `Idempotency-Key` (dentro de 24 h, y la fila no se purga nunca: `IDEMPOTENCY_TTL_MS` solo se mira al leer) vuelve a devolver el secreto. Una API key se guarda solo como hash; este secreto queda en una tabla de propósito general, sin cifrar, que también ve cualquier backup/consulta de soporte.
- **Cómo se explota:** lectura de la base (backup, SQL injection futura, acceso de soporte) entrega los secretos de todos los endpoints creados, con los que se pueden falsificar eventos firmados hacia los partners. Además contradice la promesa "única copia" del SDK (`partner-sdk/src/index.ts:76-85`).
- **Arreglo:** no cachear respuestas que llevan secretos (guardar `secret: null` en el registro de idempotencia y responder 409 o la versión sin secreto en el replay), y/o cifrar `secret` en `directory_webhook_endpoints` con la clave maestra como se hace en Vitrinee (`secret-box.ts`). Agregar un job que borre filas de idempotencia vencidas.
- **Test sugerido:** crear endpoint con clave X, reintentar con X, y comprobar que la segunda respuesta no contiene `secret` y que `findIdempotentResponse(...).responseBody` no lo incluye.

---

## MEDIA

### PAR-03 · Errores no tipados se devuelven al partner con su texto interno y además se cachean 24 h
- **Archivos:** `packages/partner-api/src/envelope.ts:23-28` (`message: String(error)`); `apps/web/src/partner-routes.ts:341` (`.catch` cachea cualquier error, incluidos 5xx).
- **Qué pasa:** cualquier excepción que no sea `AgentPassError` (un fallo de `pg`, un `TypeError`, un `ECONNREFUSED`) sale al partner como `message: String(error)`, con host de base de datos, nombre de tabla o fragmentos de SQL. Y como `respondOrCache` guarda el resultado, un error transitorio (timeout a Postgres/Stellar) queda "pegado" 24 h para esa clave: el reintento correcto recibe el mismo 500.
- **Arreglo:** para no-`AgentPassError` devolver mensaje fijo ("internal error") y registrar el detalle solo en el log; no cachear respuestas 5xx (ni 429) en idempotencia.
- **Test sugerido:** `toErrorEnvelope(new Error("connect ECONNREFUSED 10.0.0.5:5432"))` no debe contener el mensaje original.

### PAR-04 · Verificación TLS de Postgres desactivada cuando no hay CA configurada (y siempre en Vitrinee)
- **Archivos:** `packages/vault/src/postgres-vault.ts:116-119`; `packages/vitrinee-gateway/src/platform/postgres.ts:73` (siempre `rejectUnauthorized: false` salvo localhost); `scripts/loadtest-perday.ts:151`.
- **Qué pasa:** la conexión cifra pero no verifica quién responde, así que un atacante en el camino (o un DNS envenenado) puede hacerse pasar por la base y leer/alterar todo (directorio de partners, hashes de API keys, bóveda, secretos de comercios cifrados con `VITRINEE_MASTER_KEY` que viajan en la misma conexión). En el vault hay opción `POSTGRES_CA_CERT`, en el gateway de Vitrinee no hay opción alguna.
- **Arreglo:** exigir `POSTGRES_CA_CERT` en producción (fallar al arrancar si falta y `NODE_ENV=production`) y soportarlo también en `vitrinee-gateway`.
- **Test sugerido:** `createVitrineePool("postgres://u:p@db.example/x")` con `POSTGRES_CA_CERT` definido debe producir `ssl.rejectUnauthorized === true`.

### PAR-05 · "Confirmación humana" del veredicto es copiar y pegar con la misma llave del árbitro
- **Archivos:** `scripts/resolve.ts:643` (imprime el comando con el hash ya puesto), `:770-800` (`execute`), `:322/571/773` (la misma `RESOLVE_ARBITER_SECRET_KEY` decide, firma y ejecuta); `packages/resolve/src/decide.ts`.
- **Qué pasa:** el documento (`E-18`) dice que una persona confirma antes de pagar. En la práctica `decide` imprime el comando completo con `--confirm <hash>`, y `execute` solo compara ese hash con el archivo local `verdict` que escribió el propio `decide`. Cualquiera con la llave del árbitro en `.env.local` (o un agente con acceso al shell) ejecuta el pago sin revisar nada; la comprobación es contra un archivo local, no contra algo que la persona haya firmado. No hay separación entre quien propone y quien libera.
- **Cómo falla:** un agente de IA con acceso al terminal (esta misma herramienta) puede encadenar `decide` + `execute` con la salida del primero. El LLM-árbitro no puede mover dinero solo, pero el flujo humano es un trámite.
- **Arreglo:** que la confirmación venga de una firma distinta (la llave de la persona, o una frase que no se imprima en el comando sugerido, o que el contrato exija una segunda firma); como mínimo, que `execute` no acepte el hash si el archivo `verdict` fue modificado/creado en el mismo proceso y que exija una confirmación interactiva (`--confirm` solo con TTY).
- **Test sugerido:** `execute` con hash correcto pero sin la marca de aprobación humana debe lanzar `ResolveConfirmationMismatch`.

### PAR-06 · Sin CI para el monorepo: `pnpm check` no corre en ningún pull request
- **Archivo:** `.github/workflows/vitrinee.yml` (único workflow, con filtro `paths` de Vitrinee).
- **Qué pasa:** los 5 paquetes de mi área, los contratos Rust `policy-rail`/`purchase-escrow`, y `apps/web` no tienen ninguna comprobación automática; todo depende de que el revisor/humano corra `pnpm check` a mano. Cada push a `main` despliega a Render sin pasar por una puerta. Los snapshots `contracts/policy-rail/test_snapshots/*` aparecen modificados en el árbol de trabajo (ruido de `cargo test`), señal de que tampoco hay verificación de contratos en CI.
- **Arreglo:** un workflow `check.yml` con `pnpm install --frozen-lockfile && pnpm check` (+ `cargo test` de `contracts/`), y proteger `main`.
- **Test sugerido:** no aplica (infraestructura).

### PAR-07 · `pay()` acepta cualquier activo que la tienda declare si el llamador no pasa `asset`; `maxAmount` se compara sin conocer el valor del activo
- **Archivo:** `packages/ucp-stellar/src/checkout.ts:132-135` (doc de `asset`), `:488-497`.
- **Qué pasa:** el perfil de la tienda (que la propia tienda escribe) define `pay_to` y `asset`; `readCheckout` solo comprueba que el checkout coincida con ese perfil, es decir, la tienda se valida contra sí misma. `maxAmount` se compara en unidades atómicas (7 decimales) sin saber qué activo es: `"5.00"` son 5 USDC o 5 de un token cualquiera que valga más. Con `asset` omitido, una tienda maliciosa puede pedir 5.00 de otro token de la cuenta pagadora. En el agente de AgentPey el Mandato lo frena, pero el SDK publicado en npm (`@agentpey/ucp-stellar`) se anuncia para terceros.
- **Arreglo:** hacer `asset` obligatorio (o por defecto USDC testnet) y documentarlo en el README como requisito de seguridad.
- **Test sugerido:** `pay()` sin `asset` contra un checkout en un contrato distinto de USDC debe lanzar `InvalidProduct`.

### PAR-08 · El SDK de ucp-stellar usa `fetch` sin tiempo límite, sin tope de tamaño y siguiendo redirecciones
- **Archivo:** `packages/ucp-stellar/src/checkout.ts:196-212` (`caller`).
- **Qué pasa:** `fetchImpl(url, {...})` sin `signal`/`AbortSignal.timeout`, sin `redirect: "error"` y con `res.json()` sin límite. Una tienda lenta o hostil deja colgado al agente indefinidamente (incluso después de firmar el pago en `complete`, que es el peor momento para colgar), o responde con un JSON de varios GB. Otras partes del repo sí usan `redirect: "error"` y timeout (`apps/web/src/ucp-webhooks.ts:146`, `packages/webhooks/src/index.ts:110`), así que aquí es una omisión, no una decisión.
- **Arreglo:** `signal: AbortSignal.timeout(options.timeoutMs ?? 15_000)`, `redirect: "error"`, y leer el cuerpo con tope (p. ej. 1 MB).
- **Test sugerido:** `fetch` falso que nunca resuelve debe hacer que `quote()` falle con `NetworkError` dentro del plazo.

### PAR-09 · `maxTimeoutSeconds` lo fija la tienda y define cuánto vive la autorización firmada de la rail
- **Archivos:** `packages/ucp-stellar/src/wire.ts:84-92` (`maxTimeoutSeconds: z.number().int().positive()` sin tope), `packages/ucp-stellar/src/payers.ts:218-219` y `:233` (`expiration: maxLedger`).
- **Qué pasa:** el dueño de la `policy_rail` firma una entrada de autorización que caduca en el ledger `actual + maxTimeoutSeconds/ledgerSeconds`. Un valor enorme (p. ej. 10^9 s) produce una autorización válida por años. Si la tienda se queda con la transacción firmada y no la liquida de inmediato (o la liquida más tarde), el pago sigue siendo ejecutable: una autorización firmada es de hecho un cheque con la fecha que escribe el beneficiario. El límite `perTx/perDay` de la rail lo acota, pero no el tiempo.
- **Arreglo:** acotar en el esquema (p. ej. `.max(300)`) y en `railPayload` usar `Math.min(maxTimeoutSeconds, 300)`.
- **Test sugerido:** esquema `requirementsSchema` rechaza `maxTimeoutSeconds: 31_536_000`.

---

## BAJA

### PAR-10 · `verifyEvidenceRead` no comprueba la expiración (depende de que todo llamador lo haga)
- `packages/resolve/src/evidence.ts:126-133`. Hoy solo `packages/vitrinee-gateway/src/disputes.ts:284` lo usa y sí valida `exp` y su tope de 15 min. Un segundo llamador futuro que olvide ese chequeo aceptaría enlaces eternos. Arreglo: aceptar `now` y rechazar `expiresAt < now || expiresAt > now + EVIDENCE_READ_MAX_SECONDS` dentro de la propia función. Test: enlace con `expiresAt` en el pasado devuelve `false`.

### PAR-11 · El enlace de lectura de evidencia es reutilizable durante sus 15 minutos y no se liga a método/IP
- `evidence.ts:105-117`. Documentado como aceptable ("un enlace filtrado muere pronto"). Solo se anota: un `nonce` de un solo uso lo cerraría.

### PAR-12 · SDK de partner permite `http://` a cualquier host con la API key en la cabecera
- `packages/partner-sdk/src/index.ts:95-107` (`parseBaseUrl`). Un `baseUrl` mal copiado (`http://api.partner.test`) manda `Authorization: Bearer ap_test_...` en claro. Arreglo: aceptar `http:` solo para `localhost`/`127.0.0.1`/`*.localhost`, como hace `storeUrlSchema` de ucp-stellar. Test: `createPartnerClient({baseUrl:"http://example.com", apiKey:"x"})` lanza `ConfigError`.

### PAR-13 · `new URL(path, baseUrl)` descarta el prefijo de ruta del `baseUrl`
- `partner-sdk/src/index.ts:176` y `:200`. Con `baseUrl = "https://host/api"` y `path = "/v1/tenants"` la URL resultante es `https://host/v1/tenants` (se pierde `/api`). Arreglo: normalizar `baseUrl` con `/` final y usar rutas relativas sin `/` inicial. Test: `baseUrl` con prefijo debe conservarlo en la URL de `fetch` falso.

### PAR-14 · Cobertura incompleta de rangos privados en `webhook-url.ts`
- `packages/partner-api/src/webhook-url.ts:60-72`, `:77-91`. IPv4: falta `198.18.0.0/15`. IPv6: no se cubren `64:ff9b::/96` (NAT64), `2002::/16` (6to4 con IPv4 privado incrustado), `100::/64` ni la forma compatible `::7f00:1`. La entrega ya re-resuelve y rechaza, así que el riesgo real es bajo (Render/Node no rutea NAT64 hacia adentro), pero es una lista "auditable" que debería ser completa. Test: `isPrivateAddress("64:ff9b::7f00:1")` y `isPrivateAddress("198.18.0.1")` deben ser `true`. La carrera de DNS-rebinding entre la resolución y la conexión ya está documentada en el propio archivo.

### PAR-15 · `canonicalize` ordena con `localeCompare` (depende del locale del proceso)
- `packages/partner-api/src/idempotency.ts:49`. El hash del cuerpo de idempotencia podría diferir entre procesos con ICU/locale distintos y producir falsos `IdempotencyKeyConflict`. Arreglo: comparar por unidades de código (`a < b ? -1 : a > b ? 1 : 0`, como ya hace `ap2/src/jcs.ts`). Test: dos claves con acento/mayúsculas se ordenan igual bajo `LC_ALL` distintos.

### PAR-16 · `return_url` permite orígenes `http:`
- `packages/partner-api/src/return-urls.ts:36-41` y `originOf`. Un partner puede registrar `http://...` y la persona vuelve por canal sin cifrar tras firmar. Aceptable en desarrollo; en producción conviene exigir `https` salvo localhost. Test: `returnOriginSchema.safeParse("http://shop.example")` falla.

### PAR-17 · Cadena AP2 cerrada: sin registro de "ya usada" (anti-replay lo debe aportar el llamador)
- `packages/ap2/src/checkout.ts:226-262`. La cadena `open~~close` se liga a `aud` y `nonce` (id del checkout) y a una ventana de `AP2_CLOCK_SKEW_SECONDS`, lo cual es correcto, pero la función no guarda "ya vista". Dentro de la ventana, el mismo `open~~close` presentado dos veces al mismo checkout es válido las dos veces. Depende de que el negocio rechace un `complete` repetido del mismo checkout (lo hace por su propia idempotencia). Anotar en la doc de `verifyCheckoutMandateChain` que el anti-replay es del llamador. Tampoco revisa la revocación del Mandato de origen (documentado en `verify.ts:15-19`).

### PAR-18 · Higiene de archivos versionados
- `apps/mcp/wallets.testnet.json:12-13,23-24,34-35`: guarda `credential` y `mandate` (JWS firmados) de agentes de prueba. No son llaves ni permiten firmar por sí mismos (la autorización exige la llave del agente), pero son documentos de autorización vivos en el repo; si el repo se hace público, quedan expuestos hasta su vencimiento/revocación. Confirmar que sean de testnet y revocables.
- `packages/vitrinee-gateway/src/test/tls/profile-test.key`: llave privada de prueba para TLS de tests. Verificar que no se use fuera de tests (el escáner la marca como "private key").
- `scripts/signaldesk-setup.ts:75` hace `appendFile` a `.env.local` sin fijar modo 0600 (si el archivo no existe lo crea con umask por defecto); `bootstrap.ts` sí escribe en modo 600 vía `writeEnvFile`. Usar el mismo helper.

---

## No verificados (leídos pero sin poder confirmar sin ejecutar o fuera de mi alcance)

- **NV-1:** `STATUS_BY_CODE` en `apps/web/src/partner-routes.ts` mapea los códigos de error a HTTP; no se auditó que `RateLimited`→429, `ScopeNotGranted`→403, `RateLimiterUnavailable`→503 estén todos presentes (un código ausente cae a 500 y se cachea por PAR-03).
- **NV-2:** el contrato `purchase-escrow` y `agent-resolve` (Rust) no se revisaron: la afirmación "el contrato acota el reembolso ≤ bloqueado" y "quién puede ejecutar el veredicto on-chain" se tomó de los comentarios de `verdict.ts`/`resolve.ts`. Otro revisor de contratos debería confirmarla.
- **NV-3:** ausencia de límite de tamaño de cuerpo en las rutas `/v1` (se vio `max()` en los esquemas zod pero no la lectura del cuerpo HTTP en `apps/web/src/server.ts`); un cuerpo gigante podría agotar memoria antes de validar.
- **NV-4:** la protección anti fuerza bruta de claves inválidas: `authorizeRequest` no cuenta peticiones no autenticadas (el limitador es por key). Una avalancha de claves inválidas bien formadas golpea Postgres una vez por petición. Hay que mirar si el gateway/Render aplica un límite por IP.

---

## Escaneo de secretos (todos los archivos versionados, `git ls-files`)

- Llaves secretas Stellar (`S` + 55 base32): 3 coincidencias en `apps/agent/src/catalog/ids.test.ts:51,139` y `packages/partner-api/src/resources/purchases.test.ts:42`; se comprobó con el validador de `StrKey` (sin red) que **ninguna es una semilla válida** (son cadenas de prueba para el caso "una semilla no es una dirección"). Sin hallazgo.
- JWT (`eyJ...`): `apps/mcp/wallets.testnet.json` (6 líneas, credenciales/mandatos firmados, ver PAR-18); `docs/fase-6-.../evidencia/T103-ord_muektgpgee1ebc73e5.json:1` y `docs/fase-8-.../T131/suite-base/idempotency_test.py.log:31` (evidencia con recibos/documentos firmados públicos). Sin llaves.
- Claves de API de proveedores (`sk-`, `re_`, `whsec_`, `AKIA`, `ghp_`, `xox*-`, `AIza`): 0 coincidencias.
- Llaves privadas PEM: 1, `packages/vitrinee-gateway/src/test/tls/profile-test.key` (fixture de test).
- Contraseñas en URL / cadenas de conexión con credenciales: 0.
- Historial (`git log --all --diff-filter=A --name-only`): solo se agregaron `.env.example` y `profile-test.key` entre los nombres sospechosos. Nunca se añadió un `.env.local`/`.env.vitrinee.local`/`*.pem`.
- `.gitignore`: ignora `.env`, `.env.local` y `.env.*.local` (cubre `.env.vitrinee.local`). No ignora `.env.production`/`.env.staging`/`.env.vitrinee` (sin punto `.local`): añadir `.env.*` con excepción `!.env*.example`. Los dos `.env*.example` tienen todos los valores secretos vacíos.
- `render.yaml`: todos los secretos están con `sync: false`; los valores en claro son direcciones públicas (cuentas `G...`, contratos `C...`, wasm hash). Sin hallazgo. `COREPACK_INTEGRITY_KEYS: ""` desactiva la verificación de firma de Corepack en el build (documentado en el archivo; riesgo de cadena de suministro aceptado).
- Scripts: no se encontró ningún `console.log` de llaves secretas salvo `create-partner.ts:70` y `issue-api-key.ts:186`, que imprimen el secreto de la API key recién emitida una sola vez a propósito. No hay llaves hardcodeadas ni referencias a mainnet en `scripts/`. `bootstrap.ts` escribe `.env.local` en modo 600 y no imprime semillas.

---

## Documentación desactualizada

| Dónde | Dice | Realidad |
|---|---|---|
| `CLAUDE.md` (tabla de lectura) y `AGENTS.md` | Terminan en Fase 10 / Fase 9 como la última; no mencionan la Fase 11 | Existe `docs/fase-11-cuenta-global/SPEC.md` y los últimos commits son "Cuenta global" (#200-#203). Falta la fila de Fase 11 y su `DECISIONES`. |
| `CLAUDE.md` § "Vitrinee: lo imprescindible", regla 5 | "El deploy vivo de Vitrinee sale todavía del repo viejo `vicentewolde/Vitrinee`. No archivarlo hasta T102" | `render.yaml` ya sirve `vitrinee.agentpey.com` y `*.vitrinee.agentpey.com` desde el gateway de este repo (T102/T103). La regla está vencida. |
| `CLAUDE.md` regla 5 (alcance) | Fase 10 entra en alcance "solo si el capítulo aprueba el Instaward", sprint 11-nov→10-dic | La tabla del mismo archivo dice Fase 10 cerrada el 2026-12-03. Contradicción interna. |
| `CLAUDE.local.md` | "la Fase 9 es la única abierta"; trabajar en `~/dev/AgentPay` | Fases 9 y 10 están cerradas y hay Fase 11; en este equipo (Dell) el repo vive en `/home/vicentewolde/agentes/AgentPay`, no en `~/dev/AgentPay`. Lo mismo en `AGENTS.md` (líneas 14-15, 144: `~/dev/AgentPay-codex`). |
| `CLAUDE.md` § Comandos | "`rustup` viene de Homebrew ... `/opt/homebrew/opt/rustup/bin`" | Es del Mac; en el Dell (Linux) no existe esa ruta. Aclarar por máquina. |
| `CLAUDE.md` "Al cerrar cada hito" 5 | `pnpm run exp:sync` pausado | Correcto, pero el script y la mención en `README`/skills siguen en `package.json:57`; limpiar o marcar. |
| `README.md` § Evidence | "As of 2026-10-09 ... 26 purchases, 3 test stores" | Datos de hace casi tres meses; `scripts/prod-check.ts` dice que Bazar Cordillera y MycoKit salieron del directorio el 2026-11-20 y solo queda `agentcommerce`. Actualizar la fecha o enlazar solo `/api/live`. |
| `.github/workflows/vitrinee.yml` (comentario) | "el resto de AgentPey no tiene CI todavía" | Sigue siendo cierto (ver PAR-06), pero el comentario cita `P-12` de hace meses; ya no es una decisión de "no tocar", es deuda. |
| `packages/partner-sdk/src/index.ts:46-50` | "No hay `createPurchase` aquí todavía; es una brecha rastreada" | Sigue faltando, pero `POST /v1/purchases` ya se usa en producción desde T75; actualizar con el ticket que lo cierre. |
| `packages/partner-api/src/webhooks.ts` (cabecera) | Habla de "T49 o más tarde" para decidir cuándo se emiten eventos | Ya emitidos en T94 (`DELIVERABLE_WEBHOOK_EVENT_TYPES`); cabecera histórica engañosa. Header de firma se llama `agentpay-signature` aunque el producto es AgentPey (renombrar rompería a integradores; documentarlo). |

---

## Estado de los arreglos

Rama `cc/fix-partner-config`. Los tests `it.fails(... REVISION-29DIC PAR-xx)` de estos hallazgos pasaron a `it`; se agregaron tests donde no había.

| Id | Estado | Detalle |
|---|---|---|
| PAR-01 | ARREGLADO (parcial, ver nota) | `respondOrCache` reserva la clave en el proceso antes de ejecutar: el segundo `POST /v1/purchases` concurrente recibe 409 `IdempotencyKeyInProgress` y no paga; se vuelve a leer el registro tras reservar. Si el pago se liquidó pero `createPurchase` falla, se responde y se cachea `PurchaseRecordFailed` (500) para esa clave, así el reintento no paga de nuevo. **Nota:** la reserva es por proceso. Con varias instancias hace falta la reserva atómica en SQL (`INSERT ... ON CONFLICT DO NOTHING` con estado `in_progress`) en `packages/directory`, que se dejó al arreglo de COM-01 (tarea del otro agente, no se tocó). |
| PAR-02 | ARREGLADO | El cuerpo que se guarda en `directory_idempotency` lleva `secret: null`; el replay de la creación de un endpoint ya no devuelve el secreto. No se agregó cifrado de `directory_webhook_endpoints.secret` ni el job que purga filas vencidas (requieren migración de base de datos y la clave maestra: decisión del dueño). |
| PAR-03 | ARREGLADO | `toErrorEnvelope` responde `internal error` para errores no tipados (el detalle va a `console.error`); 5xx y 429 ya no se cachean en idempotencia. |
| PAR-04 | ARREGLADO (parcial) | `vitrinee-gateway` ahora acepta `POSTGRES_CA_CERT` (verifica el certificado si está definido) y el vault avisa en el log en producción si falta. **No** se hace fallar el arranque: `render.yaml` no define `POSTGRES_CA_CERT` y fallar rompería el deploy; primero el dueño debe cargar la CA en Render. `scripts/loadtest-perday.ts` no se tocó. |
| PAR-05 | NO ARREGLADO | Es una decisión de diseño/producto (qué firma o canal separa a quien propone de quien libera: llave de la persona, segunda firma en el contrato, o exigir TTY). Exigir TTY podría romper flujos actuales del dueño. Queda para decidir. |
| PAR-06 | ARREGLADO | Nuevo `.github/workflows/check.yml`: `pnpm check` y `cargo test` en cada PR y push a `main`. Proteger `main` para exigirlo es un ajuste de GitHub (no se tocó). |
| PAR-07 | ARREGLADO | `pay()` usa `USDC_TESTNET` como activo aceptado si no se pasa `asset`. Cualquier llamador que pague otro activo debe pasarlo explícito. |
| PAR-08 | ARREGLADO | Las llamadas a la tienda llevan `AbortSignal.timeout` (`timeoutMs`, 15 s por defecto), `redirect: "error"` y lectura del cuerpo con tope de 1 MB. |
| PAR-09 | ARREGLADO | `maxTimeoutSeconds` se limita a 300 en el esquema y en `railPayload`. |
| PAR-10 | ARREGLADO | `verifyEvidenceRead` rechaza enlaces vencidos o con vigencia mayor a `EVIDENCE_READ_MAX_SECONDS` (parámetro `nowSeconds` inyectable). |
| PAR-11 | NO ARREGLADO | Documentado como aceptado en el informe; un `nonce` de un solo uso cambia el formato del enlace y requiere estado en el servidor. |
| PAR-12 | ARREGLADO | El SDK rechaza `http://` salvo localhost/loopback (`ConfigError`). |
| PAR-13 | ARREGLADO | El SDK conserva el prefijo de ruta del `baseUrl`. |
| PAR-14 | ARREGLADO | `isPrivateAddress` cubre `198.18.0.0/15`, fe80::/10 completo, NAT64, 6to4, `100::/64` y la forma IPv4-compatible. |
| PAR-15 | ARREGLADO | `canonicalize` ordena por unidades de código, sin `localeCompare`. |
| PAR-16 | ARREGLADO | Los orígenes de retorno deben ser `https` (`http` solo para localhost). |
| PAR-17 | ARREGLADO (documentación) | `verifyCheckoutMandateChain` documenta que el anti-replay lo aporta el llamador. No se agregó un registro de "ya usada" (requiere almacenamiento compartido). |
| PAR-18 | ARREGLADO (parcial) | `.gitignore` ignora `.env.*` salvo `*.example`; `signaldesk-setup.ts` crea `.env.local` con modo 0600. Sin cambios: `apps/mcp/wallets.testnet.json` (hay que confirmar con el dueño que sus credenciales sean de testnet y revocables) y `profile-test.key` (fixture de test legítimo). |
| NV-1 a NV-4 | NO VERIFICADOS | No eran hallazgos confirmados; no se tocaron. |
| Documentación desactualizada | NO ARREGLADO (salvo dos comentarios de código) | Se corrigieron los comentarios de `webhooks.ts` y `partner-sdk`. `CLAUDE.md`, `AGENTS.md`, `CLAUDE.local.md` y `README.md` son instrucciones/estado del dueño y se dejan para que él los actualice. |
