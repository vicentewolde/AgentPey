# Revisión a fondo del repo, 29-dic-2026

Revisión pedida por Vicente (vía Principal, 29-dic-2026). Rama `revision-29dic`, desde `origin/main` (`0879991`). Nada de esto se ha subido: sin push, sin merge, sin deploy, sin tocar bases de datos ni servicios.

## Resumen en lenguaje llano

Se revisó todo el código (19 paquetes, 9 apps y los contratos en Rust) con seis revisores en paralelo, solo lectura. **No hay hallazgos críticos** y **no hay secretos reales versionados** (ni llaves de Stellar, ni claves de proveedores, ni contraseñas en URLs; `.env.local` nunca se agregó al historial).

Lo que sí hay: **12 hallazgos de gravedad alta, 51 medios y 50 bajos** (113 en total). Lo más grave es lo que cualquier persona de internet puede provocar **sin iniciar sesión**:

1. Una sola petición (`GET https://agentpey.com/brand`) puede tumbar los seis servicios (WEB-01).
2. RealOps deja entrar a la cuenta de cualquier correo si no está configurada la clave de correo (WEB-02). **Hoy `RESEND_API_KEY` está vacía en producción**, así que está activo; es la decisión C-119 documentada, pero conviene cerrarla.
3. Se pueden crear sesiones sin límite que gastan USDC de testnet de la reserva y memoria (WEB-03).
4. Dos peticiones simultáneas con la misma `Idempotency-Key` pagan dos veces (COM-01 y PAR-01), y el secreto del webhook queda en claro en la base (PAR-02).
5. Un diagnóstico gratis público permite SSRF hacia direcciones internas (COM-02).

En el núcleo de autorización (credencial, Mandato, `perDay`, revocación) **no se encontró ningún bypass** como el histórico `B-25`: la verificación JWS, el dinero en `bigint` y el fallo cerrado de `mayHaveBeenPaid` están bien. Los contratos no tienen doble liberación, reentrada ni desbordes; sus riesgos son de diseño (garantías que no vencen, fondos sin salida, un operador que puede registrar un `hold` falso).

## Cuadro por área

| Área | Alta | Media | Baja | Informe |
|---|---|---|---|---|
| Web, RealOps, SignalDesk, gateway y demás apps | 3 | 10 | 9 | [web-apps](docs/revision-29dic/web-apps.md) |
| Vitrinee (gateway, adaptadores, ancla) | 3 | 10 | 9 | [vitrinee](docs/revision-29dic/vitrinee.md) |
| Comercios, directorio y tenancy | 2 | 7 | 6 | [comercios-directorio](docs/revision-29dic/comercios-directorio.md) |
| Partner API, AP2, UCP, resolve, config y secretos | 2 | 7 | 9 | [partner-config](docs/revision-29dic/partner-config.md) |
| Contratos Soroban (Rust) | 2 | 9 | 7 | [contratos](docs/revision-29dic/contratos.md) |
| Núcleo de autorización, MCP, agente, vault, CLI | 0 | 8 | 10 | [nucleo-mcp](docs/revision-29dic/nucleo-mcp.md) |

## Qué arreglar primero (orden sugerido)

Criterio: lo que se puede explotar hoy desde internet, sin cuenta, y es barato de cerrar.

1. **WEB-01** (ARREGLADO en la rama `cc/fix-web01-web02`, sin desplegar): `serveStatic` debe comprobar que la ruta es un archivo y manejar el error del stream. Hoy un `GET /brand` mata el proceso.
2. **WEB-02** (ARREGLADO en la rama `cc/fix-web01-web02`, sin desplegar; con HTTPS y sin clave de correo, `/entrar` responde 503 salvo `REALOPS_ALLOW_UNVERIFIED_LOGIN=1`): en producción, exigir `RESEND_API_KEY` o responder 503 en `/entrar` de RealOps. Requiere decidir qué pasa con C-119 (es decisión de Vicente, no se cambió).
3. **Gateway, un solo cambio para varios hallazgos**: sobrescribir `X-Forwarded-For` (WEB-04; detrás de Cloudflare conviene `CF-Connecting-IP`) y añadir cabeceras de seguridad `X-Frame-Options`, `nosniff`, HSTS (WEB-06).
4. **COM-01 / PAR-01 / PAR-02**: la idempotencia debe reservar la clave antes de ejecutar (insert único) y no guardar el secreto del webhook en la fila cacheada.
5. **WEB-03, VIT-03, WEB-09, WEB-10**: límites de tasa y topes de memoria en los endpoints públicos que escriben o gastan.
6. **COM-02 / COM-03 / WEB-08**: SSRF (redirecciones, sitemaps, rebinding de DNS, rangos privados incompletos).
7. **COM-08**: los estados `suspended` de partner y tenant hoy no frenan nada.
8. **PAR-04 / WEB-11 / COR-06 / VIT-08 / COM-07**: Postgres con `rejectUnauthorized:false` en siete sitios. Con la base en el mismo Dell (red interna) el riesgo real es bajo, pero conviene unificar el módulo y dejar CA configurable.
9. **PAR-06**: no hay CI del monorepo; `pnpm check` no corre en ningún pull request.
10. Decisiones de diseño de contratos (CTR-01, CTR-02, CTR-03/04): requieren decisión de Vicente y redespliegue en testnet; no se tocaron.

## Lo que se revisó y está bien

- Verificación de credenciales JWS: `alg` y `typ` fijados, llave tomada del payload y no del token, `kid` solo se cruza.
- Dinero en `bigint` en el cobro; `mayHaveBeenPaid` falla cerrado; revocación consultada en cadena al firmar cada intent.
- OAuth del MCP con PKCE S256, redirección exacta y audiencia.
- API keys guardadas con SHA-256, buscadas por hash y comparadas con `timingSafeEqual`; aislamiento por tenant con 404 uniformes.
- Firma de webhooks con HMAC y ventana de 5 minutos; SSRF de webhooks y de lectura de perfiles UCP bien endurecido (salvo el rebinding, WEB-08).
- Todo el SQL revisado está parametrizado. Escapado de HTML sistemático en RealOps, SignalDesk y status-dashboard: no se halló XSS.
- Sellado de secretos (AES-GCM con contexto), tokens de enlace mágico de 256 bits con un solo uso.
- No hay `any` ni `throw new Error` genérico en el código de producción de las áreas del núcleo (hay unos pocos en gateway, RealOps y la consola; ver WEB-19).

## Documentación desactualizada

Corregida en esta rama (ver el commit): `CLAUDE.md`, `AGENTS.md` (fila de la Fase 11, regla 5 de Vitrinee vencida, contradicción de la Fase 10, aclaración de rutas por máquina) y `README.md` (evidencia de octubre). Pendiente y no tocado, por ser de código o de decisión: comentarios históricos en `packages/partner-sdk/src/index.ts:46-50` y `packages/partner-api/src/webhooks.ts`, el script `exp:sync` en `package.json`, y el header `agentpay-signature` (renombrarlo rompería a integradores).

## Tests escritos y qué demostraron

Se agregaron **26 archivos `*.revision29.test.ts`** (unos 420 casos de prueba, 71 marcados `it.fails`), junto a los tests existentes de cada paquete. No se modificó ningún archivo de código de producción ni ningún test previo.

**Cómo leerlos.** Un `it.fails("... (REVISION-29DIC XXX-NN)")` afirma el comportamiento **correcto** y hoy falla a propósito: demuestra el hallazgo ejecutándolo y mantiene la suite en verde. El día que alguien arregle el hallazgo, ese test pasará a fallar y avisará: basta quitar el `.fails`. Los demás son tests normales que fijan invariantes que hoy se cumplen (guardas contra regresiones).

**Confirmados al ejecutarlos (43 hallazgos):**
- Web y apps: WEB-01 (el servidor muere con `GET /brand`, probado arrancándolo de verdad en un proceso hijo), WEB-02, WEB-04 (mitad del gateway), WEB-06, WEB-10, WEB-12, WEB-14, WEB-15, WEB-16, WEB-17, WEB-21.
- Vitrinee: VIT-01, 02, 03, 04, 05, 10, 11, 12, 16, 18.
- Directorio, partner y comercios: COM-01/PAR-01 (dos `POST /v1/purchases` simultáneos ejecutan ambos), PAR-02, PAR-03, COM-08, COM-03 (13 direcciones privadas pasan `assertPublicHost`, p. ej. `::ffff:10.0.0.1`, `192.0.0.1`, `198.18.0.1`), COM-10, COM-11, PAR-10, PAR-12, PAR-13, PAR-14 (parcial), PAR-15, PAR-16.
- Núcleo y MCP: COR-01 (con matiz: el arreglo propuesto no sirve para `stellar-bazaar`, cuyo venue es un contrato), COR-02 (mitad de expiración), COR-03, COR-07, COR-08, COR-09, COR-15 (a nivel de `Registry`).

**Refutados o más acotados de lo informado:**
- **VIT-19** no pierde datos: el reintento vuelve a anclar la orden. Queda como guarda pasante; la reescritura sigue siendo innecesaria.
- **PAR-14**: la mayoría de los rangos privados SÍ se rechazan (IPv4 mapeado en IPv6, CGNAT, `169.254/16`, `fc00::/7`, `fe80::1`, y las formas decimal/hex/octal de IPv4). Los huecos reales son `198.18.0.0/15`, `febf::1`, NAT64, 6to4, `100::1` y `::7f00:1`.
- **COR-11** es peor de lo informado: truncar la cola de la cadena del vault, o reescribirla de forma consistente, todavía pasa `verify()` (editar, reordenar, borrar y duplicar sí se detectan).
- **COR-09 (nuevo detalle):** reautorizar un `intentId` conocido con un total mayor se autoriza y se cuenta con el total viejo.
- **Observación:** `checkMandate` acepta un total de cero (el esquema rechaza cantidad menor a 1, pero un `unitAmount` en cero pasa).

**Guardas de regresión que pasan hoy** (≈250 casos): bordes de `perTx` y `perDay`, ventana del Mandato, activo/venue/`payTo` equivocados, montos cero, negativos y `bigint` enormes, JWS manipulados (`alg: none`, cambio de `alg`, bit de firma volteado, payload alterado, `kid` distinto), revocación, cadena de hashes del vault, claves de API (solo llega el SHA-256 a la base, 401 uniformes), aislamiento por tenant (404 uniforme), HMAC de webhooks con ventana de 5 minutos, enlaces mágicos (256 bits, un solo uso, caducan a los 15 min), escapado de HTML. **Ninguna guarda destapó un bypass del núcleo de autorización.**

**No se pudo probar en proceso (siguen siendo solo hallazgos por lectura):** WEB-05, WEB-13, COM-02, COM-04 a COM-07 (requieren servidor o Postgres embebido), la parte de reinicio de VIT-01 y la de Postgres de VIT-03, y todos los de contratos (`cargo` no está instalado en este equipo, así que no se escribieron tests de Rust).

**Estado de la suite en este equipo:** `pnpm run typecheck` sin errores. `pnpm -r test`: todos los paquetes pasan salvo `apps/comercios`, donde fallan 3 archivos (`guia.test.ts`, `marcas.test.ts`, `store.test.ts`) por tiempos de espera de Postgres embebido. **Fallaban igual antes de agregar nada** (corrida base sobre `origin/main`), así que no vienen de esta rama. ESLint no cubre `*.test.ts` ni `apps/*` en este repo (no hay configuración), por lo que los tests no tienen lint.

## Cómo se hizo y límites

- Revisión **estática** (lectura de código y de sus llamadores), con seis revisores en paralelo. Nada se ejecutó contra red, bases de datos, Stellar ni producción.
- Cada hallazgo fue verificado leyendo la ruta de código; los que no se pudieron confirmar están en la sección "no verificado" de cada informe. **Los hallazgos no son pruebas ejecutadas**, salvo los 43 confirmados en la sección de tests.
- No se compiló ni se corrió `cargo test` de los contratos.
- La base de tests de `apps/comercios` ya fallaba en 3 archivos antes de esta rama, por tiempos de espera de Postgres embebido (ver sección de tests).

## Índice completo por gravedad

### ALTA (12)

| ID | Hallazgo | Detalle |
|---|---|---|
| COM-01 | Idempotencia no atómica y que se desactiva sola tras el TTL | [comercios-directorio.md](docs/revision-29dic/comercios-directorio.md) |
| COM-02 | SSRF en el diagnóstico gratis (redirecciones y sitemaps sin validar host) | [comercios-directorio.md](docs/revision-29dic/comercios-directorio.md) |
| CTR-01 | El operador de la tienda puede anular la protección del comprador con un hold falso | [contratos.md](docs/revision-29dic/contratos.md) |
| CTR-02 | Fondos que llegan al escrow y no se registran con hold no tienen salida | [contratos.md](docs/revision-29dic/contratos.md) |
| PAR-01 | Idempotencia con carrera: dos POST /v1/purchases simultáneos con la misma clave pagan dos veces | [partner-config.md](docs/revision-29dic/partner-config.md) |
| PAR-02 | El secreto del webhook queda en claro en la tabla de idempotencia (y se reenvía en cada reintento) | [partner-config.md](docs/revision-29dic/partner-config.md) |
| VIT-01 | El checkout x402 puede cobrar y no dejar ni orden ni rastro (no hay recuperacion como en UCP) | [vitrinee.md](docs/revision-29dic/vitrinee.md) |
| VIT-02 | POST /orders/:id/fulfil y GET /orders son publicos y el reintento de orden en la plataforma no es idempotente | [vitrinee.md](docs/revision-29dic/vitrinee.md) |
| VIT-03 | Sesiones de checkout UCP anonimas sin tope ni limpieza (memoria o base de datos crecen sin limite) | [vitrinee.md](docs/revision-29dic/vitrinee.md) |
| WEB-01 | Cualquier visitante puede tumbar todo el servicio pidiendo un directorio estático | [web-apps.md](docs/revision-29dic/web-apps.md) |
| WEB-02 | RealOps: si falta RESEND_API_KEY el login queda abierto a cualquier correo (fail-open) | [web-apps.md](docs/revision-29dic/web-apps.md) |
| WEB-03 | /api/session/start sin autenticación ni límite: gasta llaves de la plataforma, y filtra memoria y pools de Postgres | [web-apps.md](docs/revision-29dic/web-apps.md) |

### MEDIA (51)

| ID | Hallazgo | Detalle |
|---|---|---|
| COM-03 | assertPublicHost: lista de IPs privadas incompleta y TOCTOU de DNS | [comercios-directorio.md](docs/revision-29dic/comercios-directorio.md) |
| COM-04 | Baliza /m sin autenticación: se pueden falsificar compras y "reservar" pedidos | [comercios-directorio.md](docs/revision-29dic/comercios-directorio.md) |
| COM-05 | Paneles por tienda públicos sin autenticación (datos de ventas de cada comercio) | [comercios-directorio.md](docs/revision-29dic/comercios-directorio.md) |
| COM-06 | POST /mcp sin autenticación ni límite, con amplificación de escritura | [comercios-directorio.md](docs/revision-29dic/comercios-directorio.md) |
| COM-07 | TLS a Postgres sin verificar certificado por defecto | [comercios-directorio.md](docs/revision-29dic/comercios-directorio.md) |
| COM-08 | Estado "suspended" de partner y tenant nunca se aplica (el freno no frena) | [comercios-directorio.md](docs/revision-29dic/comercios-directorio.md) |
| COM-09 | Lecturas/escrituras del directorio por id sin alcance de partner (IDOR por diseño, depende de cada llamador) | [comercios-directorio.md](docs/revision-29dic/comercios-directorio.md) |
| COR-01 | El destinatario del pago no esta fijado para las tiendas "fijas" (stellar-bazaar, signaldesk) | [nucleo-mcp.md](docs/revision-29dic/nucleo-mcp.md) |
| COR-02 | pay del MCP no vuelve a comprobar revocacion; usa el Mandato de arranque | [nucleo-mcp.md](docs/revision-29dic/nucleo-mcp.md) |
| COR-03 | El libro de gasto diario del MCP es en memoria: perDay se reinicia al reiniciar | [nucleo-mcp.md](docs/revision-29dic/nucleo-mcp.md) |
| COR-04 | Texto de tienda sin marcar como no confiable en el MCP; confirm: true lo pone el modelo | [nucleo-mcp.md](docs/revision-29dic/nucleo-mcp.md) |
| COR-05 | El mensaje que firma la billetera para un Mandato oculta lo mas sensible | [nucleo-mcp.md](docs/revision-29dic/nucleo-mcp.md) |
| COR-06 | Conexion a Postgres sin verificar certificado por defecto | [nucleo-mcp.md](docs/revision-29dic/nucleo-mcp.md) |
| COR-07 | La ventana del Mandato se evalua contra una fecha escrita por el agente | [nucleo-mcp.md](docs/revision-29dic/nucleo-mcp.md) |
| COR-08 | El CLI imprime una clave secreta si se pasa por error a --subject | [nucleo-mcp.md](docs/revision-29dic/nucleo-mcp.md) |
| CTR-03 | agent-resolve: un disputa abierta nunca vence y la garantía queda bloqueada si el árbitro no resuelve | [contratos.md](docs/revision-29dic/contratos.md) |
| CTR-04 | agent-resolve: si el reembolso no se puede entregar, resolve revierte y el bloqueo queda eterno | [contratos.md](docs/revision-29dic/contratos.md) |
| CTR-05 | agent-resolve: una sola clave de árbitro puede vaciar las garantías | [contratos.md](docs/revision-29dic/contratos.md) |
| CTR-06 | agent-resolve: el comercio puede retirar la garantía libre justo antes de un reclamo (E-19, conocido) | [contratos.md](docs/revision-29dic/contratos.md) |
| CTR-07 | purchase-escrow: si el payee no puede recibir, una compra enviada y fuera de ventana queda atrapada | [contratos.md](docs/revision-29dic/contratos.md) |
| CTR-08 | receipt-registry: cualquiera puede anclar cualquier hash a su nombre, y el monto es lo que el comercio declare | [contratos.md](docs/revision-29dic/contratos.md) |
| CTR-09 | policy-rail: el límite diario es por día UTC calendario, no deslizante | [contratos.md](docs/revision-29dic/contratos.md) |
| CTR-10 | policy-rail: el destino del pago no está restringido | [contratos.md](docs/revision-29dic/contratos.md) |
| CTR-11 | purchase-escrow: la clave del agente (owner del rail) puede congelar cualquier compra y, con el árbitro caído, forzar el reembolso total | [contratos.md](docs/revision-29dic/contratos.md) |
| PAR-03 | Errores no tipados se devuelven al partner con su texto interno y además se cachean 24 h | [partner-config.md](docs/revision-29dic/partner-config.md) |
| PAR-04 | Verificación TLS de Postgres desactivada cuando no hay CA configurada (y siempre en Vitrinee) | [partner-config.md](docs/revision-29dic/partner-config.md) |
| PAR-05 | "Confirmación humana" del veredicto es copiar y pegar con la misma llave del árbitro | [partner-config.md](docs/revision-29dic/partner-config.md) |
| PAR-06 | Sin CI para el monorepo: pnpm check no corre en ningún pull request | [partner-config.md](docs/revision-29dic/partner-config.md) |
| PAR-07 | pay() acepta cualquier activo que la tienda declare si el llamador no pasa asset; maxAmount se compara sin conocer el valor del activo | [partner-config.md](docs/revision-29dic/partner-config.md) |
| PAR-08 | El SDK de ucp-stellar usa fetch sin tiempo límite, sin tope de tamaño y siguiendo redirecciones | [partner-config.md](docs/revision-29dic/partner-config.md) |
| PAR-09 | maxTimeoutSeconds lo fija la tienda y define cuánto vive la autorización firmada de la rail | [partner-config.md](docs/revision-29dic/partner-config.md) |
| VIT-04 | La allowlist ALLOWED_PLATFORMS se salta con solo escribir la URL de una plataforma permitida en UCP-Agent | [vitrinee.md](docs/revision-29dic/vitrinee.md) |
| VIT-05 | StorefrontPool.lookups crece sin limite y cada slug distinto consulta la base | [vitrinee.md](docs/revision-29dic/vitrinee.md) |
| VIT-06 | Trafico anonimo amplificado hacia la API del comerciante y la cadena (sin cache, sin rate limit, sin timeouts uniformes) | [vitrinee.md](docs/revision-29dic/vitrinee.md) |
| VIT-07 | POST /receipts/verify y GET /receipts/:hash permiten a un anonimo disparar lecturas de Horizon y Soroban RPC arbitrarias, sin timeout, y fallan con 500 | [vitrinee.md](docs/revision-29dic/vitrinee.md) |
| VIT-08 | TLS a Postgres con rejectUnauthorized: false y la detección de "local" por regex sobre toda la cadena | [vitrinee.md](docs/revision-29dic/vitrinee.md) |
| VIT-09 | Registro de comercios sin limite por cuenta: cada registro financia una cuenta con friendbot y dispara lecturas contra credenciales ajenas | [vitrinee.md](docs/revision-29dic/vitrinee.md) |
| VIT-10 | Un tope de 2.000 retos de login pendientes permite a un anonimo bloquear el inicio de sesion de todos los duenos | [vitrinee.md](docs/revision-29dic/vitrinee.md) |
| VIT-11 | El precio y el stock se vuelven a leer de la plataforma al crear la orden, no se usa lo que se cobro | [vitrinee.md](docs/revision-29dic/vitrinee.md) |
| VIT-12 | El checkout x402 no aplica policies.shippingCountries (UCP si) | [vitrinee.md](docs/revision-29dic/vitrinee.md) |
| VIT-13 | ucp-client de @vitrinee/anchor hace fetch a URLs arbitrarias sin timeout, tope de tamano ni proteccion SSRF | [vitrinee.md](docs/revision-29dic/vitrinee.md) |
| WEB-04 | La IP del cliente se toma del primer valor de X-Forwarded-For, que controla el atacante | [web-apps.md](docs/revision-29dic/web-apps.md) |
| WEB-05 | La cookie de sesión de wallet ES el id del tenant: sin secreto aparte, sin caducidad, sin rotación y sin Secure | [web-apps.md](docs/revision-29dic/web-apps.md) |
| WEB-06 | Ninguna app web envía cabeceras de seguridad: las pantallas de firma se pueden meter en un iframe (clickjacking) | [web-apps.md](docs/revision-29dic/web-apps.md) |
| WEB-07 | El mensaje que firma la wallet no está atado a un dominio ni a un propósito | [web-apps.md](docs/revision-29dic/web-apps.md) |
| WEB-08 | SSRF por rebinding de DNS en la entrega de webhooks | [web-apps.md](docs/revision-29dic/web-apps.md) |
| WEB-09 | Endpoints públicos que escriben en la base sin límite (desafíos, sesiones de Cuenta, registros de emisor) | [web-apps.md](docs/revision-29dic/web-apps.md) |
| WEB-10 | RealOps: POST /entrar sin límite permite bombardear correos y crear cuentas basura | [web-apps.md](docs/revision-29dic/web-apps.md) |
| WEB-11 | Conexión a Postgres sin verificar el certificado (rejectUnauthorized: false) | [web-apps.md](docs/revision-29dic/web-apps.md) |
| WEB-12 | status-dashboard sin autenticación, escucha en todas las interfaces y lee con la base completa | [web-apps.md](docs/revision-29dic/web-apps.md) |
| WEB-13 | vitrinee-console: compra con la llave del agente sin autenticación y con tope controlado por el cliente | [web-apps.md](docs/revision-29dic/web-apps.md) |

### BAJA (50)

| ID | Hallazgo | Detalle |
|---|---|---|
| COM-10 | URLs de producto sin validar esquema se publican como href | [comercios-directorio.md](docs/revision-29dic/comercios-directorio.md) |
| COM-11 | emailOnDomain acepta un correo de un dominio "padre" amplio | [comercios-directorio.md](docs/revision-29dic/comercios-directorio.md) |
| COM-12 | Mapas de límites sin tope y límite del vendedor sin limpieza | [comercios-directorio.md](docs/revision-29dic/comercios-directorio.md) |
| COM-13 | Host sin validar construye enlaces absolutos | [comercios-directorio.md](docs/revision-29dic/comercios-directorio.md) |
| COM-14 | Errores genéricos y cuerpos mal formados devuelven 500 | [comercios-directorio.md](docs/revision-29dic/comercios-directorio.md) |
| COM-15 | external_ref deja pasar correos sin punto y teléfonos largos | [comercios-directorio.md](docs/revision-29dic/comercios-directorio.md) |
| COR-09 | Deduplicacion por intentId global sin atar al contenido | [nucleo-mcp.md](docs/revision-29dic/nucleo-mcp.md) |
| COR-10 | El rail local del MCP crea una cola de serializacion nueva por cada intent | [nucleo-mcp.md](docs/revision-29dic/nucleo-mcp.md) |
| COR-11 | El vault: cache de la cadena desactualizada y verificacion sobre la cache | [nucleo-mcp.md](docs/revision-29dic/nucleo-mcp.md) |
| COR-12 | El vault carga la cadena completa en cada instancia; los rechazos la hacen crecer | [nucleo-mcp.md](docs/revision-29dic/nucleo-mcp.md) |
| COR-13 | OAuth del MCP: anti-replay en memoria, sin deteccion de reuso de refresh, oraculo de la lista de billeteras | [nucleo-mcp.md](docs/revision-29dic/nucleo-mcp.md) |
| COR-14 | readOrder y handClaimToStore sin tope de tiempo/tamano en lectura | [nucleo-mcp.md](docs/revision-29dic/nucleo-mcp.md) |
| COR-15 | submitSigned reenvia el XDR firmado sin compararlo con lo preparado | [nucleo-mcp.md](docs/revision-29dic/nucleo-mcp.md) |
| COR-16 | Esquemas que aceptan combinaciones sin sentido | [nucleo-mcp.md](docs/revision-29dic/nucleo-mcp.md) |
| COR-17 | El MCP firma un enlace de descarga para cualquier order_id | [nucleo-mcp.md](docs/revision-29dic/nucleo-mcp.md) |
| COR-18 | Tres copias del mecanismo de firma y duplicados de aritmetica | [nucleo-mcp.md](docs/revision-29dic/nucleo-mcp.md) |
| CTR-12 | policy-rail: el constructor no exige la autorización del principal ni valida per_tx <= per_day | [contratos.md](docs/revision-29dic/contratos.md) |
| CTR-13 | policy-rail: valid_until y los límites son inmutables | [contratos.md](docs/revision-29dic/contratos.md) |
| CTR-14 | TTL de instancia de 90 días sin autoextensión en lecturas; archivo = pagos fallan hasta restaurar | [contratos.md](docs/revision-29dic/contratos.md) |
| CTR-15 | purchase-escrow: ventanas sin tope superior y roles no validados | [contratos.md](docs/revision-29dic/contratos.md) |
| CTR-16 | purchase-escrow: el mensaje de open no incluye la red | [contratos.md](docs/revision-29dic/contratos.md) |
| CTR-17 | agent-registry: admin único, sin rotación ni doble paso | [contratos.md](docs/revision-29dic/contratos.md) |
| CTR-18 | Tokens enviados por error a agent-resolve/policy-rail/receipt sin barrido | [contratos.md](docs/revision-29dic/contratos.md) |
| PAR-10 | verifyEvidenceRead no comprueba la expiración (depende de que todo llamador lo haga) | [partner-config.md](docs/revision-29dic/partner-config.md) |
| PAR-11 | El enlace de lectura de evidencia es reutilizable durante sus 15 minutos y no se liga a método/IP | [partner-config.md](docs/revision-29dic/partner-config.md) |
| PAR-12 | SDK de partner permite http:// a cualquier host con la API key en la cabecera | [partner-config.md](docs/revision-29dic/partner-config.md) |
| PAR-13 | new URL(path, baseUrl) descarta el prefijo de ruta del baseUrl | [partner-config.md](docs/revision-29dic/partner-config.md) |
| PAR-14 | Cobertura incompleta de rangos privados en webhook-url.ts | [partner-config.md](docs/revision-29dic/partner-config.md) |
| PAR-15 | canonicalize ordena con localeCompare (depende del locale del proceso) | [partner-config.md](docs/revision-29dic/partner-config.md) |
| PAR-16 | return_url permite orígenes http: | [partner-config.md](docs/revision-29dic/partner-config.md) |
| PAR-17 | Cadena AP2 cerrada: sin registro de "ya usada" (anti-replay lo debe aportar el llamador) | [partner-config.md](docs/revision-29dic/partner-config.md) |
| PAR-18 | Higiene de archivos versionados | [partner-config.md](docs/revision-29dic/partner-config.md) |
| VIT-14 | platformError y anchor.lastError se exponen publicamente | [vitrinee.md](docs/revision-29dic/vitrinee.md) |
| VIT-15 | Sesion del portal sin revocacion y sin rotacion | [vitrinee.md](docs/revision-29dic/vitrinee.md) |
| VIT-16 | verifyHttpMessageSignature no exige frescura | [vitrinee.md](docs/revision-29dic/vitrinee.md) |
| VIT-17 | Flotantes en el borde con Jumpseller (acotado) y errores propios que no son VitrineeError | [vitrinee.md](docs/revision-29dic/vitrinee.md) |
| VIT-18 | Idempotency-Key y los candados comparten el mismo Set (deps.inFlight) sin namespace | [vitrinee.md](docs/revision-29dic/vitrinee.md) |
| VIT-19 | keepReplayed puede reescribir una orden con una copia vieja | [vitrinee.md](docs/revision-29dic/vitrinee.md) |
| VIT-20 | Reconstruccion concurrente de tiendas en StorefrontPool.get (latente) | [vitrinee.md](docs/revision-29dic/vitrinee.md) |
| VIT-21 | Persistencia en memoria por defecto de evidencia de disputas y datos personales en la URL del GET checkout | [vitrinee.md](docs/revision-29dic/vitrinee.md) |
| VIT-22 | trust proxy: true y Host sin validar en modo tienda unica | [vitrinee.md](docs/revision-29dic/vitrinee.md) |
| WEB-14 | Cookies mal formadas dan 500 en vez de 400 | [web-apps.md](docs/revision-29dic/web-apps.md) |
| WEB-15 | El enlace mágico se canjea con GET y se consume al previsualizarlo | [web-apps.md](docs/revision-29dic/web-apps.md) |
| WEB-16 | Logout por GET y sesiones de RealOps guardadas en claro | [web-apps.md](docs/revision-29dic/web-apps.md) |
| WEB-17 | Webhooks: 408 y 429 se tratan como no reintentables, y la cola de fallidos pierde entradas | [web-apps.md](docs/revision-29dic/web-apps.md) |
| WEB-18 | Receptor de webhooks de órdenes: lista pública, anti-replay en memoria y cuota de lecturas de perfil agotable | [web-apps.md](docs/revision-29dic/web-apps.md) |
| WEB-19 | new Error(...) genérico en lugar de AgentPassError/VitrineeError | [web-apps.md](docs/revision-29dic/web-apps.md) |
| WEB-20 | readJsonBody convierte un cuerpo demasiado grande o inválido en {} | [web-apps.md](docs/revision-29dic/web-apps.md) |
| WEB-21 | SignalDesk concede créditos antes de registrar la entrega | [web-apps.md](docs/revision-29dic/web-apps.md) |
| WEB-22 | Deuda técnica y comentarios desactualizados | [web-apps.md](docs/revision-29dic/web-apps.md) |

## Estado de los arreglos (rama `cc/fix-revision-29dic`, 29-dic)

Los arreglos están en la rama local `cc/fix-revision-29dic` (no empujada, no desplegada). El detalle por hallazgo está al final de cada informe de `docs/revision-29dic/` ("Estado de los arreglos").

**Verificación:** typecheck y build limpios; toda la suite pasa. `apps/comercios/src/store.test.ts` agota el tiempo bajo carga (ya pasaba así antes) y pasa corriéndolo solo.

**Necesita decisión tuya (no se tocó):**
- Contratos Rust (CTR-xx): sin `cargo` en el Dell y requieren redeploy en testnet.
- COR-03 (gasto diario del MCP en memoria), COR-05 (versionar el mensaje de firma), COR-12, COR-13, COR-15, COR-17.
- COM-05 (¿el panel de ventas es público a propósito?), VIT-04 (revierte VT-49), PAR-05, PAR-11, WEB-18.
- WEB-03 (exigir wallet verificada y atar `perDay` al pagador), WEB-05 (token de sesión aparte).

**Parciales, pendientes de infra o esquema:**
- Doble pago por idempotencia (COM-01/PAR-01): hoy hay reserva en memoria del proceso (suficiente con una sola instancia, que es el caso del Dell). Con varias instancias hace falta una reserva en SQL con columna de estado (cambio de esquema).
- TLS verificado a Postgres: se activa con `POSTGRES_CA_CERT` (y `POSTGRES_REQUIRE_CA=1` / `POSTGRES_REQUIRE_VERIFIED_TLS=1`); sin esas variables sigue cifrado pero sin verificar.

**Antes de desplegar al Dell (variables y efectos):**
- `VITRINEE_ORDERS_ADMIN_TOKEN` (24+ caracteres; el gateway lo reparte a Vitrinee como `ORDERS_ADMIN_TOKEN`): sin él, `/orders` y `/fulfil` de Vitrinee responden 401. Los paneles `vitrinee-dashboard` y `vitrinee-console` usan el mismo valor.
- `STATUS_TOKEN`: sin él, el status-dashboard no arranca.
- `GATEWAY_TRUSTED_PROXY_HOPS`: con Cloudflare delante probablemente 2 (en el Dell el túnel); si no, los límites por IP se rompen.
- RealOps: sin `RESEND_API_KEY` el ingreso queda cerrado en https, salvo `REALOPS_ALLOW_UNVERIFIED_LOGIN=1`.
- `/api/wallet/challenge` ahora pide `?purpose=`; los clientes externos viejos fallan.
- Las sesiones de RealOps guardadas antes del cambio dejan de valer (una vez).

Tras la revisión de código (revisor, 30-dic): se cableó `ORDERS_ADMIN_TOKEN` en el gateway (`VITRINEE_ORDERS_ADMIN_TOKEN`, también en `render.yaml`), y el tope global de 200 sesiones demo por hora ya no rechaza: solo deja un aviso en el log (el límite por IP sigue). Veredicto del revisor: seguro de mergear con el OK del dueño; nada afloja la autorización.

PAR-06 (CI): el workflow propuesto está en `docs/revision-29dic/check.yml.propuesta`. Se dejó fuera de la rama porque el token de este agente no puede crear workflows; para activarlo, cópialo a `.github/workflows/check.yml` desde tu cuenta.
