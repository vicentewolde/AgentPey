# Revisión de seguridad y calidad: apps web (rama revision-29dic = origin/main)

Alcance: apps/web, apps/gateway, apps/realops, apps/signaldesk, apps/status-dashboard, apps/vitrinee-agent, apps/vitrinee-console, apps/vitrinee-dashboard, apps/vitrinee-portal, packages/wallet-kit, packages/webhooks.
Método: lectura de código y de sus llamadores; nada se ejecutó contra red, base de datos ni producción. Rutas relativas a la raíz del repo.

Resumen: 3 ALTA, 10 MEDIA, 9 BAJA. No se encontró ningún secreto real en el código revisado. El escapado de HTML en realops, signaldesk, names-pages y status-dashboard es sistemático y no se halló XSS. Los HTML estáticos de web usan `textContent`.

---

## ALTA

### WEB-01 (ALTA) Cualquier visitante puede tumbar todo el servicio pidiendo un directorio estático
- Archivo: `apps/web/src/server.ts:1239-1257` (función `serveStatic`, `stat` + `createReadStream(filePath).pipe(res)`).
- Qué pasa: `serveStatic` comprueba con `stat()` que la ruta exista, pero no que sea un archivo. `GET /brand`, `/img`, `/ucp`, `/ucp/handlers`, `/resolve` apuntan a directorios reales de `apps/web/public`. `stat` tiene éxito, se envía `200`, y `createReadStream` sobre un directorio emite `EISDIR` en el primer read. Ese evento `error` del stream no tiene manejador (`pipe` no reenvía errores) y se vuelve excepción no capturada. No hay `process.on("uncaughtException")` ni en web ni en el gateway (grep vacío).
- Explotación: `curl https://agentpey.com/brand` mata el proceso `web`. `web` es `critical: true`, así que el gateway se cae entero y reinicia los seis servicios (`apps/gateway/src/server.ts`, handler de `exit`). Repetido cada pocos segundos es una denegación de servicio total y sin autenticación (también RealOps, SignalDesk, Vitrinee).
- Arreglo: usar `const s = await stat(filePath); if (!s.isFile()) -> 404`; añadir `.on("error")` al stream en las tres rutas (`serveStatic`, `serveWalletKit`, `serveWalletIcon` en `apps/web/src/wallet-kit-route.ts:23,41`); y comparar el prefijo con `PUBLIC_DIR + sep`.
- Test sugerido: extraer `serveStatic` con `publicDir` inyectable y comprobar que `GET /brand` devuelve 404 y que no se emite `uncaughtException`.

### WEB-02 (ALTA) RealOps: si falta `RESEND_API_KEY` el login queda abierto a cualquier correo (fail-open)
- Archivos: `apps/realops/src/server.ts:94-98` (`delivery = mode "onscreen"` cuando no hay clave), `apps/realops/src/app.ts:563-576` (`POST /entrar`).
- Qué pasa: sin proveedor de correo, `POST /entrar` con cualquier email crea o abre esa cuenta y entrega la sesión al instante, sin verificar nada. Está documentado como decisión C-119, pero es el modo por defecto ante una variable ausente o vacía (un redeploy, una variable borrada, o `readEnv` que ignora valores vacíos).
- Explotación: quien conozca el correo de una persona con agentes contratados entra a su cuenta, ve sus agentes y puede iniciar la firma de permisos (`startSigning`) y compras desde la cuenta de la víctima. La cuenta ancla el tenant en AgentPey (`externalRef`).
- Arreglo: en producción (`REALOPS_PUBLIC_URL` con https) exigir `RESEND_API_KEY` y fallar al arrancar (o responder 503 en `/entrar`); permitir `onscreen` solo con una variable explícita `REALOPS_ALLOW_UNVERIFIED_LOGIN=1` o en localhost. El propio arranque ya imprime la advertencia, pero no la hace cumplir.
- Test sugerido: `createRealOpsServer` con `delivery {mode:"onscreen"}` y `baseUrl` https debe rechazar `POST /entrar` (o `buildDelivery` debe lanzar `ConfigError`).

### WEB-03 (ALTA) `/api/session/start` sin autenticación ni límite: gasta llaves de la plataforma, y filtra memoria y pools de Postgres
- Archivo: `apps/web/src/server.ts:1694-1727` (ruta), `server.ts:227` (`const sessions = new Map`), `server.ts:420-424` (`createPostgresMandateVault` por sesión), `server.ts:663-680` (rama clásica de `startSession`).
- Qué pasa: sin cookie, la ruta genera un `randomUUID()`, y la rama clásica emite una credencial on-chain firmada con `ISSUER_SECRET_KEY` y ancla un Mandato (dos transacciones Soroban), construye un agente y crea un `Pool` de pg nuevo por sesión. Nada limita cuántas sesiones se crean (el `issuerRegistrationLimiter` solo cubre la rama con wallet) y la `Map` nunca elimina entradas. Además, el límite `perDay` del Mandato se lleva por `sessionId` (vault por tenantId = sessionId), así que cada sesión nueva trae su cupo diario completo y `POST /api/session/buy` con `payer: "policy-rail"` o clásico paga con `AGENT_SECRET_KEY`.
- Explotación: un script que llame `POST /api/session/start` sin cookies y luego `/api/session/buy` repetidamente (a) vacía por goteo el USDC de testnet de la reserva saltándose el tope diario, (b) quema fees del emisor, (c) agota memoria y conexiones de Postgres (cada Pool abre hasta 10 conexiones y no se cierra). Mismo problema con `/api/session/wallet-consent` y la rama de wallet: la restricción global de 20 registros por hora la agota un atacante con claves generadas (ver WEB-09).
- Arreglo: rate limit por IP (con IP correcta, ver WEB-04) y por cuota global; tope de sesiones en memoria con expulsión por TTL y `vault.close()`; compartir un único Pool; exigir wallet verificada para `buy`; vincular el límite diario al pagador y no al sessionId.
- Test sugerido: con un `sessions` inyectable, llamar a `startSession` N+1 veces y comprobar que supera el tope devuelve 429 y que las expiradas cierran su vault.

---

## MEDIA

### WEB-04 (MEDIA) La IP del cliente se toma del primer valor de `X-Forwarded-For`, que controla el atacante
- Archivo: `apps/web/src/server.ts:1354-1358` (`clientAddress`), usado en `server.ts:1465` (límite de `/api/auditoria`). Mismo patrón en `apps/comercios/src/visitas.ts:86`.
- Qué pasa: se usa el valor más a la izquierda de `X-Forwarded-For`. Los proxies (Render/Cloudflare) añaden la IP real al final; el primer valor lo puede escribir el cliente. El gateway tampoco limpia ni reescribe `x-forwarded-*` (`apps/gateway/src/proxy.ts:34` reenvía `req.headers` tal cual).
- Explotación: cada petición con un `X-Forwarded-For` distinto evita el límite de 5 solicitudes por hora por dirección, llena la tabla `auditoria_solicitudes` y, como el limitador (`audit-requests.ts:52-67`) solo poda claves cuando `hits.size > 10_000` y sus entradas están todas viejas, la memoria crece sin cota.
- Arreglo: leer el último elemento (o `cf-connecting-ip` si hay Cloudflare delante, validando que la petición venga de él) y hacer que el gateway sobrescriba `x-forwarded-for` con `req.socket.remoteAddress`; poner tope duro al tamaño del Map.
- Test sugerido: `clientAddress` con `x-forwarded-for: "1.1.1.1, 9.9.9.9"` debe devolver `9.9.9.9`; y el limitador debe seguir acotado tras 20k claves distintas.

### WEB-05 (MEDIA) La cookie de sesión de wallet ES el id del tenant: sin secreto aparte, sin caducidad, sin rotación y sin `Secure`
- Archivos: `apps/web/src/server.ts:299` (`Set-Cookie ... HttpOnly; SameSite=Lax`, sin `Secure` ni `Max-Age`), `server.ts:1684-1685` (`withSessionCookie(res, tenant.id)`), `apps/web/src/wallet-session-store.ts:273-290` (`wallet_address_by_session` sin TTL), `apps/web/src/wallet-session.ts:25-43` (validación solo de formato).
- Qué pasa: tras firmar el desafío, la cookie `agentpay_sid` toma como valor el id del tenant (`ptn_<ULID>:<ULID>`), un identificador duradero que además aparece en logs, base de datos y APIs de partner. Cualquiera que conozca ese id y envíe la cookie obtiene la sesión: `getWalletAddressForSession` lo mapea a la wallet y rehidrata credencial y Mandato (`server.ts:536-600`). No hay expiración del lado servidor, no se rota al volver a iniciar sesión, no hay logout que borre la fila, y falta `Secure` (se puede enviar en claro si algún día se sirve por http).
- Explotación: fuga del id (log, soporte, API) = toma de sesión permanente con capacidad de comprar dentro del Mandato. Los 80 bits aleatorios del ULID impiden adivinarlo, pero no es un secreto de sesión.
- Arreglo: emitir un token de sesión aleatorio de 256 bits guardado como hash con expiración y logout, distinto del tenant id; añadir `Secure; Max-Age`; invalidar al renovar.
- Test sugerido: `withSessionCookie` debe incluir `Secure`, y la cookie emitida por `/api/wallet/verify` no debe ser igual al `tenant.id`.

### WEB-06 (MEDIA) Ninguna app web envía cabeceras de seguridad: las pantallas de firma se pueden meter en un iframe (clickjacking)
- Archivos: `apps/web/src/server.ts` (todas las respuestas), `apps/realops/src/app.ts:136-146` (`sendHtml`), `apps/signaldesk/src/merchant.ts:110-122`. Solo `apps/web/public/cuenta/index.html:14` trae CSP, por meta (no admite `frame-ancestors`), y las respuestas del wallet-kit llevan `nosniff`.
- Qué pasa: ni CSP, ni `X-Frame-Options`/`frame-ancestors`, ni HSTS, ni `Referrer-Policy`, ni `nosniff` en general. Las páginas `/consent/<id>`, `/revocar/<id>`, `/resolve/confirmar`, RealOps `/agentes` (botones "Contratar y firmar") pueden incrustarse en un sitio hostil y manipular clics.
- Arreglo: middleware común que añada `X-Frame-Options: DENY` (o `frame-ancestors 'none'`), `X-Content-Type-Options: nosniff`, `Referrer-Policy: same-origin`, HSTS y una CSP; la forma más barata es añadirlas en el gateway para todas las respuestas.
- Test sugerido: un test del gateway (`proxyRequest` con upstream falso) que compruebe que la respuesta lleva `x-frame-options`.

### WEB-07 (MEDIA) El mensaje que firma la wallet no está atado a un dominio ni a un propósito
- Archivo: `apps/web/src/wallet-session.ts:61-63` (`challengeMessage`), reutilizado en `/api/wallet/verify`, `/api/cuenta/sesion`, `/api/consent/*/wallet-verify`, revocación y wallet-lab. Los desafíos los reparte `POST /api/wallet/challenge` (`server.ts:1549`) a cualquiera.
- Qué pasa: el texto es siempre "AgentPey quiere confirmar que controlás esta wallet. Nonce: X". Un tercero obtiene un nonce válido de agentpey.com, lo presenta en su propio sitio para que la víctima firme "AgentPey ...", y envía firma y dirección a `/api/cuenta/sesion` (token de Cuenta global, buzón y pagos de la wallet) o a `/api/wallet/verify` (sesión de tenant con el Mandato activo de la víctima). La firma no dice para qué es.
- Arreglo: mensaje con dominio, propósito y expiración (`agentpey.com | cuenta | nonce | exp`) y un campo `purpose` guardado con el nonce, que cada ruta exija igual al tomarlo.
- Test sugerido: un nonce emitido con propósito `cuenta` no debe servir en `/api/wallet/verify`.

### WEB-08 (MEDIA) SSRF por rebinding de DNS en la entrega de webhooks
- Archivos: `apps/web/src/webhook-drain.ts:105-114` (resuelve) y `packages/webhooks/src/index.ts:103` (`fetchImpl(input.url ...)`, que vuelve a resolver). Política en `packages/partner-api/src/webhook-url.ts`.
- Qué pasa: se resuelve el host una vez para comprobar que no sea privado y luego `fetch` resuelve de nuevo por su cuenta. Un partner que controle el DNS de su dominio contesta una IP pública en la primera consulta y `169.254.169.254` o `10.x` en la segunda (TTL 0). El comentario del código reconoce que la protección contra redirects ya se hizo, pero no esta.
- Explotación: el pool de entregas sale desde el contenedor de AgentPey (con acceso a la red interna de Render), y envía un POST con cuerpo y firma elegidos por el sistema a un destino interno. Impacto limitado (POST ciego, solo https puerto 443) pero real.
- Arreglo: pasar a `fetch` un `dispatcher` de undici con un `lookup` propio que rechace direcciones privadas en el momento de conectar (o resolver una vez y conectar por IP con SNI/Host correctos).
- Test sugerido: `deliverWebhook` con un `lookup` inyectado que devuelve privada en la segunda llamada debe fallar con `WebhookUrlNotAllowed`.

### WEB-09 (MEDIA) Endpoints públicos que escriben en la base sin límite (desafíos, sesiones de Cuenta, registros de emisor)
- Archivos: `apps/web/src/server.ts:1549-1555` (`/api/wallet/challenge`, una fila por llamada en `wallet_challenges`), `apps/web/src/cuenta-sync.ts:90-111` (`/api/cuenta/sesion`: cada firma válida inserta una fila, con claves Ed25519 gratuitas; solo se borran las expiradas al insertar), `apps/web/src/issuer-registration-limit.ts` (tope global de 20 registros/hora).
- Qué pasa: no hay rate limit por IP en ninguno; el tope global de registros de emisor lo puede consumir un atacante con wallets generadas, lo que bloquea a los usuarios legítimos 1 hora (DoS dirigido), además de gastar fees del `ADMIN_SECRET_KEY`.
- Arreglo: límite por IP en challenge/sesion, tope de sesiones por dirección, y limpieza periódica de `wallet_challenges`; cuota de registros por IP además de la global.
- Test sugerido: el limitador por IP rechaza el llamado 21 de `/api/wallet/challenge` en una hora.

### WEB-10 (MEDIA) RealOps: `POST /entrar` sin límite permite bombardear correos y crear cuentas basura
- Archivo: `apps/realops/src/app.ts:563-590`.
- Qué pasa: sin ningún rate limit, cada POST con un correo ajeno crea la cuenta (`createAccount`) y envía un correo por Resend desde `no-reply@agentpey.com`. Se puede usar para spam a un tercero (daña la reputación del dominio y el cupo de Resend) y para llenar la tabla. Tampoco hay límite de enlaces vivos por cuenta.
- Arreglo: límite por IP y por correo (p. ej. 3 enlaces / 15 min), crear la cuenta solo al canjear el enlace, y un CAPTCHA o campo trampa.
- Test sugerido: tras 3 POST seguidos al mismo correo el cuarto devuelve 429 y `delivery.send` se llamó 3 veces.

### WEB-11 (MEDIA) Conexión a Postgres sin verificar el certificado (`rejectUnauthorized: false`)
- Archivos: `apps/web/src/pending-write-store.ts:56`, `wallet-session-store.ts:155`, `audit-requests.ts:94`, `cuenta-buzon.ts:214`, `cuenta-sync.ts:183` (solo si falta `POSTGRES_CA_CERT`), `apps/signaldesk/src/server.ts:39` y `apps/realops/src/server.ts:137` (siempre), más `packages/vault` y `packages/directory` (otra área).
- Qué pasa: el cifrado existe, pero no autentica al servidor; un intermediario en la ruta puede leer y modificar todo (incluidos tokens de Cuenta y hashes de enlaces).
- Arreglo: cargar la CA de Render (`POSTGRES_CA_CERT`) y fallar si falta en producción; unificar la construcción del Pool en un único módulo (hoy está copiada en siete sitios).
- Test sugerido: una función `buildPgSsl(env)` que en `NODE_ENV=production` sin CA lance `ConfigError`.

### WEB-12 (MEDIA) `status-dashboard` sin autenticación, escucha en todas las interfaces y lee con la base completa
- Archivo: `apps/status-dashboard/src/server.ts:284-356` (`createServer` sin auth, `server.listen(PORT)` sin host).
- Qué pasa: cualquiera que alcance el puerto 8790 y conozca un tenant id ve su historial de Mandatos, la cadena del vault, saldos del rail y el estado de la reserva. No está en el gateway ni en `render.yaml`, es herramienta interna, pero basta con ejecutarlo en una VM o en red compartida. El id es poco adivinable, de modo que el riesgo real es filtración de id más exposición accidental.
- Arreglo: `listen(PORT, "127.0.0.1")` por defecto y un token Bearer de operador opcional.
- Test sugerido: `createStatusServer` con `STATUS_TOKEN` definido devuelve 401 sin cabecera.

### WEB-13 (MEDIA) `vitrinee-console`: compra con la llave del agente sin autenticación y con tope controlado por el cliente
- Archivo: `apps/vitrinee-console/src/server.ts:41-47` (`maxUsdc` del body con default `AGENT_MAX_USDC`), `server.ts:147-170` (`/api/buy`), `server.ts:211` (`app.listen(PORT)`).
- Qué pasa: `POST /api/buy` firma pagos con `AGENT_SECRET_KEY` y acepta `maxUsdc` en el cuerpo, de modo que el tope `AGENT_MAX_USDC` se puede subir a gusto de quien llame. Escucha en 0.0.0.0 sin autenticación. CSRF desde un sitio web queda mitigado porque exige `application/json` (preflight sin CORS), pero cualquier equipo de la red local o un DNS rebinding sí llega.
- Arreglo: `app.listen(PORT, "127.0.0.1")`, tratar `AGENT_MAX_USDC` como tope duro (`min(body, env)`), validar `Host`.
- Test sugerido: `buyBodySchema` con `maxUsdc` mayor al env debe quedar recortado.

---

## BAJA

### WEB-14 (BAJA) Cookies mal formadas dan 500 en vez de 400
- `apps/web/src/wallet-session.ts:54` (`decodeURIComponent` sin try), `apps/realops/src/app.ts:150` (`readCookie`), `apps/web/src/server.ts:1861` y similares (`decodeURIComponent(revokeReadMatch[1])` fuera del `try`). Un `Cookie: agentpay_sid=%` o `/api/revoke/%E0` lanza `URIError` y el captador global responde 500 con cuerpo de error. No cae el proceso, pero ensucia logs y alertas.
- Test sugerido: `parseCookies("a=%")` no debe lanzar.

### WEB-15 (BAJA) El enlace mágico se canjea con GET y se consume al previsualizarlo
- `apps/realops/src/app.ts:608-636`. Escáneres de correo, Teams o Slack que siguen el enlace lo gastan antes que la persona ("Ese enlace ya se usó"). Mejor: GET muestra una página con botón y el canje es POST. El token en sí está bien hecho: 256 bits, guardado como SHA-256, un solo uso atómico por `update ... where used_at is null`, expiración de 15 min.
- Test sugerido: `GET /entrar/<token>` no debe marcar `usedAt`.

### WEB-16 (BAJA) Logout por GET y sesiones de RealOps guardadas en claro
- `apps/realops/src/app.ts:659-664` (`GET /salir`, cualquier `<img src>` ajeno cierra la sesión; `SameSite=Lax` sí envía cookie en navegación de nivel superior). `store-postgres.ts` guarda `session.id` en texto plano: una fuga de la base da sesiones usables. Guardar `sha256(id)`.

### WEB-17 (BAJA) Webhooks: 408 y 429 se tratan como no reintentables, y la cola de fallidos pierde entradas
- `packages/webhooks/src/index.ts:136-146` (`status < 500` ⇒ `retryable:false`), con lo que un `429 Too Many Requests` o `408` descarta el evento para siempre. Además `createFailedDeliveryQueue.deliver` (`:163-185`) solo encola si `attempts === maxAttempts`, de modo que un 4xx en el intento 1 no se registra; y esa función no la usa nadie salvo sus tests (código muerto).
- Test sugerido: `deliverWebhook` con respuesta 429 debe devolver `retryable: true`.

### WEB-18 (BAJA) Receptor de webhooks de órdenes: lista pública, anti-replay en memoria y cuota de lecturas de perfil agotable
- `apps/web/src/server.ts:1446-1449` (`GET /ucp/webhooks/orders` sin auth: expone tienda, orderRef hash, evento y estado de escrow de las últimas 50). `apps/web/src/ucp-webhooks.ts:150-151,266-267`: `seen` vive en memoria (2000), se pierde al reiniciar y la ventana de firma es de 5 min, así que un POST capturado es reproducible tras reiniciar; y un atacante sin firma puede agotar el cubo de 10 lecturas (2/s) enviando cabeceras `UCP-Agent` válidas, devolviendo 503 a entregas legítimas. La verificación de firma, clave `#ucp-p256`, origen del `permalink_url` y host de tienda está bien hecha.

### WEB-19 (BAJA) `new Error(...)` genérico en lugar de `AgentPassError`/`VitrineeError`
- `apps/realops/src/server.ts:111` (`Resend rejected...`), `apps/gateway/src/hosts.ts` (`buildHostMap`), `apps/gateway/src/supervisor.ts` (`waitForPort`), `apps/vitrinee-console/src/server.ts:152,158`. Contra la regla de criterios transversales de CLAUDE.md.

### WEB-20 (BAJA) `readJsonBody` convierte un cuerpo demasiado grande o inválido en `{}`
- `apps/web/src/server.ts:1144-1158`. El cliente recibe "falta address, nonce o signature" cuando en realidad mandó 2 MB o JSON roto; confunde la depuración. Devolver 413/400 explícitos.

### WEB-21 (BAJA) SignalDesk concede créditos antes de registrar la entrega
- `apps/signaldesk/src/merchant.ts` (`deliver` llama `store.grantCredits` y después `recordDelivery`). Si `recordDelivery` falla, o dos peticiones concurrentes llegan con la misma transacción, se pueden otorgar créditos dos veces. Sin confirmar en vivo; el x402 de Stellar rechaza el segundo `settle` de una misma autorización, así que es improbable. Hacer ambas escrituras en una transacción con clave única en `payment_tx`.

### WEB-22 (BAJA) Deuda técnica y comentarios desactualizados
- El `.env` parser está copiado en `apps/web/src/env.ts`, `apps/realops/src/server.ts` y `apps/status-dashboard/src/server.ts`.
- Mensajes en español rioplatense ("iniciá", "pedí") en `apps/web/src/server.ts` contra la guía de copy del proyecto (tú neutro).
- `apps/gateway/src/server.ts` documenta "three children" pero ya hay seis.
- Faltan tests de `serveStatic`/`handle` (el archivo de 2368 líneas no tiene tests de ruta) y del `server.ts` de RealOps.

---

## No verificado (no se pudo confirmar leyendo código)

1. Orden de `X-Forwarded-For` en la cadena real Cloudflare + Render: WEB-04 asume que añade la IP real al final.
2. Que `apps/web` no reciba tráfico directo en el puerto interno 4101 desde otros servicios de la red privada de Render (saltaría la comprobación de Host del gateway). No hay indicios de que ocurra.
3. Doble concesión de créditos en SignalDesk bajo concurrencia (WEB-21).
4. `apps/mcp` y `apps/comercios` quedaron fuera de este alcance; `comercios/src/visitas.ts` comparte el patrón de WEB-04.
5. El comportamiento de `createReadStream` sobre directorios en el Node usado en producción: en Linux `open` funciona y `read` da `EISDIR`; no se ejecutó.


---

## Estado de los arreglos

Rama `cc/fix-web-apps`, sin push, sin merge, sin despliegue. Los tests marcados `it.fails` de cada hallazgo pasaron a `it`.

| Id | Estado | Qué se hizo o por qué no |
|---|---|---|
| WEB-01 | ARREGLADO | (commit previo) `serveStatic` comprueba que sea archivo y maneja el error del stream. |
| WEB-02 | ARREGLADO | (commit previo) sin proveedor de correo y con https, `/entrar` responde 503 salvo `REALOPS_ALLOW_UNVERIFIED_LOGIN=1`. |
| WEB-03 | ARREGLADO (parcial) | `session-registry.ts`: las sesiones demo caducan a las 6 h y hay un tope de 500. `/api/session/start` tiene límite de 10 por IP/hora y 200 globales por hora (429). El pool de Postgres ya era compartido desde T84, así que esa parte del hallazgo estaba desactualizada. NO se hizo: exigir wallet verificada para `buy` ni atar el `perDay` al pagador en vez de al `sessionId`; es una decisión de producto sobre el modelo de cupos. |
| WEB-04 | ARREGLADO | El gateway reescribe `X-Forwarded-For` contando saltos desde la derecha (`GATEWAY_TRUSTED_PROXY_HOPS`, por defecto 0; `render.yaml` lo pone en 1). Web lee el último valor (`client-address.ts`) y el limitador de auditoría tiene tope duro de claves. Pendiente de confirmar en vivo cuántos saltos hay realmente (si hay Cloudflare delante, poner 2). `apps/comercios/src/visitas.ts` queda fuera de esta área. |
| WEB-05 | PARCIAL | La cookie ahora lleva `Secure` (si el sitio es https) y `Max-Age` de 8 h. NO se separó el token de sesión del id del tenant, ni hay expiración del lado servidor ni logout que borre la fila: requiere tabla nueva de sesiones (cambio de esquema y de modelo) y decisión del dueño. |
| WEB-06 | ARREGLADO | El gateway añade `X-Content-Type-Options: nosniff`, `X-Frame-Options: SAMEORIGIN`, `Content-Security-Policy: frame-ancestors 'self'`, `Referrer-Policy: same-origin` y HSTS a todas las respuestas, salvo que la app ya traiga el suyo. No se añadió una CSP completa: podría romper los scripts en línea de las páginas actuales. |
| WEB-07 | ARREGLADO | El mensaje a firmar nombra el sitio y un propósito (`session`, `cuenta`, `consent`, `revoke`, `lab`); cada ruta recalcula el mensaje con su propio propósito, así que una firma de un propósito no sirve en otro. `POST /api/wallet/challenge?purpose=...` (sin parámetro es `session`); se actualizaron las cuatro páginas y `scripts/f9-acceptance.ts`. Cualquier cliente externo que firme sin pasar `purpose` ya no servirá en consent, revoke ni cuenta. |
| WEB-08 | ARREGLADO | `pinned-fetch.ts`: la entrega de webhooks conecta con un `lookup` que rechaza cualquier dirección privada en el momento de conectar, así que no hay segunda resolución. |
| WEB-09 | ARREGLADO (parcial) | Límite por IP de 30/hora en `/api/wallet/challenge` y en `/api/cuenta/sesion`. NO se hizo: cuota por IP para los registros de emisor, tope de sesiones por dirección ni limpieza periódica extra de `wallet_challenges` (ya existe una limpieza por TTL, T70). |
| WEB-10 | ARREGLADO (parcial) | `/entrar` de RealOps: 3 intentos por correo y 30 por IP cada 15 min (429). NO se movió la creación de la cuenta al canje del enlace ni se añadió CAPTCHA o campo trampa. |
| WEB-11 | PARCIAL | `buildPgSsl()` unifica las opciones TLS de los cinco pools de web (y RealOps y SignalDesk ahora honran `POSTGRES_CA_CERT`). Con `POSTGRES_REQUIRE_VERIFIED_TLS=1` falta de CA es `ConfigError`. NO se hizo estricto por defecto: el modo compatible está documentado y exigir el CA sin tenerlo tumbaría el despliegue. Además el gateway no pasa `POSTGRES_CA_CERT` a los procesos hijos (no está en `envKeys` de `hosts.ts`), por lo que hoy esa variable nunca llega a web; añadirla activa la verificación y es una decisión de infraestructura que se deja al dueño. |
| WEB-12 | ARREGLADO | El dashboard exige `Authorization: Bearer <STATUS_TOKEN>` (401 sin él), se niega a arrancar sin token salvo `STATUS_ALLOW_ANONYMOUS=1`, y escucha en `127.0.0.1` por defecto (`STATUS_HOST`). |
| WEB-13 | ARREGLADO | `capUsdc`: el `maxUsdc` del cuerpo nunca supera `AGENT_MAX_USDC`; escucha en `127.0.0.1` por defecto (`CONSOLE_HOST`). No se añadió validación de `Host`. |
| WEB-14 | ARREGLADO | `parseCookies` (web) y `readCookie` (RealOps) ya no lanzan con escapes mal formados; los segmentos de ruta mal formados responden 400. |
| WEB-15 | ARREGLADO | `GET /entrar/<token>` solo muestra un botón; canjear es `POST`. |
| WEB-16 | ARREGLADO | `/salir` es solo `POST` (el menú usa un formulario) y RealOps guarda `sha256(id)` de la sesión. Las sesiones guardadas antes del cambio dejan de valer una vez. |
| WEB-17 | ARREGLADO | 408 y 429 son reintentables; la cola de fallidos registra también los 4xx del primer intento. (Sigue sin usarla nadie fuera de los tests.) |
| WEB-18 | NO ARREGLADO | La lista pública de `GET /ucp/webhooks/orders` es diseño documentado (sin cuerpos ni id de orden); el anti-replay persistente necesita tabla nueva; y el cubo de lecturas de perfil se protege a propósito. Se deja a decisión del dueño. |
| WEB-19 | ARREGLADO | `GatewayError` (gateway), `AgentPassError` (RealOps/Resend) y `VitrineeError` (consola). Quedan `new Error` en `cuenta-cripto.ts`, `storefronts.ts` y `smoke.ts`, que son lecturas best-effort y un script de humo. |
| WEB-20 | ARREGLADO | `readJsonBody` responde 413 (más de 1 MB) o 400 (JSON inválido o no objeto) en vez de `{}`. |
| WEB-21 | ARREGLADO | Los créditos se otorgan en la misma escritura atómica que registra la entrega (`recordDelivery(paymentTx, record, grant)`; en Postgres, una sola sentencia con CTE). Un duplicado concurrente no otorga dos veces y un fallo de escritura no deja créditos. El saldo que muestra el comprobante se lee antes del otorgamiento, así que con compras simultáneas de una misma cuenta puede quedar desfasado. |
| WEB-22 | PARCIAL | Corregido el comentario del gateway y los mensajes en rioplatense de `server.ts` y `revocation.ts`. NO se unificó el parser de `.env` ni se añadieron tests de rutas de `server.ts`/RealOps `server.ts`. |
