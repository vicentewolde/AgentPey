# Decisiones — Fase 10 (Compras protegidas con la comunidad y tótem de llegada)

> Prefijo `Y-`. Cada decisión con su motivo y la alternativa descartada. Las que cruzan fases van a
> [`docs/DECISIONES.md`](../DECISIONES.md) con prefijo `P-` (la que abre esta fase es `P-24`); las que tocan Vitrinee por dentro,
> a su `DECISIONES.md` con prefijo `VT-`.

`Y-1`, `Y-4` y `Y-5` las **decidió el usuario** el 10-nov. `Y-2`, `Y-3` y `Y-6` las propuso Claude Code al leer el código y el usuario las aprobó con el spec el 10-nov.

---

### Y-1 · `confirm` lo autoriza la wallet de la persona (la `principal()` del rail), no la llave del agente · `Vigente` (decidida el 10-nov)
**Fecha:** 2026-11-10 · **Tareas:** T182, T185

`open` de un pagador-rail se autoriza con la firma de la llave de agente (`owner()`), porque el rail solo autoriza `transfer`.
Confirmar libera el pago al comercio: si lo firmara la misma llave del agente, un agente comprometido o engañado liberaría plata
sin que la persona lo supiera. `confirm` exige entonces la autorización de `principal()` (la wallet de la persona), y un pagador
clásico firma la llamada él mismo. El asistente entrega un enlace a una página de firma y nunca confirma solo.

**Alternativa descartada: la firma de la llave de agente sobre un mensaje propio** (como `open`). Reutilizaba un patrón probado
y evitaba una página de firma, pero deja que el agente libere el pago sin la persona.

### Y-2 · Tapline usa un escrow v2 nuevo; el de `agentcommerce` no se redespliega · `Vigente` (aprobada con el spec el 10-nov)
**Fecha:** 2026-11-10 · **Tareas:** T182, T183, T191

Un contrato por tienda (`X-11`). El de `agentcommerce` (`CBQFELK5…DO27A`) es el de la demo en vivo y la Fase 9 lo dejó funcionando
con el wasm anterior; cambiarlo a mitad del sprint arriesga esa demo. Tapline estrena el wasm v2 y la lista de hashes permitidos
(`PURCHASE_ESCROW_WASM_HASHES`) acepta los dos. **Alternativa descartada: redesplegar `agentcommerce` con el v2:** unifica, pero
toca la tienda de la demo y exige tocar `VITRINEE_COMERCIO_ESCROWS`.

### Y-3 · La evidencia vive fuera de la red; su huella entra en el reclamo y el reclamo es el `claim_hash` · `Vigente` (aprobada con el spec el 10-nov)
**Fecha:** 2026-11-10 · **Tarea:** T184

El escrow guarda 32 bytes por disputa. El archivo (foto, PDF) se guarda en la tienda con tope de tamaño y se sirve al árbitro con
un enlace firmado; su sha256 va dentro del reclamo firmado, y el sha256 del reclamo es el `claim_hash`. Así no se cambia el
contrato y un archivo alterado deja de coincidir. **Alternativa descartada: guardar los archivos en un almacenamiento
externo (IPFS u otro servicio):** un tercero nuevo, fuera de lo que prometió el formulario ("sin terceros nuevos" sigue siendo la
regla de la casa), y sin ganancia de verificación porque la huella ya viaja en la red.

### Y-4 · La cuenta de gasto por persona entra a esta fase (`R-33`, T171) · `Vigente` (decidida el 10-nov)
**Fecha:** 2026-11-10 · **Tareas:** T186, T187, T189 · Reabre `P-20` solo para esto

`P-20` pasó T171 a una fase futura. El formulario prometió que cada comprador tiene su propia cuenta de gasto, con sus topes y
fondeada desde su wallet. Se retoma tal como la decidió `R-33`: un `policy_rail` por persona, una llave de agente derivada por
persona (SEP-0005, `packages/tenancy`) y una lista cerrada de wallets. **Alternativa descartada: dejar la cuenta por persona fuera:**
incumplía lo enviado.

### Y-5 · Un producto digital se entrega con un enlace de descarga único; la primera descarga marca la entrega · `Vigente` (decidida el 10-nov)
**Fecha:** 2026-11-10 · **Tarea:** T188

El flujo de la Fase 9 supone un despacho físico leído de Shopify. Para un digital, la tienda emite un enlace único por pedido y
la primera descarga llama `mark_shipped`: abre la ventana de liberación y desde ahí la persona confirma o reclama.
**Alternativa descartada: que el comercio marque el pedido entregado a mano:** menos código, pero manual y sin prueba de que el
archivo llegó.

### Y-6 · La asistencia se ancla como una huella, sin datos personales en la red · `Vigente` (aprobada con el spec el 10-nov)
**Fecha:** 2026-11-10 · **Tarea:** T201 (extra: lo enviado al capítulo no promete la asistencia en Stellar; solo aplica si se hace)

La llegada de una persona a un evento se guarda en el servicio del tótem; en Stellar se ancla solo la huella (hash) de un registro
firmado, con el evento y la hora. Ningún nombre, correo ni identificador de persona va a la red. Se decide en la tarea si reutiliza
`receipt-registry` (otro workspace de Cargo, con permiso del usuario) o lleva un contrato propio; nada en mainnet.
**Alternativa descartada: guardar la asistencia entera en la red:** mezcla datos personales con un registro que no se puede borrar.

### Y-7 · Las páginas de AgentPey siguen el diseño de sus publicaciones, con una hoja de estilos única · `Vigente` (decidida el 11-nov)
**Fecha:** 2026-11-11 · **Tarea:** T207 · Pedido del usuario: «mejorar el diseño de todas las páginas… que sigan el nuevo diseño que creé en las publicaciones»

El diseño de las publicaciones de AgentPey (sesión de AgentSales, `docs/marca/agentpey/DISENO.md` de ese proyecto) pasa a todas
las páginas: negro o niebla, tinta `#1d1d1f`, un solo azul `#176bff`, degradado azul a menta en una sola palabra, Inter Tight 600
e Inter, tarjetas sin bordes ni sombras. Se dejan Bricolage Grotesque, Instrument Sans, DM Mono y el naranja `#ff5a36`.

Lo que ese diseño no define para la web se define aquí y se documenta en [DISENO-WEB.md](DISENO-WEB.md): enlaces `#0a5bd9`
(el azul de marca sobre la niebla da 4,2:1, bajo el mínimo AA), botones en píldora con el acento, foco con contorno del acento,
estados bien, mal y aviso con su par claro y oscuro, monoespaciada del sistema solo para hashes, y modo oscuro por la preferencia
del sistema (la portada, siempre oscura). Todo vive en `apps/web/public/brand/agentpey.css`; el gateway de Vitrinee sirve el mismo
archivo en sus dominios (`packages/vitrinee-gateway/src/brand.ts`) y la página de inicio de sesión del MCP lo lleva en línea por su CSP.

Decisiones del usuario (11-nov): la portada se rehace al estilo nuevo; las 13 páginas van de una vez; T207 va antes de T182.

**Motivo.** Una sola hoja impide que las páginas se vuelvan a separar, que es lo que pasó con la portada del 10-nov. **Alternativas
descartadas:** copiar los tokens en cada página (se separan otra vez); un paquete de componentes (las páginas son HTML estático y una
plantilla en TypeScript, sin un framework común).

### Y-8 · La compra guarda cuándo la confirmó el comprador (`confirmed_at`), no solo un evento · `Vigente` (11-nov)
**Fecha:** 2026-11-11 · **Tarea:** T182 · Hallazgo de la revisión independiente

`confirm` y `release` dejan la compra en `Released`. Sin un campo, la única diferencia sería el evento `Confirmed`, y la RPC de Soroban
guarda eventos unos pocos días; la página pública de compras de Tapline (T195) lee de Stellar y tiene que decir «confirmada». `Purchase`
suma `confirmed_at: u64` (0 si no se confirmó) y el esquema de almacenamiento pasa a 2. El lector TypeScript lo trata como opcional, así
que el escrow v1 de `agentcommerce` se sigue leyendo igual. **Alternativas descartadas:** un estado nuevo `Confirmed` (obliga a cambiar
cada lector del estado: tienda, MCP, página en vivo); depender del evento (se pierde).

### Y-9 · El contrato de Tapline se despliega al darla de alta (T191); T183 prueba el v2 en el escrow de ensayo · `Vigente` (11-nov)

**Contexto.** `deploy:purchase-escrow --store` lee la cuenta firmante (`operator`) y la de cobro (`payee`) del perfil UCP
vivo de la tienda (`X-4`). Tapline todavía no está en Vitrinee: su cuenta firmante la crea el alta (`onboarding.ts`), que es
T191.

**Decisión.** T183 despliega el v2 en el escrow de ensayo (el v1 queda en `retiredPurchaseEscrows`), lo agrega a la lista
de hashes permitidos y hace allí el ensayo de liberación por confirmación y por vencimiento. El contrato de Tapline se
despliega en T191, recién dada de alta, con el mismo wasm, el cobro en `GBNELM66…F2UAT` (dado por el usuario el 11-nov)
y los plazos de `agentcommerce`: 600 s para liberar, 900 para responder y 3600 para el árbitro.

**Motivo.** Escribir a mano el `operator` rompería `X-4`, y crear la llave de Tapline fuera del alta la dejaría fuera de la
base sellada de la plataforma. **Alternativa descartada:** un `--operator` manual en el script.

### Y-10 · Una foto llega al reclamo como un código de evidencia; el archivo nunca pasa por el chat · `Vigente` (13-nov, aprobada por el usuario)

**Contexto.** El reclamo sella la huella de cada archivo al firmarse (`Y-3`), así que la huella tiene que existir antes de
abrirlo. El modelo no puede pasar los bytes de una foto a una herramienta sin riesgo de alterarlos, y la tienda solo guarda
un archivo que el reclamo sellado nombra (T184).

**Decisión.** `attach_evidence` entrega un enlace a `agentpey.com/resolve/evidencia`. Ahí el navegador de la persona achica
la foto a un JPEG de hasta 2 MB (sin sus metadatos, ubicación incluida), calcula su sha256 y muestra un código
`ap-evidence:v1:<sha256>:<tipo>:<bytes>:<nombre>`. La persona lo pega en el chat, `open_claim` lo convierte en la entrada
del archivo y lo sella; un código que no se lee se rechaza antes de firmar. Con el reclamo abierto, la misma página envía el
archivo a la tienda, que lo acepta solo si calza con la huella. No cambian la tienda ni el contrato.
**Alternativa descartada: que la tienda guarde la foto antes del reclamo.** Ahorraba copiar un código, pero rompía la regla
de T184 y obligaba a firmar la subida con la wallet.

### Y-11 · La descarga de un producto digital la firma quien pagó; el archivo lo trae la tienda desde donde el comercio lo guarda · `Vigente` (15-nov, aplicada en T188; aprobada por el usuario el 15-nov)

**Contexto.** `Y-5` dice que un pedido digital recibe un enlace de descarga único y que la primera descarga marca la entrega.
Al implementarlo apareció que la página del pedido es pública (cualquiera con el recibo la lee, y muestra el `checkout_id`),
y que la sesión de checkout no tiene control de acceso: un enlace secreto puesto ahí se filtraría. Shopify, sin apps de pago
(`Y-5`), no entrega archivos por sí solo.

**Decisión.**
1. **Qué es digital:** la tienda lo declara, producto por producto, con el archivo de cada uno (`DIGITAL_PRODUCTS`, o
   `COMERCIO_DIGITAL_PRODUCTS` por slug en la plataforma). Solo un pedido hecho entero de productos digitales se entrega por
   descarga; uno mixto sigue el camino físico, como antes.
2. **Quién descarga:** el enlace lo firma quien pagó, con su propia llave de Stellar, y vence en minutos (como los enlaces de
   lectura de evidencia, `Y-3`): la cuenta clásica que pagó, o, si pagó un `policy_rail`, su dueño (el agente) o su principal
   (la wallet de la persona), leídos de la red. El MCP firma uno nuevo cada vez que la persona lo pide (`get_order` →
   `download`). La página pública del pedido solo dice que es digital; nunca muestra un enlace.
3. **Dónde vive el archivo:** donde el comercio lo guarda (por ejemplo, en Archivos de Shopify), en una URL https que la
   tienda lee del lado del servidor y entrega al comprador, que nunca la ve. Tope de 25 MB.
4. **Entrega:** se registra cuando el archivo salió de la tienda; abre la ventana del escrow igual que un paquete despachado.
   Las descargas siguientes entregan el archivo de nuevo y no cambian nada.

**Alternativas descartadas.** (a) **Un enlace con un secreto, mostrado en el pedido o en el checkout:** ambos son legibles
por terceros. (b) **Guardar los archivos en Postgres de la plataforma:** más código y almacenamiento para algo que el comercio
ya tiene en Shopify. (c) **Un enlace de un solo uso:** quien pierde el archivo no podría volver a bajarlo; la entrega igual se
registra una sola vez. **Riesgo que queda:** la URL donde el comercio guarda el archivo es pública si alguien la conoce; la
tienda nunca la muestra, pero no la protege. Para la credencial del evento en testnet basta; para un archivo de valor haría
falta un almacenamiento privado.

### Y-12 · AgentPey Names: los nombres viven en un archivo versionado y las páginas solo muestran lo que responde la federación · `Vigente` (2-dic, a pedido del usuario)

**Contexto.** El usuario pidió que `vicente*agentpey.com` funcione como nombre de pago en cualquier wallet de Stellar, y
después una página por persona en `agentpey.com/names/<nombre>` ("como la cuenta de cada uno"). El nombre del producto lo
eligió él: **AgentPey Names**.

**Decisión.**
1. `agentpey.com` publica `/.well-known/stellar.toml` (SEP-1) y `/federation` (SEP-2), abiertos a cualquier origen.
2. Los nombres están en `apps/web/names.json`, validado con zod al arrancar: agregar a alguien es un cambio revisado del
   archivo, sin base de datos ni alta pública todavía.
3. La federación no depende de la red: el nombre entrega una cuenta y la wallet decide si paga en mainnet o en testnet. La
   cuenta de Vicente (`GBMK…Y7GN`, su wallet de Stellar Passport) existe en las dos.
4. Las páginas no firman ni mueven fondos. El QR lleva la cuenta sola (lo lee el escáner de cualquier wallet); el botón
   ofrece además un pedido de pago SEP-7. La tarjeta comprueba en vivo, desde el navegador de quien la abre, el `stellar.toml`,
   la federación y la cuenta en Horizon de mainnet.
5. Las páginas están en inglés y usan `/brand/agentpey.css` (`Y-7`).

**Alternativas descartadas.** (a) **Base de datos y alta abierta:** sin verificación de identidad ni moderación sería abrir
nombres a cualquiera; queda para cuando se defina. (b) **El QR con el pedido SEP-7:** no todos los escáneres de wallet lo leen;
la cuenta sola sí. (c) **Otro nombre de producto** (Starred, Asterisco y otros, propuestos el 2-dic): el usuario se quedó con
AgentPey Names.

### Y-13 · Tapline se muestra como Countab, en countab.com; por dentro sigue siendo la misma tienda · `Vigente` (2-dic, a pedido del usuario)

**Contexto.** Para postular, el usuario quiere mostrar una tienda real funcionando que se vea independiente de AgentPey.
Tapline vivía en `tapline.agentpey.com`. El usuario tiene `countab.com` en GoDaddy.

**Decisión.**
1. Se renombra **la misma** tienda de Shopify a Countab y `countab.com` pasa a ser su dominio principal;
   `tapline.agentpey.com` redirige ahí.
2. Hacia afuera todo dice Countab: nombre, productos, imágenes, URLs, páginas y política de privacidad.
3. Por dentro no cambia nada: el identificador `tapline` en Vitrinee, su escrow, su cuenta de cobro, su llave de firma
   y las credenciales de los compradores que la incluyen ("por dentro sabemos que es lo mismo", el usuario).
4. El nombre público lo da `VITRINEE_COMERCIO_NAMES` (`tapline=Countab`), con el mismo patrón que los escrows: no se
   toca la base de datos de producción.

**Alternativas descartadas.** (a) **Una tienda nueva hecha por AgentPey:** más lenta y menos creíble como comercio
real. (b) **Cambiar también el identificador a `countab`:** obliga a darla de alta de nuevo, desplegar otro escrow y
reemitir credenciales, y nadie de afuera lo ve. (c) **Editar el nombre en la base de datos de producción:** un cambio
a mano, sin revisión ni forma de deshacerlo desde el repo.

