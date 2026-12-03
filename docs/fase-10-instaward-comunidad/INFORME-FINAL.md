# Informe final · Fase 10 e Instaward de noviembre (T206)

**Proyecto:** AgentPey · **Instaward:** USD 4.000, enviado el 9-nov-2026 a Stellar Chile (Stellar Passport) ·
**Sprint:** 11-nov → 10-dic-2026 · **Red:** Stellar testnet · **Escrito:** 3-dic-2026

Este informe compara lo que se envió al capítulo ([anexo A del spec](SPEC.md#anexo-a--texto-enviado-al-instaward-9-nov-2026))
con lo que quedó funcionando, y dice sin rodeos qué no se hizo. El detalle de cada hash está en
[`evidencia/T205.md`](evidencia/T205.md).

## En una frase

Un asistente de IA compra en una tienda real, el pago espera en un escrow de Stellar hasta que la persona queda conforme,
y si algo sale mal ella reclama desde el mismo chat, con una foto sellada en la red, y un árbitro decide el reembolso.
Eso funciona hoy en `countab.com` con Claude. El tótem de llegada no se construyó.

## Entregable 1 · Protección para cualquier compra — cumplido

| Lo prometido | Lo que hay |
|---|---|
| Escrow que libera cuando quien compra confirma, o cuando vence la ventana de reclamo | Escrow v2 con `confirm` ([T182](evidencia/T182.md), [T183](evidencia/T183.md)), 43 tests; en uso en Countab (`CASIEUGB…ZF3V`) |
| Físico y digital | Los dos, en vivo en Countab: stickers despachados en Shopify y Tap Pass entregado por descarga ([T188](evidencia/T188.md), [T194](evidencia/T194.md)) |
| Reclamos con evidencia sellada en Stellar | La foto se sella por su huella dentro del reclamo ([T184](evidencia/T184.md)); usada en un reclamo real el 3-dic |
| Una cuenta de gasto por persona, con sus topes | [T186](evidencia/T186.md), [T187](evidencia/T187.md): cada wallet paga con su propio `policy_rail` |
| Dos acciones nuevas del asistente | `confirm_purchase` y `attach_evidence` en `mcp.agentpey.com`, usadas desde Claude el 3-dic |
| Evidencia: contrato, tests, liberación confirmada, liberación por vencimiento, reclamo con evidencia, pago sobre el tope rechazado | Todo en [T190](evidencia/T190.md), y repetido en vivo en Countab ([T194](evidencia/T194.md)) |

## Entregable 2 · Compras reales — cumplido en lo que mide, con un desvío en cuántas personas

**Countab** (antes Tapline, `Y-13`) está en [countab.com](https://countab.com), en inglés y español, conectada a AgentPey
con su propio escrow. Las compras, todas por Claude con el conector de AgentPey, leídas de Stellar en
[agentpey.com/compras](https://agentpey.com/compras):

| Compra | Tipo | Resultado |
|---|---|---|
| `ord_mx6z7ln559d3561645` | digital | liberada al vencer la ventana |
| `ord_mx823bvkd7079f5679` | digital | **confirmada por quien compró**, firmando con su wallet |
| `ord_mx82bindb09432febf` | **física** | despachada en Shopify y liberada |
| `ord_mx82ezw96bb5638317` | digital | **reclamo con evidencia → veredicto del árbitro → reembolso parcial** (0,52 de 1,04 USDC) |
| `ord_mx81lmbaf9a4785847` | digital | de una persona simulada con cuenta patrocinada; retenida |

**Desvíos respecto a lo enviado:**
- Se prometieron **5 o más miembros de la comunidad**. Compraron **el autor del proyecto y una persona simulada**
  (decisión del 2-dic, `P-27`). No hubo compradores de la comunidad.
- Se prometieron **grabaciones de pantalla**. No se grabó ninguna corrida de este sprint.
- La tienda vende tarjetas y stickers NFC, un pase digital y productos de festival; no "event badges" impresos.

## Entregable 3 · Tótem de llegada — no se hizo

Se descartó el 2-dic (`P-27`), junto con las tarjetas NFC y el evento de entrega: no hay tótem, ni lector, ni vista del
organizador, ni lectura de Luma o Passport, ni video. Era el entregable más grande del presupuesto (USD 1.600 de 4.000).
**Qué decirle al capítulo sobre ese monto lo decide el autor** (devolverlo, reasignarlo o proponer un reemplazo); este
informe no lo da por resuelto.

## Lo que se hizo además, fuera de lo enviado

- **AgentPey Names** ([T208](evidencia/T208.md)): `vicente*agentpey.com` como nombre de pago en Stellar; funciona en LOBSTR y
  Varial, con transferencias reales de prueba.
- **Countab bilingüe y comprable con un asistente** ([T209](evidencia/T209.md)): guía "How to buy", fotos y textos de los
  12 productos, y un pedido digital que no pide dirección.
- **Panel de Cuenta global** en `agentpey.com/cuenta/`, para la postulación de diciembre.

## Lo que se aprendió

- Las ventanas cortas (10 minutos) sirven para probar, pero se pasan sin que nadie lo note: el primer Tap Pass se
  liberó solo antes de que alguien intentara confirmarlo.
- Un reclamo sella sus archivos al abrirse; subir otro después no lo cambia. La guía al comprador tiene que decirlo antes.
- El árbitro no ve el contenido de la foto, solo comprueba que es la sellada; por eso pesa que el nombre y la descripción
  calcen. Un reclamo con una foto mal nombrada recibió la mitad del reembolso.
- La operación (credenciales del MCP que vencen, la clave del árbitro vencida) se cae sin aviso: conviene un chequeo que
  avise antes del vencimiento.

## Para el usuario

- [ ] Revisión final con el líder del capítulo (semana 4 del plan enviado).
- [ ] Decidir qué se le dice al capítulo sobre el entregable 3 y su monto.
- [ ] Si se pide una versión en inglés para el capítulo, sale de este informe.
