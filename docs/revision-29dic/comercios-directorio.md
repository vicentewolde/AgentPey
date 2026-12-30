# Revisión: apps/comercios + packages/directory + packages/tenancy

Checkout revisado: `.../scratchpad/revision` (= origin/main, HEAD 0879991). Solo lectura.

## Alcance real (importante)
`apps/comercios` NO contiene el flujo de compra con escrow, ni la respuesta del comercio, ni el despacho, ni el envío de webhooks. Eso vive en `apps/mcp` (escrow-state, escrow-dispute, runtime), `apps/web` (ucp-webhooks, live-activity, ledger-reader, partner-routes) y `apps/vitrinee-agent`. `apps/comercios` es el panel/guías/diagnóstico gratis/MCP público de precios de tiendas chilenas. De `packages/directory` sí revisé el lado de BD de partners, API keys, tenants, mandatos, compras, idempotencia y la bandeja de salida de webhooks (outbox). Todo el SQL revisado está parametrizado (los `${SCHEMA}` y `${where}` interpolados son constantes o placeholders `$n`); no hay inyección SQL. No encontré secretos hardcodeados (solo lectura de env y un script que imprime la URL del rol una vez, documentado).

Resumen: 2 ALTA, 7 MEDIA, 6 BAJA, más lista de no verificados.

---

## ALTA

### COM-01 · ALTA · Idempotencia no atómica y que se desactiva sola tras el TTL
`packages/directory/src/directory.ts:1124-1141` (`recordIdempotentResponse`), usado por `apps/web/src/partner-routes.ts:335-350` (`respondOrCache`) y `packages/partner-api/src/idempotency.ts:75-96`.

Qué pasa (en llano): la "llave de idempotencia" se mira antes de ejecutar y se guarda después. Entre una cosa y otra no hay reserva de la llave.
1. Carrera: dos peticiones simultáneas con la misma `Idempotency-Key` ven ambas "no existe", ambas ejecutan (crear tenant, y sobre todo `POST /v1/purchases`, que mueve dinero) y ambas guardan. Un reintento rápido del cliente (timeout y reintento) puede ejecutar el pago dos veces. El `on conflict do update` convierte además el choque en una sobrescritura silenciosa en vez de un error.
2. El `do update set` no actualiza `created_at`. `resolveIdempotency` decide "expiró" con `created_at + TTL`. Pasado el TTL la petición re-ejecuta (correcto), pero la fila conserva el `created_at` viejo, así que desde entonces esa llave nunca más repite la respuesta guardada: cada reintento vuelve a ejecutar. La idempotencia queda apagada para esa llave.
3. `respondOrCache` guarda también los errores 5xx/transitorios como respuesta definitiva, así que un fallo pasajero queda fijado como respuesta repetida hasta el TTL.

Arreglo: reservar la llave antes de ejecutar (`insert ... on conflict do nothing` con estado `in_progress`; si no se insertó, devolver 409/espera o la respuesta guardada), completar luego con un update; en el update refrescar `created_at` o borrar la fila expirada; no cachear 5xx. Revisar que `request_hash` distinto con la misma llave nunca sobrescriba.
Test sugerido: con un `Directory` falso en memoria, lanzar dos `handleCreatePurchase` concurrentes con la misma llave y afirmar que `execute` corre una sola vez; y que tras el TTL la segunda ejecución renueva `createdAt` y la tercera es replay.

### COM-02 · ALTA · SSRF en el diagnóstico gratis (redirecciones y sitemaps sin validar host)
`apps/comercios/src/http.ts:80-88` (`redirect: "follow"`), `apps/comercios/src/ingest/index.ts:197-233` (robots `Sitemap:` y `<sitemapindex>` con hosts arbitrarios), `apps/comercios/src/server.ts:189-227` (`startQuick`, endpoint público `POST /api/diagnostico`), `apps/comercios/src/rapido.ts:100-110`.

Qué pasa: `startQuick` valida con `assertPublicHost` solo el host que escribe el usuario. Después el fetcher cortés (`createFetcher`) sigue redirecciones automáticamente y no vuelve a validar. Además `productUrlsFromSitemaps` agrega a la cola cualquier URL que aparezca en `robots.txt` (`Sitemap: ...`) o dentro de un `<sitemapindex>` (solo las URLs de páginas `urlset` pasan por `sameSite`; las de índice no) y las pide con `fetcher.text`. Un atacante que controle un dominio público puede: responder 302 a `http://169.254.169.254/...` o a `http://<servicio interno de Render>/`, o poner `Sitemap: http://10.x.x.x/...`. El servidor hace GET desde dentro de su red (hasta 30 sitemaps + redirecciones). Es mayormente ciego, pero cuerpos JSON/XML válidos de servicios internos se parsean como catálogo, y basta para sondear puertos y metadatos. Sin autenticación; el límite es 3 por IP/día y 50/día (`QuickLimits`), bajo pero suficiente.
Contraste: `revision.ts:583-625` (`safeGet`) sí lo hace bien (redirect manual, valida cada salto), pero el diagnóstico no lo usa.

Arreglo: usar un fetcher único con redirect manual y `assertPublicHost` en cada salto y en cada URL de sitemap/robots; exigir `sameSite` también para entradas de `sitemapindex`; idealmente conectar a la IP ya resuelta (ver COM-03).
Test sugerido: `createFetcher` con `fetch` falso que responde 302 a `http://169.254.169.254/` y afirmar que se rechaza; y `productUrlsFromSitemaps` con un robots que lista un sitemap en `http://10.0.0.1/` y afirmar que no se pide.

---

## MEDIA

### COM-03 · MEDIA · `assertPublicHost`: lista de IPs privadas incompleta y TOCTOU de DNS
`apps/comercios/src/rapido.ts:98-110`.
- La regex `PRIVATE` no cubre IPv6 mapeado en hex (`::ffff:7f00:1`), `::ffff:172.16.x`, `::ffff:100.64.x`, `::` (no especificada), `192.0.0.0/24`, `198.18.0.0/15`, multicast ni `fec0::/10`. Solo `::ffff:` con 10/127/192.168/169.254.
- Resuelve el nombre una vez y luego `fetch` resuelve de nuevo: DNS rebinding (TTL 0) pasa la validación y conecta a una IP interna.
Arreglo: parsear con `net.BlockList`/`ipaddr` y comparar rangos; pedir conectando a la IP validada (agent con `lookup` personalizado) en vez de volver a resolver.
Test sugerido: `assertPublicHost("x", async () => [{address:"::ffff:7f00:1"}])` y `"::"` deben lanzar `BadUrl`.

### COM-04 · MEDIA · Baliza `/m` sin autenticación: se pueden falsificar compras y "reservar" pedidos
`apps/comercios/src/server.ts:548-564`, `apps/comercios/src/medir.ts:101-136` (`summarize`).
Cualquiera puede hacer `POST /m` con `tienda`, `tipo:"compra"`, `total` y `pedido` arbitrarios (ACAO `*`, sin firma, sin límite por IP). Efectos: (a) infla "ventas por IA" y el grupo optimizada/control, cifras que se usan para la garantía de 90 días y los paneles de tiendas; (b) como `summarize` cuenta solo la primera vez que ve un `orderId`, un atacante que envía antes el id real (Shopify `order_id` es predecible/secuencial) "se queda" con el pedido y la compra legítima se descarta; (c) inserciones ilimitadas en `events` (crecimiento de BD). `total` se acepta hasta `1e300` (`Math.round(Number())`), que luego falla al insertar como bigint (500) o suma como float.
Arreglo: firmar el snippet por tienda (token por tienda en el snippet y verificado en servidor, o HMAC del pedido), topes de `total` (entero seguro) y de tasa por IP/tienda; dedupe por (storeId, orderId) en BD con clave única; marcar eventos no verificados.
Test sugerido: handler de `/m` extraído y probado: `total: 1e300` y `Infinity` deben dar 400; dos eventos mismo `orderId` de fuentes distintas cuentan una compra.

### COM-05 · MEDIA · Paneles por tienda públicos sin autenticación (datos de ventas de cada comercio)
`apps/comercios/src/server.ts:480-489` (`/tienda/<id>`), `285-299` (`storePanel`), `panel.ts`.
`GET /tienda/<id>` devuelve sin login el panel completo: respuestas de IAs, análisis, políticas, y la medición con ventas por fuente (`summarize`, montos en CLP). La única barrera es el filtro `PUBLIC_STORES`; las ids son slugs adivinables (`[a-z0-9-]+`). No hay modelo de "dueño de tienda": cualquier visitante lee los números de ventas de cualquier tienda publicada, y cualquier comercio podría leer los de otro. Es lo más cercano a un IDOR de este paquete.
Arreglo: token por tienda (enlace secreto o login) para panel y medición; dejar públicas solo las páginas de guías. Si es demo intencional, documentarlo y excluir `measure` en modo `PUBLIC`.
Test sugerido: con `PUBLIC=1`, `storePanel` sin token no debe incluir la tabla de ventas.

### COM-06 · MEDIA · `POST /mcp` sin autenticación ni límite, con amplificación de escritura
`apps/comercios/src/server.ts:522-542`.
Cada `tools/call` de búsqueda inserta hasta 8 filas en `clicks`; el cuerpo admite un arreglo de mensajes (hasta 64 KB, miles de llamadas) y cada petición además lee la política de todas las tiendas (`Promise.all` de N consultas). No pasa por `limited`/`searchLimited`. Permite llenar `clicks` y saturar el pool (max 5) con pocas peticiones. También `JSON.parse` inválido o `null` en el cuerpo termina en 500 en vez de 400 (`handleMcp(deps, null)` lanza TypeError).
Arreglo: limitar por IP (como `/chile/mcp`), máximo de mensajes por lote, cachear políticas, validar con zod (`MessageSchema` ya existe en `ias.ts`).
Test sugerido: lote de 500 mensajes debe rechazarse; `handleMcp` con `null` no debe lanzar.

### COM-07 · MEDIA · TLS a Postgres sin verificar certificado por defecto
`apps/comercios/src/server.ts:57-62`, `packages/directory/src/directory.ts:677-685` (`createDirectory`, deja `rejectUnauthorized:false` salvo que exista `POSTGRES_CA_CERT`), también `scripts/*.ts`.
Un intermediario en la ruta al pooler puede leer/alterar todo (incluye `directory_webhook_endpoints.secret` en claro, firmas de mandatos, claves de partners hasheadas). Está reconocido como brecha G11 en el código, pero sigue como valor por defecto en producción. En `server.ts` ni siquiera hay opción de CA.
Arreglo: exigir CA en producción (fallar si `NODE_ENV=production` y no hay `POSTGRES_CA_CERT`), pasar `ca` también en `comercios`.

### COM-08 · MEDIA · Estado "suspended" de partner y tenant nunca se aplica (el freno no frena)
`packages/directory/src/entities.ts:47-48`, `directory.ts:700-716` (`authenticate`), `packages/partner-api/src/auth.ts:62-100`, `setPartnerStatus`/`setTenantStatus`.
`authenticate` solo mira `revoked_at` de la llave; ni `authorizeRequest` ni ninguna ruta revisan `partner.status` o `tenant.status`. Un `grep` de `"suspended"` en `apps/` y `packages/` solo encuentra la definición del enum. Suspender un partner o un tenant (por abuso o incidente) no tiene ningún efecto: sus llaves siguen operando y comprando.
Arreglo: en `authenticate` hacer join con `directory_partners` y exigir `status='active'`; verificar `tenant.status` en las rutas que actúan sobre un tenant (purchases, mandatos, consent).
Test sugerido: `authorizeRequest` con un `authenticate` que devuelve llave de partner suspendido debe lanzar un error tipado.

### COM-09 · MEDIA · Lecturas/escrituras del directorio por id sin alcance de partner (IDOR por diseño, depende de cada llamador)
`directory.ts`: `findTenant`, `findAgent`, `findMandateById`, `findPurchase`, `findCredentialByHash`, `findConsentSession`, `revokeMandate(hash)`, `revokeCredential(hash)`, `setAgentStatus`, `setTenantStatus`, `recordMandate`, `createPurchase(tenantId, partnerId)` aceptan ids sueltos y no filtran por `partner_id`.
Hoy los llamadores que vi comprueban propiedad (p. ej. `partner-routes.ts:325-331` compara `tenant.partnerId`), pero cada ruta nueva puede olvidarlo; `deleteWebhookEndpoint` es el único que lo lleva en el `where`. `createPurchase` ni siquiera verifica que `tenantId` pertenezca a `partnerId` (no hay FK compuesta), así que un llamador defectuoso puede registrar la compra de un tenant bajo otro partner y disparar webhooks al partner equivocado. También `recordMandate` no verifica que `agentId`/`principalId` pertenezcan al `tenantId`.
Arreglo: variantes `findXForPartner(partnerId, id)` con el predicado en SQL, y FK/`check` que ate `purchases.partner_id` al partner del tenant (o derivarlo del tenant en SQL). Cubrir con tests de IDOR en `partner-routes`.
Test sugerido: con directorio en memoria, partner B pide `findPurchase` de un id de partner A a través del handler y recibe 404.

---

## BAJA

### COM-10 · BAJA · URLs de producto sin validar esquema se publican como `href`
`apps/comercios/src/ingest/platforms.ts:77,114,216` (`permalink`, `link`, JSON-LD `url` tomados tal cual del sitio de la tienda), renderizados en `guia.ts:420`, `marcas.ts:231,233`, `productos.ts:255-257` con `escapeHtml(url)`. `escapeHtml` no impide `javascript:...`. Una tienda escaneada maliciosa puede dejar un enlace que ejecuta JS al hacer clic en una página pública de agentpey.com. Requiere que el operador publique esa tienda en una guía. Arreglo: aceptar solo `http(s):` y mismo sitio al ingerir (`new URL` + protocolo) y al renderizar. Test sugerido: `fromProductPage` con `url: "javascript:alert(1)"` debe descartar el producto.

### COM-11 · BAJA · `emailOnDomain` acepta un correo de un dominio "padre" amplio
`apps/comercios/src/permisos.ts:48-52`: `d.endsWith('.' + host)` marca `sameDomain=true` si el correo es de cualquier sufijo del dominio, p. ej. dominio `marca.myshopify.com` con correo `x@myshopify.com`, o `blogspot.com`. Solo afecta una bandera para revisión manual, pero reduce la revisión humana de verificación de propiedad. Además `POST /api/permiso` permite a un tercero pedir permiso para cualquier dominio usando un id de diagnóstico público; el control real es el enlace enviado a mano. Arreglo: quitar la rama `d.endsWith`; exigir lista de sufijos públicos. Test sugerido: `emailOnDomain("x@myshopify.com","marca.myshopify.com")` debe ser false.

### COM-12 · BAJA · Mapas de límites sin tope y límite del vendedor sin limpieza
`server.ts:92,162-171` (`hits` nunca se limpia, a diferencia de `searchHits`/`reviewHits`), `rapido.ts:238-262` (`QuickLimits.byIp`), `quickJobs` (`server.ts:186`, los jobs con error nunca se borran). Crecimiento de memoria con muchas IP distintas. Además `permisos()` carga todas las filas por cada `POST /api/permiso` (`server.ts:151`) y no hay tope de solicitudes pendientes por dominio. Arreglo: purga periódica o tope, y consulta indexada por dominio/correo.

### COM-13 · BAJA · `Host` sin validar construye enlaces absolutos
`server.ts:264-267` (`origin(req)`) usa `Host`/`x-forwarded-proto` de la petición para `snippetUrl`, enlaces `/ir/<id>` del MCP y el endpoint dentro del snippet. Las respuestas son `no-store`, por lo que el riesgo es bajo (envenenamiento solo si un CDN cachea por error), pero conviene fijar el origen público desde configuración en modo `PUBLIC`.

### COM-14 · BAJA · Errores genéricos y cuerpos mal formados devuelven 500
`server.ts:238-245`: `readBody` lanza `Error("demasiado grande")` genérico (viola el criterio "errores tipados" del repo, aunque `comercios` no usa `AgentPassError`) y `JSON.parse` inválido cae en el `catch` global como 500 en vez de 400/413. Además concatena `Buffer` a string (`raw += chunk`), lo que puede corromper caracteres multibyte partidos entre chunks y compara `raw.length` en caracteres, no bytes. Arreglo: acumular `Buffer`, medir bytes, devolver 413/400. Test sugerido: cuerpo `{` debe dar 400.

### COM-15 · BAJA · `external_ref` deja pasar correos sin punto y teléfonos largos
`packages/directory/src/external-ref.ts:30-36`: `LOOKS_LIKE_EMAIL` exige un punto tras la `@`, así que `ana@localhost` o `ana+x@corp` pasan; el comentario ya admite que es un control de buen esfuerzo. También `upsertPrincipal` (`directory.ts:~840`) ignora en silencio un `did` distinto cuando la dirección ya existe (`on conflict do update set address = excluded.address`), devolviendo el DID antiguo sin avisar. Test sugerido: `assertOpaqueExternalRef("ana@localhost")` debe lanzar.

---

## Observaciones de deuda técnica (sin severidad)
- `directory.ts` tiene `ssl` y mensajes con `console.error`; el esquema se aplica en cada arranque con `create ... if not exists`/`alter` sin versionado real (`DIRECTORY_SCHEMA_VERSION = 11` no se usa para decidir nada que yo haya visto).
- `directory_webhook_endpoints.secret` en claro (documentado como inherente a HMAC); considerar cifrado en reposo con clave de entorno.
- `directory_purchases.total` es `text` y `quantity` `integer`: bien para dinero (no hay floats). En `apps/comercios` el dinero va en CLP entero con `Math.round`; solo falta tope (COM-04).
- `packages/tenancy/src/derive-keys.ts`: sin hallazgos de seguridad (valida mnemónico, índice entero y rango hardened, no loguea la frase). Falta test de que `agent`/`issuer` de un mismo índice nunca colisionan con el de otro (par/impar) y de límite `2^31-1`.
- Cobertura: `claimDueWebhookDeliveries` y `markWebhookFailed` solo tienen test de integración con BD real; no hay test en proceso de la lógica de reintentos/backoff del lado directory.

## No verificados (no confirmados leyendo el código, no reportados como hallazgo)
- `requestIp` confía en `cf-connecting-ip` cuando `PUBLIC=1`: si el origen de Render fuera alcanzable sin pasar por Cloudflare, se podrían falsificar IP y evadir todos los límites. No pude confirmar la topología de red.
- Rendimiento de `GET /ir/:id` si `product.url` es inválido (`trackedLink` lanza `TypeError` -> 500); depende de datos de ingestión que no revisé fila a fila.
- Flujo escrow/disputas/webhooks de entrega: fuera de esta área (`apps/mcp`, `apps/web`); no se revisó la verificación HMAC ni comparaciones de tiempo constante de recepción. En `directory.ts` solo vi el outbox (el reclamo con `for update skip locked` y lease de 2 min es correcto; el `giveUp` depende de quien llame).
- Si el CLI `base permisos` o scripts manejan correctamente la entrega manual del enlace de confirmación (no hay envío de correo desde el servicio).

---

## Estado de los arreglos

Rama `cc/fix-comercios-directorio`. Los tests `it.fails` de COM-01 (TTL y 5xx), COM-03, COM-08, COM-10 y COM-11 pasaron a `it`; los demás hallazgos tienen tests nuevos en `apps/comercios/src/comercios.revision29.test.ts` y `packages/directory/src/directory.revision29.test.ts`.

- **COM-01 · ARREGLADO a medias.** Hecho: al vencer el TTL la fila se renueva (`created_at = now()`), así que la llave vuelve a repetir la respuesta guardada; una fila dentro del TTL nunca se sobrescribe (se devuelve la primera respuesta); los 5xx ya no se guardan. NO hecho: la reserva previa de la llave (`in_progress`) que cierra la carrera de dos peticiones simultáneas. Es el hallazgo PAR-01 (necesita columna de estado, cambios en `partner-api` y en el flujo de `respondOrCache`) y se deja a quien arregle PAR-01.
- **COM-02 · ARREGLADO.** `createFetcher` sigue las redirecciones a mano y llama a `guardUrl` en cada salto; el diagnóstico gratis lo usa con `assertPublicHost`. Los `Sitemap:` de robots y las entradas de un `sitemapindex` deben ser del mismo sitio. Límite: el DNS se resuelve de nuevo al conectar (ver COM-03).
- **COM-03 · ARREGLADO a medias.** La lista de rangos ahora se evalúa con `net.BlockList` (IPv4 reservado, multicast, 198.18/15, 192.0.0/24, IPv6 mapeado en cualquier forma, `::`, `fec0::/10`, NAT64, 6to4). NO hecho: conectar a la IP ya validada (rebinding de DNS). Requiere un agente HTTP con `lookup` propio (undici, no es dependencia hoy); queda como mejora.
- **COM-04 · ARREGLADO a medias.** Hecho: tope de `total` (0 a 100.000.000, finito; si no, 400), límite por IP (`BEACON_PER_HOUR`, 600 por hora en modo `PUBLIC`). NO hecho: firmar el snippet por tienda / marcar eventos no verificados / clave única `(tienda, pedido)` en BD. Cambia el snippet ya instalado en las tiendas y el esquema; es decisión de producto.
- **COM-05 · NO ARREGLADO.** Decidir si el panel por tienda es público a propósito (demo) o necesita enlace secreto/login es una decisión de producto del dueño. Hoy sigue público con el filtro `PUBLIC_STORES`.
- **COM-06 · ARREGLADO.** `POST /mcp` tiene límite por IP (`MCP_PER_HOUR`), lote máximo de 20 mensajes, `handleMcp` responde "Invalid Request" a cuerpos `null`/no objeto, las políticas se leen con caché de un minuto y el JSON inválido da 400.
- **COM-07 · ARREGLADO a medias.** `comercios` ahora verifica el certificado si existe `POSTGRES_CA_CERT`, y con `POSTGRES_REQUIRE_CA=1` se niega a arrancar sin CA. El valor por defecto sigue siendo cifrado sin verificar (también en `packages/directory`): exigirlo ya mismo tumbaría producción si falta la variable. Paso pendiente del dueño: cargar `POSTGRES_CA_CERT` en Render y luego activar `POSTGRES_REQUIRE_CA=1`.
- **COM-08 · ARREGLADO.** `authenticate` exige partner `active` (join en SQL), las rutas `/v1` rechazan partner suspendido (`PartnerSuspended`, 403) y un tenant suspendido no puede comprar ni abrir sesiones de consentimiento (`TenantSuspended`, 403). Dos códigos nuevos en `@agentpass/core`.
- **COM-09 · ARREGLADO a medias.** `createPurchase` verifica que el tenant sea del partner y `recordMandate` que el agente sea del tenant (error tipado, nada se escribe). NO hecho: variantes `findXForPartner` con el predicado en SQL ni FK compuesta (cambio de esquema); los llamadores actuales ya comprueban propiedad.
- **COM-10 · ARREGLADO.** Solo `http(s)` en `permalink`/`link`/JSON-LD `url` al ingerir, y `safeHref` al pintar los enlaces de guías, marcas y productos.
- **COM-11 · ARREGLADO.** `emailOnDomain` ya no acepta un correo del dominio "padre".
- **COM-12 · ARREGLADO a medias.** Los límites usan `WindowLimiter` con tope de claves y purga, `QuickLimits` purga al cambiar el día, los trabajos de diagnóstico con error se borran a los 30 minutos y hay máximo 5 solicitudes de permiso pendientes por dominio. NO hecho: consulta indexada por dominio en `permisos()` (cambia la interfaz `PanelStore`).
- **COM-13 · ARREGLADO.** En modo `PUBLIC`, `PUBLIC_ORIGIN` fija el origen de los enlaces absolutos; el `Host` solo se usa si parece un host válido. Para activarlo hay que definir `PUBLIC_ORIGIN` en el servicio.
- **COM-14 · ARREGLADO.** Cuerpos leídos como bytes y decodificados al final, error tipado `BodyError` con 413 (demasiado grande) y 400 (JSON inválido).
- **COM-15 · ARREGLADO.** `external_ref` rechaza cualquier `algo@algo` (`ana@localhost`); `upsertPrincipal` lanza error si la dirección ya existe con otro DID.
- **Deuda técnica sin severidad · NO ARREGLADO.** Tests de colisión de `tenancy` y de reintentos de webhooks quedan fuera de este arreglo.

Verificación: `pnpm run typecheck` limpio; tests de `packages/directory`, `packages/core`, `packages/partner-api`, `apps/web` y `apps/comercios` en verde (los tres archivos lentos de comercios, por separado; `guia.test.ts` falló una vez por el timeout conocido y pasó al repetir).
