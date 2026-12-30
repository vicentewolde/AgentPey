# Revisión de seguridad: contratos Soroban (`contracts/`)

Alcance: `agent-registry`, `policy-rail`, `agent-resolve`, `purchase-escrow` (workspace soroban-sdk 27.0.6) y `receipt-registry` (workspace propio, sdk 28). Rama `revision-29dic` = origin/main (HEAD 0879991). Solo lectura: no se compiló ni se ejecutó `cargo test`, no se tocó red ni despliegues. Todo lo de abajo sale de trazar el código fuente; lo que depende de comportamiento del host/red que no pude comprobar va en la sección "No verificado".

Resumen: 0 CRITICA, 2 ALTA, 8 MEDIA, 7 BAJA. Ningún bug de "doble liberación", reentrada, overflow ni re-inicialización: el estado cambia antes de las transferencias, los constructores corren en el despliegue, `overflow-checks = true` en release y los montos negativos se rechazan. Los hallazgos son sobre confianza en roles únicos, fondos sin salida y huecos de diseño.

---

## ALTA

### CTR-01 (ALTA) El operador de la tienda puede anular la protección del comprador con un `hold` falso
- Archivo: `purchase-escrow/src/lib.rs:332-385` (`hold`), `:423-440` (`confirm`), `:446-478` (`open`), `:33-43` (nota "Known limits").
- Qué falla: `hold` solo exige la firma del `operator` y confía por completo en `payer`, `amount`, `tx_hash` y `receipt_hash`. Nada on-chain liga el pago real con `payer`. La protección del comprador (disputa y reembolso) depende de que el operador (la propia tienda) registre al pagador correcto.
- Escenario: un comprador paga con `transfer` al contrato. Antes de que se registre, el operador llama `hold(order, payer = contrato controlado por él, amount, ...)`. `confirm` llama a `RailClient(payer).principal()` en ese contrato, que devuelve la cuenta del operador, y paga a `payee` al instante. El comprador real no es el `payer` del registro, así que no puede `open`, `confirm` ni cobrar `expire`. Variante: `payer` = cuenta del atacante, `open`, y esperar a que el árbitro falle (`expire` reembolsa todo al atacante) usando saldo sin asignar de otros compradores.
- Está documentado como límite conocido, y la mitigación es off-chain (verificador T159, que "tiene que correr en `hold`"). Pero el contrato no lo hace cumplir: es una garantía de confianza en el operador, no del contrato.
- Fix: al menos que el `payer` firme o consienta el registro (`payer.require_auth()` en `hold`, o una firma ed25519 del owner del rail sobre `(order_ref, amount, tx_hash)`). Más barato: que `hold` solo pueda asignar contra un `payer` que haya depositado, llevando un saldo por pagador (`deposit(payer, amount)` en vez de `transfer` a secas). Si no se hace, documentar en la UI que el escrow no protege frente a una tienda maliciosa.
- Test sugerido: `hold` con `payer` = contrato falso cuyo `principal()` devuelve al operador y comprobar que `confirm` NO pague sin autorización del comprador real; hoy el test pasa a favor del operador.

### CTR-02 (ALTA) Fondos que llegan al escrow y no se registran con `hold` no tienen salida
- Archivo: `purchase-escrow/src/lib.rs:325-329` (`unallocated`), `:33-35`.
- Qué falla: no existe ninguna función que devuelva saldo no asignado. Cualquier `transfer` que llegue y no sea `hold`-eado (pago x402 cuyo `hold` falla, operador caído o con la clave perdida, transferencia por error, pago duplicado, `amount` en `hold` menor que lo pagado) queda para siempre en el contrato. Solo el operador puede asignarlo, y solo a una compra que el operador invente.
- Escenario: x402 liquida 50 USDC, el servidor de la tienda cae y no llama `hold`. El comprador no tiene ni disputa ni reembolso. Si se pierde o rota la clave del operador (no hay forma de rotarla: `Config` es inmutable) todo lo no asignado queda bloqueado.
- Fix: `refund_unallocated(to, amount)` autorizado por el árbitro (o por operador + árbitro) acotado a `unallocated()`, o un plazo tras el cual cualquiera puede devolver al origen si se conoce. Evaluar también una `set_operator` con doble autorización.
- Test sugerido: transferir 10 tokens al escrow, sin `hold`, y verificar que el árbitro puede sacar exactamente `unallocated()` y nada más, y que no puede tocar el monto de una compra asignada.

---

## MEDIA

### CTR-03 (MEDIA) `agent-resolve`: un disputa abierta nunca vence y la garantía queda bloqueada si el árbitro no resuelve
- Archivo: `agent-resolve/src/lib.rs:246-290` (`open`), `:294-327` (`resolve`).
- Qué falla: a diferencia de `purchase-escrow` (`expire`), aquí no hay plazo. `locked` solo baja cuando el árbitro llama `resolve`. Con la clave del árbitro perdida o el servicio caído, la garantía del comercio queda bloqueada para siempre y el pagador nunca cobra.
- Fix: `expire(receipt)` pública tras `opened_at + resolve_window`, con la política que se decida (reembolso total o liberar el bloqueo).
- Test sugerido: abrir disputa, avanzar el reloj más allá de un `resolve_window` y comprobar que `expire` libera el bloqueo; hoy no existe.

### CTR-04 (MEDIA) `agent-resolve`: si el reembolso no se puede entregar, `resolve` revierte y el bloqueo queda eterno
- Archivo: `agent-resolve/src/lib.rs:322-324`.
- Qué falla: `token.transfer(...)` (no `try_transfer`) al `payer`. Si la cuenta del pagador perdió la trustline o fue desautorizada, toda la llamada revierte. La disputa sigue `Open`. El árbitro solo puede salir con `refund = 0`, que perjudica al pagador. `purchase-escrow` ya resolvió esto con `refund_owed` (X-19); aquí falta.
- Fix: mismo patrón: `try_transfer`, y si falla dejar `refund_owed` reclamable.
- Test sugerido: pagador clásico sin trustline, `resolve(refund = amount)` debe cerrar la disputa dejando el reembolso como debido, no revertir.

### CTR-05 (MEDIA) `agent-resolve`: una sola clave de árbitro puede vaciar las garantías
- Archivo: `agent-resolve/src/lib.rs:246-327`.
- Qué falla: `open` acepta cualquier `payer` y `resolve` paga `refund` ≤ monto bloqueado a ese `payer`. El tope sale del recibo anclado y de la garantía libre, pero el árbitro decide solo (sin plazo ni segunda firma). Una clave de árbitro filtrada permite, para cada recibo anclado de cualquier comercio, abrir con `payer` = atacante y resolver con reembolso total, hasta la garantía libre del comercio. Es la confianza E-16, pero sin timelock ni rotación (`Config` inmutable).
- Fix: dos pasos (`open` y `resolve` separados por un plazo para que el comercio responda/pueda retirar lo libre), o multisig del árbitro; permitir rotar el árbitro con la firma del admin.
- Test sugerido: `open` + `resolve` en el mismo ledger debe fallar (exige un mínimo de tiempo entre ambos).

### CTR-06 (MEDIA) `agent-resolve`: el comercio puede retirar la garantía libre justo antes de un reclamo (E-19, conocido)
- Archivo: `agent-resolve/src/lib.rs:227-242`, cabecera `:23-24`.
- Qué falla: `withdraw` saca todo lo no bloqueado en cualquier momento. El árbitro abre la disputa después, `open` falla con `InsufficientGuarantee` y el comprador no cobra. Un comercio malicioso ve el reclamo venir (o simplemente retira tras cada venta).
- Fix: período de enfriamiento para retiros (anunciar `request_withdraw`, ejecutable tras ≥ `claim_window`) o garantía mínima que no se puede retirar mientras haya recibos dentro de la ventana de reclamo.
- Test sugerido: con un recibo anclado dentro de la ventana, `withdraw` de todo debe fallar.

### CTR-07 (MEDIA) `purchase-escrow`: si el `payee` no puede recibir, una compra enviada y fuera de ventana queda atrapada
- Archivo: `purchase-escrow/src/lib.rs:404-417` (`release`), `:591-612` (`close`), `:446-458` (`open`).
- Qué falla: `close` devuelve `PayeeCannotReceive` y revierte todo. Pasada la ventana de liberación el comprador ya no puede abrir disputa (`ClaimWindowClosed`) y `release` sigue revirtiendo. Si la cuenta del comercio fue desautorizada de forma permanente (emisor del token, clawback, cuenta cerrada), los fondos quedan bloqueados sin salida. El test `a_payee_that_cannot_receive_only_delays_its_own_payment` cubre solo la vía en que el comprador aún puede disputar.
- Fix: tras un plazo largo, permitir devolver al `payer` (o a un `fallback_payee`) cuando `release` lleva N días fallando; o que `release` deje el pago como `payee_owed` (como `refund_owed`) en vez de revertir.
- Test sugerido: comercio sin trustline; avanzar tras la ventana; comprobar que existe una vía (reembolso o `payee_owed`) para sacar el dinero del escrow.

### CTR-08 (MEDIA) `receipt-registry`: cualquiera puede anclar cualquier hash a su nombre, y el monto es lo que el comercio declare
- Archivo: `receipt-registry/src/lib.rs:431-463`.
- Qué falla: `anchor` solo exige la firma de `merchant`, que puede ser cualquier dirección (no hay registro de comercios) y no se comprueba que el `hash` sea de un recibo firmado por ese `merchant`. (1) Quien tenga una copia del JWS (por ejemplo el comprador o un tercero) puede anclar primero ese hash con él mismo como `merchant`: el comercio real recibe `AlreadyAnchored` y la disputa se fija contra otra dirección (`agent-resolve` toma `record.merchant`, y `InsufficientGuarantee` bloquea la disputa). (2) Un comercio puede anclar un `amount` menor al cobrado, bajando el techo del reembolso (`AmountExceedsReceipt`), o anclar tarde/nunca (la ventana de `agent-resolve` empieza en el `timestamp` del ancla).
- Mitigación: la verificación debe hacerse off-chain y el contrato `agent-resolve` depende de `record.merchant` y `record.amount`. Con un nuevo hash por comercio+orden no se puede reparar on-chain sin cambiar el contrato (ya desplegado, "sin upgrade").
- Fix: en el siguiente contrato, derivar la clave como `hash(merchant ‖ hash)` o exigir la firma ed25519 del merchant sobre el hash, y que la verificación off-chain compare siempre `record.merchant`/`amount` con el JWS antes de confiar en el ancla (comprobar que se hace).
- Test sugerido: un segundo `merchant` ancla el mismo hash con auth propia y comprobar que debería rechazarse o quedar separado del primero (hoy el test `the_same_hash_cannot_be_anchored_twice_even_by_another_merchant` lo da por bueno).

### CTR-09 (MEDIA) `policy-rail`: el límite diario es por día UTC calendario, no deslizante
- Archivo: `policy-rail/src/lib.rs:399-407`, `:55-58`.
- Qué falla: `day = timestamp / 86400`. Una clave de agente puede gastar `per_day` a las 23:59 UTC y otra vez `per_day` a las 00:00, es decir 2 × `per_day` en segundos (y `per_tx` por cada autorización hasta ese tope). El diseño lo copia de `utcDayKey()` off-chain, pero el nombre "perDay" sugiere 24 h.
- Fix: ventana deslizante con dos cubos (día actual y anterior, ponderando) o documentar el 2× y fijar `per_day` en consecuencia.
- Test sugerido: gastar `per_day` en el último segundo del día D y `per_day` en el primero del D+1, y afirmar que el segundo se rechaza (o que el comportamiento documentado de 2× es explícito).

### CTR-10 (MEDIA) `policy-rail`: el destino del pago no está restringido
- Archivo: `policy-rail/src/lib.rs:368-407`.
- Qué falla: `__check_auth` mira `contract`, `fn_name`, `from`, `amount`, pero no `args[1]` (`to`). Una clave de agente comprometida puede enviar `per_day` por día a cualquier dirección hasta `valid_until`, sin que la persona lo note, y con `per_tx`/`per_day` como único freno. Está dicho que no es el Mandato, pero es el único control on-chain.
- Fix: lista blanca opcional de destinos en `Config` (p. ej. escrow y registro) fijada en el constructor y modificable solo por `principal`.
- Test sugerido: transferencia a una dirección no listada debe dar `UnexpectedInvocation`/nuevo error.

### CTR-11 (MEDIA) `purchase-escrow`: la clave del agente (owner del rail) puede congelar cualquier compra y, con el árbitro caído, forzar el reembolso total
- Archivo: `purchase-escrow/src/lib.rs:460-470`, `:547-561`.
- Qué falla: abrir disputa solo necesita una firma ed25519 del `owner` del rail, la clave delegada del agente, que a propósito no puede confirmar (Y-1). Pero con ella se congela cualquier compra de ese rail, y `expire` (sin autorización) reembolsa todo si el árbitro se pasa de plazo, ignorando la respuesta del comercio. Una clave de agente filtrada ya no solo gasta hasta `per_day`: puede anular cualquier venta ya pagada de esa persona (griefing al comercio) y es una pieza del escenario de CTR-01.
- Fix: que `open` de un rail exija también `principal` (o que `expire` considere la respuesta del comercio cuando la hay, p. ej. dividir 50/50).
- Test sugerido: `open` con firma del owner sobre un rail cuyo owner fue rotado a un atacante debe fallar si no está la auth del principal.

---

## BAJA

### CTR-12 (BAJA) `policy-rail`: el constructor no exige la autorización del `principal` ni valida `per_tx <= per_day`
- Archivo: `policy-rail/src/lib.rs:163-194`.
- Cualquiera puede desplegar un rail declarando como `principal` a otra persona. No quita fondos a nadie (solo recibe lo que se le envíe), pero permite un rail "con trampa" (owner = atacante) presentado como de la víctima, y no hay chequeo `per_tx <= per_day` ni `owner` distinto de cero. Fix: validar `per_tx <= per_day` y documentar que quien envía fondos debe comprobar `principal()`/`owner()` on-chain antes de fondear.
- Test sugerido: constructor con `per_tx > per_day` devuelve `InvalidLimit`.

### CTR-13 (BAJA) `policy-rail`: `valid_until` y los límites son inmutables
- Archivo: `policy-rail/src/lib.rs:285-315`.
- Tras `valid_until` el rail no puede pagar nunca más; el principal solo puede `withdraw` y `set_owner`. Hay que desplegar otro. Tampoco puede bajar `per_tx`/`per_day` si sospecha de la clave (solo rotarla). Fix: `set_limits`/`extend_valid_until` solo para el principal (solo a la baja el primero).
- Test sugerido: el principal puede reducir `per_day`; un `owner` no.

### CTR-14 (BAJA) TTL de instancia de 90 días sin autoextensión en lecturas; archivo = pagos fallan hasta restaurar
- Archivo: `policy-rail/src/lib.rs:36-40`, `purchase-escrow/src/lib.rs:59-63`, `agent-resolve`, `agent-registry`.
- `Config`/instancia se extiende solo en escrituras/`load_config`. Un rail inactivo 90 días queda archivado: `__check_auth` y `withdraw` fallan hasta una `RestoreFootprint` (permisionless, pero hay que saberlo). Lo mismo para `Purchase`/`Payment` (120 d, no se extienden en `get`/`by_tx`): una compra enviada y sin tocar en 120 d queda archivada. En `purchase-escrow` la clave `Payment` se extiende solo en `hold`, no en `save`, por lo que puede archivarse antes que la `Purchase` y hacer fallar `by_tx`. Fix: extender también `Payment` en cada `save`, y tener un job de keep-alive y alarma por TTL.
- Test sugerido: avanzar 100 días, llamar `by_tx` y comprobar que sigue vivo (o que el job de keep-alive lo extiende).

### CTR-15 (BAJA) `purchase-escrow`: ventanas sin tope superior y roles no validados
- Archivo: `purchase-escrow/src/lib.rs:287-305`.
- Solo se valida `!= 0`. Una `release_window` enorme (error de unidades) bloquea el pago al comercio casi para siempre y no hay forma de cambiarla ("otro contrato"). No se valida que `arbiter` sea distinto de `operator`/`payee` ni que `token` sea un token real. Fix: cotas máximas (p. ej. ≤ 90 días) y `arbiter != operator && arbiter != payee`.
- Test sugerido: `release_window = u64::MAX` rechazado en el constructor.

### CTR-16 (BAJA) `purchase-escrow`: el mensaje de `open` no incluye la red
- Archivo: `purchase-escrow/src/lib.rs:483-493`.
- El dominio mezcla contrato, `claim_hash` y `order_ref`, pero no el passphrase de la red. Un contrato con el mismo id en testnet y mainnet (mismo desplegador y salt) aceptaría la misma firma. Muy improbable y de baja consecuencia; arreglar antes de mainnet incluyendo `env.ledger().network_id()`.
- Test sugerido: vector de firma que cambie al cambiar `network_id`.

### CTR-17 (BAJA) `agent-registry`: admin único, sin rotación ni doble paso
- Archivo: `agent-registry/src/lib.rs:122-127`, `:301-309`.
- Si se pierde la clave del admin no se pueden registrar ni desactivar emisores; si se filtra, se registra un emisor falso (que puede anclar credenciales con cualquier `subject`). No hay función de traspaso. Fix: `set_admin` con doble confirmación.
- Test sugerido: `set_admin` solo por el admin actual y efectivo tras `accept_admin`.

### CTR-18 (BAJA) Tokens enviados por error a `agent-resolve`/`policy-rail`/`receipt` sin barrido
- `agent-resolve/src/lib.rs:211-224`: `deposit` contabiliza bien, pero una transferencia directa al contrato (sin `deposit`) queda sin dueño, sin función de rescate. Mismo caso en `policy-rail` para otro token (solo el `asset` se puede retirar con `withdraw`). Fix: función de rescate del admin para saldo no contabilizado.
- Test sugerido: transferir directo y comprobar que el saldo sobrante se puede rescatar sin tocar `balance - locked`.

---

## Huecos de pruebas (sin hallazgo propio)
- `policy-rail`: no hay test del borde de medianoche UTC con gasto a ambos lados (ver CTR-09), ni de `per_tx > per_day`, ni de que `set_owner` invalida una autorización firmada antes de rotar y aún no consumida, ni de límites con `i128::MAX`.
- `purchase-escrow`: sin test de `confirm`/`open` con `payer` de tipo no soportado (`UnsupportedPayer`), sin test de TTL/archivo, ni de `claim_refund` repetida (doble pago) tras entregar, ni de `release` con `payee` inalcanzable después de la ventana (CTR-07), ni de `hold` con `payer` falso.
- `agent-resolve`: sin test de pagador sin trustline en `resolve` (CTR-04), de disputa que nunca se resuelve (CTR-03), ni de TTL.
- `agent-registry`: sin test de lectura de una credencial archivada.

## No verificado (requiere ejecutar el host o la red)
1. Que `close()` en `purchase-escrow` revierta realmente la transferencia de reembolso cuando falla la del `payee` (un `Err` de contrato debe deshacer la escritura de estado y la transferencia). El test `a_payee_that_cannot_receive_only_delays_its_own_payment` lo sugiere; confirmar con `cargo test`.
2. Qué hace el host al leer o crear una clave persistente archivada: si `agent-registry.anchor` podría re-anclar un hash revocado ya archivado (se asume que el tx fallaría por huella, con la entrada en el archivo caliente; no lo comprobé).
3. Que `try_transfer` capture todos los fallos de tokens no SAC (fallos del host como agotamiento de presupuesto no son recuperables).
4. Diferencia de `timestamp()` entre simulación y ejecución cerca de medianoche UTC en `policy-rail` (podría rechazar o aceptar un pago por un ledger).
5. Que la verificación off-chain (T159, `@agentpey/resolve`) compare de verdad `record.merchant`/`amount` del ancla con el JWS (CTR-08), y que el verificador de recibos corra en `hold` (CTR-01); no se leyó código TypeScript.
6. Que `extend_ttl(…, 2 días)` en almacenamiento temporal quede por debajo del máximo de la red.
