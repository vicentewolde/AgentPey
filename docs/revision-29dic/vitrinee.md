# Revision Vitrinee (gateway, core, adapters, anchor) - 2026-12-29

Alcance: `packages/vitrinee-gateway`, `vitrinee-core`, `vitrinee-adapters`, `vitrinee-anchor` (checkout `origin/main`, rama revision-29dic). Revision solo de lectura, sin red. No se encontro ningun secreto hardcodeado en estos paquetes (los fixtures de test usan claves de prueba). No hay `any`, ni `throw new Error` genericos fuera de tests; el dinero en el camino de cobro es bigint (ver VIT-17 para las excepciones menores).

Resumen: 0 CRITICA, 3 ALTA, 9 MEDIA, 9 BAJA. Mas una lista de "no verificado" al final.

---

## ALTA

### VIT-01 - ALTA - El checkout x402 puede cobrar y no dejar ni orden ni rastro (no hay recuperacion como en UCP)
Archivos: `packages/vitrinee-gateway/src/checkout.ts:415-440` (`completeCheckout`), `:232-310` (`fulfilPaidPurchase`/`createPaidOrder`), `:345-354` (`SettlementUnaccounted`); contraste con `ucp/reconcile.ts`.

En lenguaje llano: con `upfront`, el facilitador cobra ANTES de que el handler corra. Si despues algo falla (el recibo no cuadra, `orders.put` falla por la base, el proceso se reinicia, el pago llega por la ruta con barra final, etc.), el comprador ya pago y la tienda no tiene ninguna orden guardada. En UCP existe `SessionReconciler` que busca esos pagos; en x402 no hay nada equivalente: la unica huella es una linea de log.

Como falla: (a) `ledger.take(key)` borra la liquidacion antes de `fulfilPaidPurchase`; si `receiptIncoherence` devuelve algo (precio que cambio entre el calculo del 402 y el de `preflightCheckout`, que son dos lecturas distintas de `adapter.getProduct`), `createPaidOrder` lanza `SettlementUnaccounted` despues de que el dinero se movio y no persiste nada; (b) `deps.orders.put(record)` lanzando (Postgres caido) tras `adapter.createOrder` deja una orden en Shopify/Jumpseller que el gateway no conoce; (c) el `SettlementLedger` es memoria pura, un reinicio entre el settle y el handler pierde la liquidacion. El cliente recibe 5xx y reintentar no sirve (el facilitador rechaza la misma transaccion).

Arreglo sugerido: persistir una "liquidacion huerfana" (txHash, payer, monto, productId, body) en el `OrderStore` en cuanto `onAfterSettle` la ve (o en `completeCheckout` antes de cualquier otra cosa), y reutilizar `verifyStrandedPayment`/`finish` para crear la orden luego. Como minimo, loguear de forma estructurada y alertable. Tambien: calcular precio una sola vez (guardar la cotizacion de la peticion en el contexto y usarla en `checkoutPrice`).

Test sugerido: con facilitador falso que liquida bien y `OrderStore.put` que lanza una vez, afirmar que existe un registro recuperable de la liquidacion y que un segundo intento con la misma tx produce la orden.

### VIT-02 - ALTA - `POST /orders/:id/fulfil` y `GET /orders` son publicos y el reintento de orden en la plataforma no es idempotente
Archivos: `app.ts:~416-440` (`app.get("/orders")`, `app.post("/orders/:orderId/fulfil")`), `checkout.ts:469-520` (`fulfilOrder`), `adapters/src/shopify/index.ts` (`createOrder`), `adapters/src/jumpseller/index.ts` (`createOrder`).

En lenguaje llano: cualquiera en internet puede (1) listar TODAS las ordenes de una tienda (ids, pagador, tx, recibo, `platformError`) y (2) pedirle al gateway que vuelva a crear en Shopify/Jumpseller la orden de cualquier venta `paid_unfulfilled`. Ni `createOrder` de Shopify ni el de Jumpseller buscan antes si ya existe una orden con ese `reference`/tx. Si el primer intento SI llego a la plataforma pero la respuesta se perdio (timeout de 15-20 s, exactamente lo que deja la venta en `paid_unfulfilled`), el reintento crea una segunda orden y el comerciante despacha dos veces. El mismo hueco existe en el reintento tras un reinicio entre `adapter.createOrder` y `orders.put` (`createPaidOrder`) y al reconciliar UCP (se genera un `orderId` nuevo, asi que el `vitrinee_reference` es distinto y no hay forma de deduplicar).

Como explotarlo: un atacante anonimo hace `GET /orders`, toma los ids con `status: paid_unfulfilled` y dispara `POST /orders/<id>/fulfil` en bucle/carrera con el dueno; ademas el cierre `inFlight` solo es de un proceso. Dano: ordenes duplicadas y carga contra la API del comerciante.

Arreglo: (a) proteger `/fulfil` (firma de la wallet payTo o token de operador) y no listar `/orders` (o paginar y redactar); (b) antes de `createOrder`, buscar en la plataforma por `x402_tx`/`vitrinee_reference` (Shopify: query por customAttributes/note; Jumpseller: nota) y devolver la existente; (c) derivar el `reference` de la liquidacion (txHash), no de un `orderId` nuevo.

Test sugerido: adaptador falso cuyo `createOrder` crea la orden y luego lanza timeout; afirmar que `fulfilOrder` dos veces deja UNA sola orden en la plataforma falsa; y que `POST /orders/:id/fulfil` sin credencial responde 401/403.

### VIT-03 - ALTA - Sesiones de checkout UCP anonimas sin tope ni limpieza (memoria o base de datos crecen sin limite)
Archivos: `ucp/checkout.ts:~838-880` (`POST /checkout-sessions`), `ucp/sessions.ts:213-228` (`MemoryCheckoutSessions`), `platform/postgres.ts:44-56,285-305` (`checkout_sessions`).

En lenguaje llano: cada `POST /ucp/v1/checkout-sessions` (sin autenticacion, cuerpo hasta 64 KB) crea y GUARDA una sesion. No hay ningun barrido de sesiones vencidas: el comentario de la tabla dice "`expires_at` lets them be swept" pero no existe ningun `delete from vitrinee.checkout_sessions` en el codigo. En modo tienda unica el `Map` en memoria crece hasta tumbar el proceso; en plataforma crece la tabla compartida por todos los comercios (jsonb de hasta decenas de KB cada una). Ademas cada creacion llama al adaptador del comerciante (`refresh`), asi que un bucle tambien quema la cuota de Shopify/Jumpseller.

Arreglo: barrido periodico `delete ... where expires_at < now() - interval '1 day' and status in ('incomplete','ready_for_complete','canceled')` (y purga en `MemoryCheckoutSessions`), tope de sesiones vivas por IP/plataforma, y rate limit en la creacion (middleware o en el gateway delante).

Test sugerido: crear N sesiones, avanzar el reloj mas alla de `SESSION_TTL_MS` y afirmar que `MemoryCheckoutSessions.size` baja tras el barrido (hoy no existe API para ello).

---

## MEDIA

### VIT-04 - MEDIA - La allowlist `ALLOWED_PLATFORMS` se salta con solo escribir la URL de una plataforma permitida en `UCP-Agent`
Archivos: `ucp/platform-policy.ts:1-60` (en especial el comentario de `:3-9`), `ucp/checkout.ts:~846` (`platformRefusal`), `ucp/negotiation.ts`.

La plataforma se identifica por una cabecera que manda el propio cliente (`UCP-Agent: profile="https://plataforma-permitida/..."`); el gateway solo lee ese perfil publico, nunca comprueba que quien llama sea esa plataforma. El comentario del archivo dice "what makes it a control is the allowlist", pero solo `REQUIRE_AP2` + allowlist juntas atan la identidad (el mandato se verifica con las llaves del perfil). Con la allowlist sola, cualquiera se hace pasar por una plataforma aprobada; ademas los webhooks de pedido se mandan a la URL del perfil impersonado (spam hacia un tercero, acotado por tener que pagar).

Arreglo: documentar/forzar que la allowlist sin `REQUIRE_AP2` es solo informativa (o rechazar la config), y para el modo allowlist exigir AP2 siempre.

Test sugerido: tienda con `allowedPlatforms=[X]`, `requireAp2=false`; peticion con `UCP-Agent` apuntando al perfil de X desde otro origen: hoy pasa; el test debe fallar hasta exigir prueba de posesion.

### VIT-05 - MEDIA - `StorefrontPool.lookups` crece sin limite y cada slug distinto consulta la base
Archivo: `platform/storefronts.ts:~78-95` (`lookup`), `platform/hosts.ts` (`routeHost`).

Cualquier host `<cualquier-slug-valido>.vitrinee.agentpey.com` (DNS comodin) provoca `getBySlug` (una query) y se guarda en `this.lookups` para siempre (TTL solo evita releer, no borra entradas). Un atacante con miles de nombres hace crecer la memoria y golpea Postgres cada 5 s por slug.

Arreglo: cache acotado (LRU de N entradas), no cachear inexistentes (o con tope), y rate limit por IP antes de `routeHost`.

Test sugerido: llamar `pool.get` con 100.000 slugs inexistentes y afirmar que el tamano del mapa interno no pasa de un tope.

### VIT-06 - MEDIA - Trafico anonimo amplificado hacia la API del comerciante y la cadena (sin cache, sin rate limit, sin timeouts uniformes)
Archivos: `checkout.ts:~120-210` (`quoteCheckout` se llama en `preflightCheckout`, `checkoutPrice` y `unpaidResponseBody`: tres `adapter.getProduct` por cada 402), `app.ts` (`GET /products/:id`), `app.ts` (`/receipts/:hash`, `/receipts/verify`).

Cada peticion anonima a `/checkout/:id` hace hasta 3 llamadas a Shopify/Jumpseller; `GET /products/:id` otra; el catalogo si tiene cache de 60 s pero el producto individual no. Shopify GraphQL tiene costo/throttle por tienda: un chorro anonimo deja al comerciante sin cuota (y rompe `createOrder` de ventas reales, que vuelven `paid_unfulfilled`). No hay middleware de rate limit en ninguna ruta publica (solo existe para lecturas de perfiles UCP y el `PayerGuard`, que es opt-in y solo para pagos).

Arreglo: cache corto por `productId` (5-15 s) compartido entre preflight/price/body, y limitador por IP en las rutas publicas.

Test sugerido: contar llamadas al adaptador falso en un solo ciclo 402 y afirmar que es 1.

### VIT-07 - MEDIA - `POST /receipts/verify` y `GET /receipts/:hash` permiten a un anonimo disparar lecturas de Horizon y Soroban RPC arbitrarias, sin timeout, y fallan con 500
Archivos: `anchor/src/settlement.ts:30-70`, `anchor/src/verify.ts:80-125`, `app.ts` (`/receipts/verify`).

Se puede enviar un recibo autofirmado con cualquier `settlementTxHash` y cualquier contrato de escrow (`escrowReaders` no cachea a proposito): cada POST dispara 2 GET a Horizon + lecturas RPC (config + by_tx). `checkSettlement` usa `fetch` sin `AbortSignal.timeout` (un Horizon lento retiene la conexion minutos) y no atrapa errores: `res.json()` malformado o `parseDecimal(e.amount, 7)` con monto raro lanzan y el usuario ve 500 (en `verifyReceipt` no hay try/catch alrededor de `checkSettlement`; `checkHeld` si lo tiene). Ademas `effects?limit=50` no pagina: una tx con mas de 50 efectos da falso negativo.

Arreglo: timeout (`AbortSignal.timeout(5000)`), try/catch que devuelva `{ok:false, reason}`, limite de peticiones, paginar efectos.

Test sugerido: `checkSettlement` con `fetchImpl` que devuelve JSON invalido o se cuelga; afirmar `ok:false` y que resuelve antes de N ms.

### VIT-08 - MEDIA - TLS a Postgres con `rejectUnauthorized: false` y la detección de "local" por regex sobre toda la cadena
Archivo: `platform/postgres.ts:76-84` (`createVitrineePool`).

`ssl: /localhost|127\.0\.0\.1/.test(connectionString) ? undefined : { rejectUnauthorized: false }`: se acepta cualquier certificado (MITM entre Render y Supabase lee/modifica ordenes y los secretos sellados) y, ademas, una URL remota que contenga "localhost" en cualquier parte (usuario, parametro) deja la conexion sin TLS. Los secretos van sellados con AES-GCM, pero el MITM veria ordenes completas (email, direccion) y podria alterar filas.

Arreglo: pasar la CA del pooler (`ssl: { ca }`) o `VITRINEE_DATABASE_CA`, y decidir "local" con `new URL(...).hostname`.

Test sugerido: unitario sobre una funcion `sslFor(url)` extraida: `postgres://u:localhost@db.remoto/x` debe dar ssl con verificacion.

### VIT-09 - MEDIA - Registro de comercios sin limite por cuenta: cada registro financia una cuenta con friendbot y dispara lecturas contra credenciales ajenas
Archivos: `platform/onboarding.ts:~140-215` (`onboardComercio`), `platform/portal.ts:~230` (`POST /comercios`).

Cualquier wallet con cuenta y trustline USDC puede registrar comercios sin tope: cada uno llama a `deps.stellar.fund` (friendbot) y a `readCatalogue`. `/portal/challenge` tampoco tiene limite. El check de slug no es atomico con `fund` (se financia la llave y luego `create` puede dar `ComercioConflict`: friendbot desperdiciado). Ademas se pueden registrar nombres de marca (squatting) bajo `<slug>.vitrinee...` sin verificacion de propiedad de la tienda real.

Arreglo: maximo de comercios por `payTo`, rate limit por IP/cuenta, reservar el slug antes de `fund`.

Test sugerido: registrar K+1 comercios con el mismo `payTo` y esperar rechazo.

### VIT-10 - MEDIA - Un tope de 2.000 retos de login pendientes permite a un anonimo bloquear el inicio de sesion de todos los duenos
Archivo: `platform/wallet-session.ts:~58-72` (`issueChallenge`, `MAX_PENDING`), `platform/portal.ts` (`/challenge`).

`POST /api/portal/challenge` es publico y solo exige una cuenta G valida (cualquiera). 2.000 llamadas en 5 minutos llenan `pending` y el resto recibe `NetworkError`. Tambien el check `sameOrigin` deja pasar peticiones sin cabecera `Origin` (curl), por lo que no frena nada de esto.

Arreglo: limite por IP y/o por cuenta (un reto vivo por cuenta, reemplazando al anterior).

Test sugerido: pedir 2.001 retos con cuentas distintas desde "la misma IP" y verificar que un tercero legitimo aun puede pedir el suyo (o que el limite por IP aplica).

### VIT-11 - MEDIA - El precio y el stock se vuelven a leer de la plataforma al crear la orden, no se usa lo que se cobro
Archivos: `adapters/src/shopify/index.ts` (`createOrder`: `priceSet: money(products.get(...).priceLocal)`, `transactions ... amountSet: money(totalLocal)`), `adapters/src/jumpseller/index.ts` (`createOrder`), `adapters/src/lines.ts:40-52` (`resolveOrderLines`).

`createPaidOrder`/`fulfilOrder` pasan solo `productId`+`quantity`; el adaptador consulta el precio ACTUAL. Si el comerciante cambio el precio entre la cotizacion y la creacion (o el reintento ocurre horas despues, via `/fulfil`), la orden dice un total distinto al pagado y al recibo; si el stock bajo, `resolveOrderLines` lanza `OutOfStock` aunque el pago ya se hizo (en Shopify se usa `DECREMENT_IGNORING_POLICY`, o sea la intencion es ignorar stock). Resultado: venta pagada que nunca se cumple y sin camino automatico de reembolso.

Arreglo: pasar `unitPriceLocal`/`totalLocal` del registro a `CreateOrderInput` y no re-validar stock tras el cobro (o fallar a un reembolso por escrow).

Test sugerido: adaptador falso cuyo `getProduct` cambia el precio tras la cotizacion; la orden creada debe usar el precio cobrado.

### VIT-12 - MEDIA - El checkout x402 no aplica `policies.shippingCountries` (UCP si)
Archivos: `checkout.ts:55-62` (`checkoutBodySchema`: `country: countryCodeSchema.default("CL")`), `checkout.ts:~120-155` (`quoteCheckout`) frente a `ucp/checkout.ts:250` (lo valida).

El manifiesto publica `policies.shippingCountries` pero el checkout x402 acepta cualquier pais y crea la orden pagada. El comprador pagara por algo que la tienda no despacha, y se cae al flujo de disputa.

Arreglo: validar `body.buyer.shipping.country` contra `config.policies.shippingCountries` en `preflightCheckout`.

Test sugerido: POST /checkout con `country: "JP"` en una tienda `SHIPPING_COUNTRIES=CL` debe dar 400 antes del 402.

### VIT-13 - MEDIA - `ucp-client` de `@vitrinee/anchor` hace `fetch` a URLs arbitrarias sin timeout, tope de tamano ni proteccion SSRF
Archivo: `anchor/src/ucp-client.ts:46-65` (`getJson`), uso en `packages/ucp-stellar` y `scripts/vitrinee` (fuera de mi alcance).

`readUcpStoreProfile(baseUrl)` sigue redirecciones, no limita el cuerpo ni el tiempo, y no bloquea direcciones privadas. Si el servidor MCP de AgentPey (que lo consume via ucp-stellar) corre en la nube y `baseUrl` viene de un agente/usuario, es un SSRF clasico (metadata cloud, servicios internos) y un DoS por respuesta infinita. El gateway tiene un lector endurecido (`ucp/platform-profile.ts`) que este cliente no reutiliza.

Marcado MEDIA porque depende de quien llame (verificar en la revision de `ucp-stellar`/MCP).

Arreglo: reutilizar el lector pineado, `AbortSignal.timeout`, `redirect: "manual"`, limite de bytes.

---

## BAJA

### VIT-14 - BAJA - `platformError` y `anchor.lastError` se exponen publicamente
`checkout.ts:orderResponse` incluye `platformError` (mensajes de Shopify/Jumpseller, p. ej. "Store said: ..." de plan de prueba, userErrors) y `anchor` completo (`lastError` con mensajes de RPC). Informacion interna del comerciante a cualquiera con el id (y `GET /orders` los lista todos). Arreglo: devolver solo un codigo (`platformError: "platform_rejected"`) y dejar el texto al panel del dueno. Test: `orderResponse` de un registro con `platformError` largo no debe contener el texto.

### VIT-15 - BAJA - Sesion del portal sin revocacion y sin rotacion
`platform/wallet-session.ts:readSession/sessionCookie`: HMAC sin id de sesion; "logout" solo borra la cookie del navegador y una cookie robada vale 12 h. Arreglo: un `jti` con lista de revocados en memoria/DB o expiracion mas corta. Test: tras `logout`, la cookie anterior debe dejar de valer.

### VIT-16 - BAJA - `verifyHttpMessageSignature` no exige frescura
`core/src/http-signatures.ts:~185-240`: `created` no se compara con `now` y `expires` solo se revisa si el llamador pasa `now`. Un webhook capturado se puede repetir indefinidamente si el receptor no deduplica por `webhook-id`. Arreglo: parametro `maxAgeSeconds` por defecto (p. ej. 300 s) sobre `created`. Test: firma con `created` de hace 1 dia debe devolver `expired`.

### VIT-17 - BAJA - Flotantes en el borde con Jumpseller (acotado) y errores propios que no son `VitrineeError`
`adapters/src/jumpseller/map.ts:decimalFromApiNumber/apiNumberFromDecimal` convierte via `Number`/`Math.round` (inevitable porque la API usa numeros JSON; esta validado con tolerancia 1e-6, y hoy solo CLP con 0 decimales; con monedas de 2 decimales `whole + fraction/scale` puede dar flotantes impuros). `ShopifyHttpError`, `ShopifyGraphqlError` y `JumpsellerHttpError` extienden `Error` (regla del proyecto pide `VitrineeError`); se convierten en `call()`, pero `ShopifyClient`/`JumpsellerClient` exportados pueden filtrarse tal cual. Arreglo: serializar el precio como string decimal si la API lo acepta; hacer que esas clases extiendan `VitrineeError`.

### VIT-18 - BAJA - `Idempotency-Key` y los candados comparten el mismo `Set` (`deps.inFlight`) sin namespace
`checkout.ts:preflightCheckout` agrega la clave del cliente al mismo `Set` donde `fulfilOrder` (`fulfil:<id>`) y `withSessionLock` (`ucp:<id>`) guardan sus candados. Un cliente con `Idempotency-Key: fulfil:ord_x` o `ucp:cs_x` mientras "paga" puede hacer que otro reciba 409 "is being fulfilled right now". Requiere conocer el id y mantener la peticion viva; riesgo bajo. Arreglo: prefijo interno para las claves de cliente (`idem:`).

### VIT-19 - BAJA - `keepReplayed` puede reescribir una orden con una copia vieja
`checkout.ts:keepReplayed` hace `orders.put(record)` con el registro que resolvio `ordersInFlight`; entre que `createPaidOrder` termino y la segunda peticion continua, otro actor (anchor worker, webhooks) puede haber actualizado la orden y el `put` lo pisaria. En la practica la ventana es de microtareas; mejor usar `update` con merge o no reescribir. Test: dos `fulfilPaidPurchase` simultaneos con un worker de ancla que actualiza entre ambos; el estado `anchored` no debe perderse.

### VIT-20 - BAJA - Reconstruccion concurrente de tiendas en `StorefrontPool.get` (latente)
`platform/storefronts.ts:~90-110`: si `updatedAt` del comercio cambia, dos peticiones simultaneas ven el mismo `cached` viejo y ambas llaman `build(comercio)`: se crean DOS apps (dos `OrderStore` en memoria, dos `AnchorWorker`, dos vigilantes) y la primera queda huerfana pero activa (duplica hold/anchor/webhooks). Hoy no hay operacion de edicion que cambie `updatedAt`, por eso es latente. Arreglo: `building` compartido por slug antes de detener la anterior. Tambien una tienda marcada `disabled` sigue con sus temporizadores corriendo (solo deja de enrutarse).

### VIT-21 - BAJA - Persistencia en memoria por defecto de evidencia de disputas y datos personales en la URL del GET checkout
`app.ts` usa `MemoryEvidenceStore` si no se inyecta otro (se pierde al reiniciar: la tienda no podria entregar las pruebas al arbitro); en plataforma si se pasa `PostgresEvidenceStore`. Aparte, el checkout `GET` recibe email/direccion en la query (VT-25 solo cubre al facilitador): quedan en logs de proxy/CDN. Arreglo: avisar/rehusar `ESCROW_CONTRACT_ID` sin store persistente; documentar que PII va por POST.

### VIT-22 - BAJA - `trust proxy: true` y `Host` sin validar en modo tienda unica
`app.ts` (`app.set("trust proxy", true)`, `baseUrlOf`): con `trust proxy` en `true`, `req.protocol` y `req.ip` salen de `X-Forwarded-*` falsificables (la IP del log de `complete` es spoofeable) y, sin `PUBLIC_BASE_URL`, el manifiesto/perfil UCP (con `Cache-Control: public`) se construyen con la cabecera `Host` del cliente: envenenamiento de cache de URLs. En plataforma el `Host` esta validado por `routeHost`. Arreglo: exigir `PUBLIC_BASE_URL` fuera de local, `trust proxy` a un numero de saltos.

---

## No verificado (no confirmado leyendo el camino completo)

- U1. Si el middleware x402 de `@x402/express` empareja `/checkout/<id>/` (barra final) o variantes de mayusculas con la ruta `GET /checkout/:productId`. Si no empareja, la peticion llegaria a `completeCheckout` sin cobro; falla cerrado (lanza `SettlementUnaccounted` por no haber liquidacion), pero alguien que observara un `PAYMENT-SIGNATURE` ajeno podria "reclamar" su liquidacion del ledger por esa ruta. Requiere una prueba con el middleware real.
- U2. `checkSettlement` compara efectos sueltos (debito del pagador de X y credito del comerciante de X en la misma tx) y no demuestra que sean el mismo flujo; una tx multi-operacion construida a proposito podria dar un recibo "valido" para un pago que no fue pagador->comerciante. Solo daria algo a un comerciante que firma recibos falsos contra si mismo, por eso no se reporta como hallazgo.
- U3. `PostgresEvidenceStore.put`/`get` y el origen del `Content-Type` de evidencia: no revise `@agentpey/resolve/evidence` (fuera de alcance), asi que no se si `sniffEvidenceType` cubre SVG/HTML activo (se sirve con `attachment`, CSP sandbox y `nosniff`, lo cual mitiga).
- U4. Los scripts de arranque/`vitrinee-platform-setup` y el repositorio `scripts/vitrinee` no se revisaron.

## Tests faltantes en caminos criticos
- Flujo x402 "pagado pero sin orden" (VIT-01); `POST /orders/:id/fulfil` sin autenticacion (VIT-02); barrido de sesiones (VIT-03); reintento de createOrder tras timeout con orden ya creada (VIT-02); `shippingCountries` en x402 (VIT-12).
- `createVitrineePool` sin pruebas; `ucp-client.ts` sin pruebas de timeout/SSRF; `verifyHttpMessageSignature` sin prueba de repeticion.


---

## Estado de los arreglos

Rama `cc/fix-vitrinee`, sin push, sin merge, sin despliegue. Cambio de operación a tener en cuenta: `GET /orders` y `POST /orders/:id/fulfil` ahora exigen `Authorization: Bearer <ORDERS_ADMIN_TOKEN>` (variable nueva, mínimo 24 caracteres; sin ella esas rutas responden 401 a todos). En la plataforma el token se hereda del entorno y vale para todas las tiendas. El panel `vitrinee-dashboard` lo pide una vez por pestaña y la consola `vitrinee-console` lo lee de su entorno. Hay que definir `ORDERS_ADMIN_TOKEN` antes de desplegar o el panel dejará de listar pedidos.

| Hallazgo | Estado |
|---|---|
| VIT-01 | ARREGLADO EN PARTE. Se quitó la causa que probaba el test: ahora una compra lee cada producto una sola vez (caché de 5 s en `product-cache.ts`), así que el precio cobrado y el de la orden no pueden divergir. Además el caso "pago que no puede respaldar un recibo" deja un log estructurado `SETTLEMENT_UNACCOUNTED`. NO ARREGLADO: persistir una "liquidación huérfana" para recuperarla tras un reinicio o una caída de la base (necesita tabla o campo nuevo en el `OrderStore` y su pruebas contra Postgres). |
| VIT-02 | ARREGLADO. (a) `/orders` y `/fulfil` solo con token de operador; (b) `createOrder` de Jumpseller (lista las últimas 100 órdenes y busca `Vitrinee <reference>`) y de Shopify (etiqueta `vitrinee-ref-<reference>` y consulta por etiqueta) devuelve la orden ya creada en vez de hacer otra. NO ARREGLADO: (c) derivar el `reference` del hash de la liquidación al reconciliar UCP (hoy el `orderId` nuevo sigue distinto), y la búsqueda de Jumpseller es de mejor esfuerzo porque su API no busca por nota. |
| VIT-03 | ARREGLADO EN PARTE. Barrido de sesiones vencidas en memoria al crear nuevas (`sweepExpired`) y tope de 120 sesiones por minuto por IP (429). NO ARREGLADO: el barrido de `vitrinee.checkout_sessions` en Postgres (el SQL no se puede probar sin tocar una base). |
| VIT-04 | NO ARREGLADO. Exigir AP2 siempre que haya lista blanca cambia una decisión ya tomada (VT-49, T172) y puede romper tiendas que usan solo la lista; es decisión del dueño. El test sigue como `it.fails`. |
| VIT-05 | ARREGLADO. Caché de búsquedas de slug acotada a 1.000 entradas. Falta el límite por IP antes de `routeHost` (infra). |
| VIT-06 | ARREGLADO EN PARTE. Una compra lee el producto una vez y las repeticiones dentro de 5 s no tocan al comerciante; se invalida al crear una orden. NO ARREGLADO: limitador por IP en el resto de rutas públicas (`/products`, `/receipts`): conviene hacerlo en el gateway de delante. |
| VIT-07 | ARREGLADO. `checkSettlement` con timeout de 5 s, nunca lanza (devuelve `ok:false` con motivo) y pagina los efectos de Horizon (hasta 5 páginas de 200). Falta limitar por IP las llamadas a `/receipts/verify`. |
| VIT-08 | ARREGLADO EN PARTE. "Local" se decide por el host de la URL, no por una búsqueda de texto, y con `VITRINEE_DATABASE_CA` la conexión verifica el certificado. NO ARREGLADO: sin esa variable se mantiene `rejectUnauthorized: false` (hace falta que el dueño consiga la CA del pooler de Supabase). |
| VIT-09 | ARREGLADO EN PARTE. Máximo de 5 tiendas por cuenta y 10 registros por hora por IP. NO ARREGLADO: reservar el slug antes de financiar la llave (necesita una operación atómica en la base) y la verificación de propiedad de la marca. |
| VIT-10 | ARREGLADO. Un reto vivo por cuenta (pedir otro reemplaza al anterior), al llegar al tope se descarta el más viejo en vez de bloquear a todos, y 30 retos por minuto por IP. |
| VIT-11 | ARREGLADO. `OrderLineInput.unitPriceLocal` lleva lo cobrado y los adaptadores de Shopify y Jumpseller lo usan; el gateway lo envía siempre. NO ARREGLADO: dejar de validar stock tras el cobro (tests existentes exigen `OutOfStock` en `createOrder`; es decisión de producto, ver reembolso por escrow). |
| VIT-12 | ARREGLADO. El checkout x402 responde 400 antes del 402 para un país fuera de `policies.shippingCountries`. |
| VIT-13 | ARREGLADO EN PARTE. El cliente UCP ahora tiene timeout de 10 s, no sigue redirecciones, limita el cuerpo a 2 MB y rechaza http no local y direcciones privadas o de metadatos. NO ARREGLADO: nombres de host que resuelven a una IP privada (rebinding), que exige el lector fijado del gateway. |
| VIT-14 | ARREGLADO. Las respuestas públicas llevan `platform_rejected` y `anchor_failed` en vez del texto; el detalle solo lo ve el operador (`/orders`, `/fulfil`). |
| VIT-15 | ARREGLADO. La cookie lleva `jti` y `logout` la revoca en memoria del proceso (se pierde al reiniciar, y expira de todos modos a las 12 h). |
| VIT-16 | ARREGLADO. `created` más viejo que `maxAgeSeconds` (300 s por defecto) da `expired` cuando el verificador pasa `now`. |
| VIT-17 | ARREGLADO EN PARTE. `ShopifyHttpError`, `ShopifyGraphqlError` y `JumpsellerHttpError` ahora son `VitrineeError`. NO ARREGLADO: los flotantes de Jumpseller (su API exige números JSON; ya se valida y hoy solo se usa CLP sin decimales). |
| VIT-18 | ARREGLADO. Las claves de idempotencia del cliente entran al `Set` con prefijo `idem:`. |
| VIT-19 | ARREGLADO. La repetición escribe la orden que tiene la tienda ahora, no la copia vieja. |
| VIT-20 | ARREGLADO. Una sola reconstrucción por slug aunque lleguen dos peticiones a la vez; al reconstruir o desactivar una tienda también se detiene su `AnchorWorker`. |
| VIT-21 | ARREGLADO EN PARTE. Se avisa en el log cuando la evidencia de disputas se guarda solo en memoria. NO ARREGLADO: rehusar `ESCROW_CONTRACT_ID` sin almacén persistente y mover los datos personales fuera de la query del GET (cambia el contrato público). |
| VIT-22 | NO ARREGLADO. Fijar saltos de `trust proxy` y exigir `PUBLIC_BASE_URL` depende de la topología real de Render y Cloudflare; hay que confirmarla con el dueño. |
