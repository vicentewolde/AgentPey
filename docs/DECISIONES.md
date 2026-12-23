# Decisiones del proyecto

> Registro de decisiones que afectan a **más de una fase** o a la estructura del
> proyecto completo. Una entrada por decisión, con su motivo y la alternativa
> que se descartó. **No se borran entradas**: si una decisión se revierte, se
> marca como `Superada` y se agrega la nueva.
>
> **Prefijo `P-`** (proyecto), para que nunca se confundan con las decisiones de
> una fase concreta. Las de la Fase 1 viven aparte, en
> [fase-1-agentpass/DECISIONES.md](fase-1-agentpass/DECISIONES.md), con sus
> prefijos `A-` (brief original) e `I-` (implementación).
>
> Plan maestro: [../ROADMAP.md](../ROADMAP.md)

Estados: `Vigente` · `Superada` · `Pendiente`

---

### P-1 · Monorepo único para las siete fases, AgentPass fusionado con su historia completa · `Vigente`
**Fecha:** 2026-09-02

Todo el proyecto AgentPay vive en un solo repositorio público. AgentPass, que
era un repositorio propio anidado, se fusionó en la raíz **preservando sus diez
commits como ancestros reales** de la historia (`git merge
--allow-unrelated-histories`), no copiando archivos. `packages/`, `contracts/`,
`deployments/`, `examples/` y `scripts/` quedan en la raíz: las fases siguientes
agregan hermanos ahí adentro, no carpetas paralelas.

**Motivo.** Tres razones concretas, no preferencia estética:

1. **Código compartido real.** El módulo de identidad DID/VC-JWT que ya existe
   en `packages/core` es exactamente lo que Mandato va a reutilizar. Con repos
   separados eso sería una dependencia publicada o un submódulo; aquí es un
   import.
2. **Estado compartido.** `deployments/testnet.json` es el único artefacto que
   cruza la frontera TypeScript↔Rust, y va a crecer con los contratos de
   PolicyRail y Mandato. Un solo archivo, un solo repo.
3. **La historia de commits es evidencia.** La postulación a Stellar Community
   Fund se apoya en historial de ejecución verificable. Fragmentado en cinco
   repos, ese historial pierde fuerza: nadie reconstruye la secuencia real de
   trabajo saltando entre repositorios.

**Alternativa descartada:** un repositorio por fase. Habría dado aislamiento
más limpio entre fases y despliegues independientes, pero a costa de las tres
razones de arriba — y ninguna fase es un producto separable, todas son capas de
la misma pila.

**Documentación separada por fase.** Se optó por `docs/fase-N-nombre/` en vez de
extender los mismos cuatro archivos a todo AgentPay. El `ROADMAP.md` original
recomendaba lo contrario (mantener un `DECISIONES.md` histórico único); se
decidió al revés porque un solo `BITACORA.md` cubriendo siete fases se vuelve
ilegible mucho antes de terminar, y porque el corte por fase deja obvio qué
documentación está cerrada y cuál está viva. Las decisiones que cruzan fases
—como esta— tienen este archivo.

**Supersede a `I-13`** (`Repo privado en GitHub`, en el registro de la Fase 1),
que queda desactualizada. Esa entrada no se edita: el registro de una fase
cerrada no se reescribe hacia atrás, se supersede desde aquí.

---

### P-2 · Devin (plan free) como segundo agente sobre la misma carpeta raíz · `Superada`
**Fecha:** 2026-09-02

Se suma Devin Desktop (plan free), apuntando a esta misma carpeta local, para
delegar tareas mecánicas y acotadas — boilerplate, tests, scaffolding,
documentación, refactors puntuales, scripts auxiliares — sin depender solo de
los tokens de Claude Code. Reglas:

1. **Git es la única fuente de verdad**, no la carpeta compartida en vivo.
   Ningún cambio se asume "sincronizado" solo porque comparte disco; se
   confirma con `git status` / `git log` antes de tocar algo que pudo haber
   cambiado del otro lado.
2. **Branches separadas por convención**: `cc/<feature>` para Claude Code,
   `devin/<task>` para Devin. **No es el default de Devin** — por su cuenta
   usa convención de conventional commits (`feature/`, `fix/`, `docs/`, etc.);
   se le indicó explícitamente usar el prefijo `devin/` para que la branch
   diga a simple vista qué agente la generó, que es lo que necesita la regla
   de no tocar la misma branch/archivo en simultáneo. Nunca los dos agentes
   trabajan sobre el mismo archivo o la misma branch en simultáneo.
3. **Todo lo que toca los contratos (AgentPass, PolicyRail, Mandato),
   MandateVault, la integración con el bazaar de Cabs, o cualquier decisión
   que afecte la narrativa de la postulación a SCF, se queda en Claude
   Code.** Devin no tiene el contexto de negocio de SCF ni de la Ley Fintech
   21.521 — el visto bueno de scope y toda decisión de arquitectura los da el
   usuario o Claude Code, nunca Devin solo. Cualquier PR o diff que venga de
   Devin se revisa antes de mergear.
4. **[docs/AGENT_LOG.md](AGENT_LOG.md)** es la bitácora corta compartida:
   qué se hizo, en qué branch, por qué, y qué queda pendiente, para que
   ninguna sesión nueva (de ningún agente) arranque sin contexto.

**Motivo.** El plan free de Devin tiene cupo diario/semanal limitado, así que
las tareas delegadas deben ser chicas y cerradas, no abiertas a mucha
iteración — y no deben tocar ninguna decisión que dependa del contexto
regulatorio o narrativo del proyecto, que Devin no tiene.

**Alternativa descartada:** dejar que ambos agentes trabajen libremente sobre
`main` y resolver conflictos según aparezcan. Se descartó porque el riesgo de
que Devin toque sin saberlo una zona con una decisión de arquitectura
pendiente (p. ej. el enforcement de `scope.limits` en Fase 3) es mayor que el
costo de la disciplina de branches.

### P-3 · La cohorte de alumnos, la demo grabable y el formulario de Build Award quedan sin prioridad; la Instaward se gestiona vía Tellus · `Vigente`
**Fecha:** 2026-09-05

Hasta este punto, `ROADMAP.md §4.5` definía el cierre de negocio de la Fase 5
como tres piezas propias: correr el piloto con una cohorte real de ~60
alumnos y la comunidad aliada, grabar una demo de punta a punta, y enviar el
formulario de interés de Build Award en `communityfund.stellar.org`. El
usuario informó un cambio de contexto: el encargado de Tellus —un referente
de Stellar en Chile— se ofreció a gestionar la Instaward directamente, y a
cambio pidió un mensaje de WhatsApp explicando el proyecto, con un link al
MVP (`apps/web`) y un link a la landing (`apps/web/public/landing.html`, ya
construida para este propósito exacto —
`docs/fase-0-fundamentos/prompt-landing-yc-style.md`).

**Motivo.** El camino a la Instaward ya no depende de que este proyecto arme
su propio expediente de negocio (cohorte + demo + formulario) — depende de
que el MVP y la landing sostengan la conversación que Tellus ya tiene
avanzada. Seguir invirtiendo esfuerzo en la cohorte de alumnos o en grabar
una demo ahora sería trabajo que no mueve la aguja del canal real por el que
se está gestionando el financiamiento.

**Qué cambia en la práctica.**

- La cohorte de alumnos, la demo grabable, y el formulario de interés de
  Build Award salen del camino crítico de la Fase 5 — anotados como
  pendientes para después, sin prioridad, no descartados.
- La definición de "listo" de la Fase 5 pasa a ser: el ciclo técnico
  completo en testnet (ya cerrado, T16–T31), el repo público (ya resuelto),
  el MVP funcionando bien, la landing funcionando bien, y el mensaje de
  WhatsApp a Tellus enviado con los dos links.
- Ningún candidato técnico nuevo se agrega — el trabajo que sigue es
  verificar que lo que ya existe (`apps/web`, `/landing`) funcione
  correctamente, no construir nada nuevo.

**Alternativa descartada:** seguir con el plan original (cohorte + demo +
formulario) en paralelo al canal de Tellus, por si la Instaward no se
concreta. Se descartó por ahora — el usuario prioriza no dispersar esfuerzo
en dos caminos de negocio a la vez; si el canal de Tellus no avanza, el plan
original sigue disponible para retomar (nada de lo hecho hasta acá se
pierde, ver `docs/fase-5-mandatevault/`).

---

### P-4 · Devin discontinuado; Codex (ChatGPT Plus) como segundo agente en su lugar · `Vigente`
**Fecha:** 2026-09-07

**Supersede a `P-2`.** El usuario discontinuó Devin (plan free): la calidad
del trabajo que producía no estaba al nivel de Claude Code para este
proyecto. No se rescata nada de lo que Devin generó — el usuario confirmó
que no había trabajo relevante pendiente de su lado, y en la práctica no
queda ningún artefacto vivo: no hay branches `devin/*` en el repo remoto (se
verificó con `git ls-remote`), y la única rama que llegó a mergearse
(`devin/guards-unit-tests`, PR #1) sigue siendo válida y no se revierte solo
por venir de Devin.

En su lugar, el usuario va a usar **Codex** (el agente de código de OpenAI,
incluido en ChatGPT Plus) con el mismo rol: tareas mecánicas y acotadas sobre
esta misma carpeta local, nunca decisiones de arquitectura ni nada que toque
contratos, MandateVault, la integración con el bazaar del embajador, o la
narrativa de SCF — ver `CLAUDE.md` § "Coordinación con Codex" para el
protocolo completo.

**Motivo, con evidencia — por qué el protocolo con Codex es más estricto que
el que tuvo Devin, no solo un reemplazo de nombre.** La experiencia con Devin
dejó dos incidentes documentados que informan el protocolo nuevo:

1. **Un bypass de seguridad real.** La rama `devin/agent-web-frontend` se
   borró por completo porque el adaptador que generó se saltaba
   `checkMandate` — ver
   [fase-2/DECISIONES.md § B-25](fase-2-agente-compra/DECISIONES.md). Es
   la razón concreta detrás de la regla nueva de prestarle atención particular,
   en toda revisión de un diff de Codex, a cualquier cambio a `checkMandate`,
   al enforcement de `scope.limits`/`perDay`, o a cualquier punto de
   autorización.
2. **Una colisión de branches.** Devin escribió sobre `cc/t20-anchor-mandate`
   — una rama reservada para Claude Code — causando confusión hasta que el
   usuario pausó esa sesión y revirtió el commit (`b6bcee0`); ver
   `docs/AGENT_LOG.md`, entradas de 2026-09-03, y
   [fase-3/BITACORA.md](fase-3-policyrail-mandato/BITACORA.md). Es la razón
   detrás de la regla nueva de parar y confirmar con `git log` quién escribió
   el último commit si el branch activo no coincide con lo esperado.

**Qué cambia en la práctica frente a `P-2`.**

- Prefijo de branch: `codex/<task>` en vez de `devin/<task>`.
- Nueva regla explícita de detección temprana de colisión de branches (punto
  3 del checklist en `CLAUDE.md`), que `P-2` no tenía.
- Nueva regla de atención reforzada, en la revisión de todo PR de Codex, a
  cambios que toquen puntos de autorización — `P-2` solo pedía "revisar antes
  de mergear", sin nombrar qué mirar con más cuidado.
- El resto del protocolo (git como fuente de verdad, `AGENT_LOG.md`
  obligatorio, alcance restringido, commitear antes de que el otro agente
  haga `checkout`) se mantiene igual — no falló, solo cambia de nombre.

**Qué NO cambia — la historia no se reescribe.** Todas las entradas de
`docs/AGENT_LOG.md`, `fase-2-agente-compra/DECISIONES.md` (`B-25`) y
`fase-3-policyrail-mandato/BITACORA.md` que narran el trabajo y los
incidentes con Devin se mantienen intactas, siguiendo la misma regla de este
archivo: no se borran entradas ni se reescribe hacia atrás el registro de
fases cerradas. Son evidencia real de disciplina de ingeniería —el bypass se
detectó y se corrigió— y otros documentos las referencian por fecha; borrarlas
rompería esas referencias sin ganar nada.

**Alternativa descartada:** borrar también el historial de Devin en
`AGENT_LOG.md` y en la documentación de fases cerradas, para que el proyecto
quede "sin rastro". Se descartó porque viola la convención que este mismo
archivo establece en su encabezado, huerfanaría las referencias cruzadas
existentes, y porque el incidente de seguridad detectado es, en sí mismo,
evidencia positiva para la narrativa de SCF — no algo que convenga esconder.

---

### P-5 · Codex trabaja en su propio worktree, no en la carpeta compartida · `Vigente`
**Fecha:** 2026-09-08

`P-2` y `P-4` asumían que el segundo agente opera sobre la misma carpeta
local que Claude Code y el usuario (`~/dev/AgentPay`), con reglas de
disciplina (commitear antes de delegar, parar si el branch activo no
coincide) para evitar que un `checkout` de un agente arrastre el estado de
otro. Esa disciplina falló dos veces en la práctica: primero con Devin
(`docs/AGENT_LOG.md`, 2026-09-03 — un `checkout` de Devin arrastró ediciones
sin commitear de Claude Code a la rama `devin/guards-unit-tests`) y después
con Codex (`docs/AGENT_LOG.md`, 2026-09-07 (6) y sesión siguiente — la
primera tarea de prueba dejó la carpeta compartida parada en
`codex/sdk-config-tests` en vez de `main`). Dos incidentes con la misma causa
raíz —carpeta física compartida— son un patrón, no mala suerte puntual.

**Qué cambia.** Codex pasa a operar en `~/dev/AgentPay-codex`, un **worktree
de git** separado (`git worktree add --detach ~/dev/AgentPay-codex main`):
carpeta de disco distinta, mismo `.git` y el mismo historial de commits. La
configuración del proyecto en Codex/ChatGPT apunta a esa carpeta, no a
`~/dev/AgentPay`. Codex arranca cada tarea con `git fetch origin` y
`git checkout -B codex/<task> origin/main`, así siempre parte del último
`main` pusheado, no de lo que haya quedado en su worktree de la tarea
anterior.

**Motivo.** Un worktree resuelve el problema de raíz en vez de depender de
que alguien recuerde aplicar una regla en el momento exacto: dos carpetas de
disco distintas no pueden pisarse mutuamente el `checkout`, sin importar qué
tan apurada esté la sesión. Es la misma técnica que ya se usaba para revisar
los PRs de Devin y Codex antes de mergear (worktree temporal, borrado al
terminar) — acá se vuelve permanente para el propio trabajo de Codex, no solo
para revisarlo.

**Qué NO cambia.** Git sigue siendo la única fuente de verdad; `AGENT_LOG.md`
sigue siendo obligatorio; todo PR de Codex se sigue revisando antes de
mergear, con la misma atención reforzada a puntos de autorización que dejó
`P-4`. Lo único que se elimina es la coordinación de checkouts en disco,
porque deja de ser necesaria.

**Alternativa descartada:** mantener la carpeta compartida y agregar más
disciplina (por ejemplo, un hook de git que bloquee el `checkout` si hay
cambios ajenos sin commitear). Se descartó porque agrega complejidad
mantenible a cambio de resolver un problema que un worktree elimina por
completo, sin hooks ni pasos adicionales que alguien pueda saltarse.

---

### P-6 · El piloto pasa a construirse como producto real, buscando partners en testnet, mientras se espera la resolución de SCF · `Vigente`
**Fecha:** 2026-09-09

El MVP y la landing (criterio de "listo" de `P-3`) ya se enviaron a Tellus.
Mientras se espera su revisión y la eventual gestión de la Instaward ante el
Stellar Community Fund (ventana estimada: revisión sep-oct 2026, fondos
posibles nov 2026), el usuario pidió explícitamente seguir construyendo
AgentPay como un producto real — no solo una demo para una postulación —
para empezar a conseguir reuniones con clientes o partners que prueben sus
funcionalidades, siempre en Stellar testnet.

**Esto no reabre `P-3` ni contradice ninguna decisión previa.**
`ROADMAP.md §4.6` (Fase 6 — "Después: AgentGuard + comercialización") ya
decía, desde antes de la Fase 2, que esa fase se diseña **recién cuando las
Fases 2-5 den evidencia real sobre la que apoyarse** — ese momento llegó: las
cinco fases técnicas están cerradas (T1-T31) y el mensaje a Tellus ya salió.
Este giro es la ejecución de ese punto del plan, no una decisión nueva sobre
la marcha.

**Investigación previa a cualquier código, con la misma disciplina que el
resto del proyecto.** Antes de tocar nada se corrieron cuatro investigaciones
paralelas con fuentes verificables: panorama competitivo (incluida la
pregunta explícita del usuario sobre si "Meta Muse" —lanzado el 8-sep-2026—
es competencia u oportunidad), mercado y cliente objetivo, requisitos
técnicos de productización, y evaluación financiera/funding. Resultado
consolidado y presentado al usuario como un plan de 60 días (artefacto
`AgentPay: De Piloto a Producto`, 2026-09-09):

- **Meta Muse no es competidor** — es un agente de consumo con aprobación
  humana en cada compra sensible, sin identidad de agente ni mandato ni
  enforcement on-chain. Es señal de demanda de mercado, no una amenaza.
- **El competidor real es `Vellar`**, un proyecto nativo de Stellar con casi
  la misma tesis que PolicyRail ("dale a tu agente un presupuesto, no tus
  llaves"), en la misma cadena, el mismo protocolo (x402) y el mismo estadio
  (testnet) — sin evidencia pública de una bitácora encadenada por hash
  anclada on-chain equivalente a MandateVault. Queda pendiente verificar con
  Tellus si compite por el mismo fondeo del embajador.
- **Segmento de cliente priorizado:** el ecosistema de developers y comercios
  que ya construyen sobre x402 dentro de Stellar (el bazaar del embajador,
  equipos de hackathons como Cards402/clevercon/TollPay) — no el mercado
  masivo de "agentic commerce" ni los frameworks genéricos de agentes, ya
  disputados por competidores financiados muy por encima de lo que un
  fundador solo puede igualar ($5-48M).
- **Hoja de ruta técnica priorizada**, sin tocar `checkMandate` ni el
  enforcement de `scope.limits`/`perDay`: multi-tenancy vía derivación
  determinística de llaves Stellar (SEP-0005/BIP-44) desde un único seed
  maestro, persistencia real del vault (hoy se borra en cada redeploy de
  Render), superficie de API para terceros, y un boceto de billing sin
  construir cobro real todavía. Costo de infraestructura estimado al final:
  ~$7-15 USD/mes.
- **Sin formalizar la SpA todavía** — mantenerla activa costaría ~$25-45
  USD/mes de contabilidad sin que hoy exista una razón legal que lo exija
  (actividad 100% testnet, sin custodia de fondos reales de terceros).

**Qué sigue igual.** Presupuesto techo de $200 USD/mes, todo en Stellar
testnet (nada de mainnet ni rieles fiat), el protocolo de coordinación con
Codex, y el criterio de cerrar cada hito con revisión antes de encadenar el
siguiente.

**Alternativa descartada:** seguir esperando la resolución de SCF antes de
invertir más trabajo, o mantener el alcance de `P-3` (solo MVP + landing)
como definición de "listo" indefinida. Se descartó porque el usuario evaluó
que el tiempo de espera (semanas, no días) es tiempo de construcción
desperdiciado, y porque el propio `ROADMAP.md` ya anticipaba este punto de
partida — no hacerlo ahora sería posponer sin motivo un trabajo que el plan
original siempre calificó como "el siguiente paso natural" una vez cerradas
las Fases 2-5.

---

### P-7 · El repo tiene licencia explícita (Apache-2.0) · `Vigente`
**Fecha:** 2026-09-09

Hasta este punto el repo era público pero no tenía ningún archivo `LICENSE`
ni campo `license` en ningún `package.json`/`Cargo.toml` — legalmente,
"todos los derechos reservados" por defecto, pese a estar visible en
GitHub. Se agregó `LICENSE` (Apache License 2.0) en la raíz, `"license":
"Apache-2.0"` en el `package.json` raíz, y `license = "Apache-2.0"` en los
dos `Cargo.toml` de `contracts/`.

**Motivo.** Se encontró al preparar el contenido de difusión técnica de la
Fase 6 (`P-6`): la táctica de GTM recomendada por la investigación —ofrecer
integrar AgentPay como capa de mandato/auditoría a otros equipos que ya
construyen sobre x402 en Stellar (hackathons, el bazaar del embajador)—
necesita que esos equipos puedan legalmente usar o integrar el código.
"Público en GitHub" no es lo mismo que "con permiso de uso" — sin una
licencia explícita, cualquiera que lo integrara estaría expuesto. Apache-2.0
se eligió por ser la misma licencia que ya usa el bazaar del embajador
(`stellar-bazaar-x402`, ver `docs/fase-2-agente-compra/DECISIONES.md → B-25`)
y buena parte del ecosistema x402/Stellar investigado (`stellar-hd-wallet`,
entre otros) — reduce fricción de compatibilidad de licencias para
cualquiera que quiera combinar ambos.

**Nota sobre el titular del copyright.** El texto de la licencia y el
`README.md` citan "Vicente Wolde" (derivado del `git config user.name` de
este repo) como titular — no se inventó un nombre distinto, pero tampoco se
confirmó con el usuario. Si en el futuro la SpA en trámite (`P-6`) se
constituye con una razón social distinta, esta nota queda como el lugar
donde corregirlo, actualizando `LICENSE` y `README.md` sin necesidad de una
decisión nueva.

**Alternativa descartada:** MIT, la licencia permisiva más común en
proyectos chicos. Se descartó porque Apache-2.0 agrega una concesión de
patentes explícita (relevante para un proyecto que toca pagos e
identidad, superficie con más riesgo de disputas de propiedad intelectual
que una librería genérica) sin ninguna desventaja práctica frente a MIT
para este caso — y por la compatibilidad directa con la licencia que ya
usa el bazaar del embajador.

---

### P-8 · Nombre de marca elegido: TirevPay — todavía sin ejecutar el rename · `Superada por P-9`
**Fecha:** 2026-09-09

El usuario pidió un nombre minimalista de dos sílabas, con `.com`
disponible, para la marca pública del proyecto. Se investigaron 55+
candidatos vía `whois`/RDAP contra el registro real (no adivinado) — la
inmensa mayoría de combinaciones cortas y pronunciables ya están
registradas en `.com` (fenómeno de mercado, no mala suerte con estos
nombres puntuales). El usuario confirmó **TirevPay**, con `tirevpay.com`
verificado como disponible.

**Qué NO se hizo todavía, a propósito.** No se renombró el repo de GitHub,
los paquetes (`@agentpass/*`, `@agentpay/*`), `render.yaml` (nombre del
servicio `agentpay-web`), la landing, el README, ni ningún texto de
`apps/web`. Es un cambio de superficie muy grande (afecta links ya
compartidos con Tellus, el nombre del servicio en Render, y potencialmente
los scopes de npm si algún paquete ya se publicó) que merece su propia
sesión dedicada, no hacerse de pasada mientras se construía otra cosa
(T34, conectar wallet). El nombre interno del proyecto (`AgentPay`,
`@agentpass/*`) sigue siendo el que aparece en todo el código y la
documentación hasta que se decida ejecutar el rename.

**Alternativa descartada:** ninguna — es una decisión de nombre, no de
arquitectura. Se registra acá para que ninguna sesión futura, de
cualquiera de los dos agentes, se confunda si el usuario menciona
"TirevPay" en una conversación mientras el código todavía dice
"AgentPay".

---

### P-9 · El nombre de marca es VynGent · `Vigente` — supersede a `P-8`
**Fecha:** 2026-09-10

El usuario descartó "TirevPay" ("no me convenció") y eligió **VynGent**.
Todo lo que `P-8` dejó explícitamente sin hacer sigue sin hacerse, por las
mismas razones: el repo de GitHub, los paquetes (`@agentpass/*`,
`@agentpay/*`), el nombre del servicio en Render (`agentpay-web`), la
landing y el README siguen diciendo "AgentPay". Ejecutar ese rename es una
tarea propia y deliberada — afecta links ya compartidos con Tellus y el
nombre del servicio desplegado — no algo para hacer de pasada.

**Qué sí se cambió acá, y por qué sólo eso.** "TirevPay" aparecía en
exactamente **un** lugar del código: el mensaje que la wallet firma al
conectarse (`challengeMessage`, `apps/web/src/server.ts`) — texto que el
usuario ve dentro de Freighter al aprobar la firma. Ese string quedó en
"VynGent". Las otras 15 apariciones del nombre viejo están en
documentación **histórica** (`AGENT_LOG.md`, este archivo, las bitácoras y
la evidencia de T34) y no se tocan: este archivo establece en su propio
encabezado que no se reescribe hacia atrás, y esas entradas son el
registro de qué se decidió cuándo.

**Alternativa descartada:** aplicar el rename completo ahora que hay un
nombre definitivo. Se descartó por el mismo motivo que en `P-8` y porque
el usuario eligió `T36` (blindar `apps/web`) como el trabajo siguiente —
el rename compite por la misma superficie (`apps/web`) y conviene hacerlo
después, sobre código que ya tenga tests.

---

### P-10 · El perímetro de "nunca Codex" se amplía: custodia, claves, fondos, regulación y producto irreversible · `Vigente`
**Fecha:** 2026-09-10

`P-4`/`P-5` establecieron el protocolo de Codex como segundo agente; su lista
de áreas restringidas —contratos, `checkMandate`, `scope.limits`/`perDay`,
MandateVault, la integración del bazaar, la narrativa de SCF— se escribió
antes de que existiera un modelo de fondos multi-tenant (`C-20`). El usuario
pidió, al diseñar cómo Codex participa de la Fase 6, una lista explícita de
lo que Claude Code conserva siempre, y esa lista agrega dos categorías que
antes no estaban nombradas:

- **Custodia, gestión de claves, firma de wallet, revocación, cuentas
  pagadoras y flujo de fondos.** Con `C-20` (un `policy_rail` por tenant,
  fondeado por el principal) y `C-21` (identidad on-chain creada de forma
  perezosa), F4 y F6 van a escribir código que decide quién controla una
  clave capaz de mover dinero real de un tercero, aunque sea testnet. Eso no
  estaba cubierto por el texto anterior salvo por inferencia.
- **Regulación, estrategia comercial y decisiones de producto difíciles de
  revertir.** Cubría antes solo "la narrativa de SCF"; la Fase 6 introduce
  decisiones —modelo de negocio, a qué categoría CMF exponerse, cuándo
  considerar mainnet— que no son SCF pero son del mismo tipo: equivocarse no
  se arregla con un revert.

**Motivo, dicho igual que `P-4`/`P-5` ya lo dicen para el resto de esta
lista:** Codex no tiene el contexto regulatorio ni narrativo de estas
piezas, y un error acá —una clave mal manejada, un límite aflojado en el
camino de pago, un fondo enrutado al lugar equivocado— no es recuperable de
la misma forma que un test roto o una rama borrada. El precedente que ya
motivó `P-4` (el bypass de `checkMandate` de Devin, `B-25`) es exactamente
la clase de daño que esta ampliación busca no repetir sobre una superficie
nueva: dinero de un tercero, no solo lógica de autorización.

**Dónde vive el detalle operativo.** Esta decisión solo fija el perímetro.
El desglose fase por fase de qué sí es delegable a Codex, con tickets
concretos, archivos permitidos/prohibidos y criterios de verificación, vive
en `docs/fase-6-agentguard-comercializacion/PLATAFORMA-PARTNERS.md` § F — no
se duplica acá porque es específico de la Fase 6 y va a cambiar fase a fase.

**Archivos actualizados en el mismo movimiento:** `AGENTS.md` (la lista
"Nunca tuyo" que Codex lee directamente) y `CLAUDE.md` § "Coordinación con
Codex", punto 6 — el memo interno de este proyecto ya señalaba que un cambio
de `DECISIONES.md` que toque el perímetro de Codex debe reflejarse también
en `AGENTS.md`, no solo documentarse acá.

**Alternativa descartada:** dejarlo implícito, confiando en que "cualquier
punto de autorización" ya cubría custodia y fondos por extensión. Se
descartó porque `AGENTS.md` es lo que Codex lee al arrancar, y una regla que
solo existe por inferencia en un documento que Codex no necesariamente abre
(`docs/DECISIONES.md`) no protege nada — la Fase 2 ya probó, con `B-25`, que
la ambigüedad en este perímetro específico tiene consecuencias reales.

---

### P-11 · El nombre de marca definitivo es AgentPey · `Vigente` — supersede a `P-9`
**Fecha:** 2026-09-11

El usuario probó varias identidades visuales candidatas vía Codex
(VynGent, AgenGent, AienGent, AgentPey — cada una en su propia rama,
`codex/<nombre>-brand-assets`) y decidió: **AgentPey**, pronunciado
"Agent Pay". Supersede a `P-9` (VynGent) igual que `P-9` superó a `P-8`
(TirevPay) — se registra la cadena completa para que ninguna sesión
futura se confunda si aparece alguno de los nombres descartados en
documentación histórica.

**Qué se hizo en este mismo movimiento.** Se revisó y mergeó el kit de
identidad visual de AgentPey que Codex ya había preparado (PR #12:
monograma `AP`, lockup horizontal, variantes claro/oscuro, favicons,
`apps/web/public/brand/agentpey/`) — mismo protocolo de revisión que
cualquier PR de Codex (diff completo, build/typecheck/test limpios). Se
cerraron sin mergear los tres kits de los nombres descartados (PRs #3,
#9, #10) y se borraron sus ramas remotas, para que no quede ambigüedad
sobre cuál identidad es la vigente.

**Qué NO se hizo todavía, a propósito — mismo motivo que `P-8`/`P-9`.**
El rename real (repo de GitHub, paquetes `@agentpass/*`/`@agentpay/*`,
el nombre del servicio en Render, la landing, el README, y el string que
la wallet firma en `challengeMessage`) sigue sin ejecutarse. Es una
superficie grande y con consecuencias hacia afuera —links ya compartidos
con Tellus, el nombre del servicio desplegado, y potencialmente scopes de
npm si algún paquete llegó a publicarse— que sigue mereciendo su propia
sesión dedicada, con el usuario, no algo para Codex ni para hacer de
pasada. El código y la documentación de trabajo siguen diciendo
"AgentPay" hasta que esa sesión ocurra.

**Alternativa descartada:** ejecutar el rename completo ahora que hay
nombre e identidad visual definitivos. Descartada por el mismo motivo que
`P-8`/`P-9` — el blast radius (repo, paquetes publicados, servicio
desplegado) amerita una sesión propia con el usuario presente, no
encadenarla a la revisión de un kit de marca.

---

### P-12 · Vitrinee se fusiona en AgentPey con su historia completa, como funcionalidad de AgentPey · `Vigente`
**Fecha:** 2026-09-23 · **Hito:** T98 · Decidido por el usuario; la forma, de Claude Code

**Qué pasó.** Vitrinee se construyó como repo propio
(`github.com/vicentewolde/Vitrinee`, 22–23 de septiembre) porque el brief del
hackathon "Find Your Way" (Tellus, Stellar) pedía un repo nuevo, creado después
del 14 de septiembre. La organización confirmó después que un proyecto existente
califica. El usuario decidió que **la entrega es AgentPey**, y que Vitrinee pasa
a ser una funcionalidad suya: **la forma en que un comercio real se suma a
AgentPey sin escribir código**. Regla explícita del usuario: **manda AgentPey**.

**Cómo se fusionó: igual que AgentPass en `P-1`.** Los 20 commits de Vitrinee
son ancestros reales de la historia (`git merge --allow-unrelated-histories`,
merge `f1b1364`), no una copia de archivos. Antes del merge, un commit en el lado
de Vitrinee (`7f08999`) movió cada archivo a su lugar definitivo, así que el
merge no tuvo ningún conflicto. El código queda como **hermanos**, no como
carpeta paralela, que es lo que `P-1` exige:

| Antes (repo Vitrinee) | Ahora (AgentPey) |
|---|---|
| `packages/{core,adapters,anchor,gateway}` | `packages/vitrinee-*` |
| `apps/{agent,console,dashboard}` | `apps/vitrinee-*` |
| `contracts/` (workspace de Cargo) | `contracts/receipt-registry/` |
| `scripts/` | `scripts/vitrinee/` |
| `deployments/testnet.json` | `deployments/vitrinee-testnet.json` |
| `docs/`, `README.md`, `CLAUDE.md`, el brief | `docs/fase-6-agentguard-comercializacion/vitrinee/` |
| `.env.local` | `.env.vitrinee.local` |
| `pnpm gateway`, `pnpm demo:buy`, … | `pnpm run vitrinee`, `pnpm run vitrinee:buy`, … |

**Cinco desvíos respecto de `P-1`, cada uno con su motivo:**

1. **Secretos en `.env.vitrinee.local`, no en `.env.local`.** Los dos proyectos
   usan `AGENT_SECRET_KEY` para cuentas **distintas**. Compartir el archivo haría
   que el agente de prueba de Vitrinee firmara con la llave del agente de
   AgentPey. El patrón `.env.*.local` que AgentPey ya ignora lo cubre.
2. **`deployments/vitrinee-testnet.json` aparte.** `P-1` quiere un solo archivo de
   despliegue. Pero el script de Vitrinee que lo escribe reemplaza el archivo
   entero con su propio esquema: sobre el de AgentPey, borraría los contratos de
   AgentPey. Unificarlos exige primero cambiar ese script; queda anotado.
3. **`receipt-registry` es su propio workspace de Cargo**, excluido de
   `contracts/Cargo.toml`. Se desplegó compilado con `soroban-sdk` 28.0.0; los
   contratos de AgentPey fijan 27.0.6. Dos SDK en un solo lockfile re-resolverían
   el grafo de los otros contratos, y recompilarlo en otro entorno podría cambiar
   el wasm que ya está vivo en testnet.
4. **Prefijo `VT-` para las decisiones de Vitrinee.** Usaban `V-`, que en AgentPey
   es de la Fase 5 (MandateVault). Se renumeró uno a uno (`V-7` → `VT-7`) en el
   código y en los documentos. Los mensajes de commit anteriores a la fusión
   siguen diciendo `V-n`: la historia no se reescribe.
5. **Lint y CI solo para Vitrinee.** Vitrinee corría eslint y GitHub Actions;
   AgentPey no tiene ninguno de los dos. Encenderlos para todo el repo sería
   cambiar la forma de trabajar de AgentPey como efecto secundario de una
   fusión. `eslint.config.mjs` y `.github/workflows/vitrinee.yml` están
   acotados a las rutas de Vitrinee. Extenderlos es otra decisión.

**Lo que no cambió.** Los paquetes siguen llamándose `@vitrinee/*` (renombrarlos
es cosmético y tocaría cada import). Vitrinee sigue usando `VitrineeError` y no
`AgentPassError`: unificar los errores es una decisión aparte, que no se toma sin
proponerla. **Ninguna dependencia de AgentPey cambió de versión** con el nuevo
lockfile, verificado versión por versión.

**Lo que queda en el repo viejo, a propósito.** El deploy vivo
(`vitrinee-gateway.onrender.com`) sigue desplegándose desde
`vicentewolde/Vitrinee`, rama `day-3-jumpseller-catalog`. Moverlo al
`render.yaml` de AgentPey es un hito aparte: agregar un servicio a ese blueprint
puede crear uno nuevo en Render con variables vacías. **Hasta entonces, no
archivar ni borrar el repo Vitrinee.**

**Alternativa descartada: traer Vitrinee como una carpeta `vitrinee/` aislada**
con su propio workspace (`git subtree add`). Era lo más rápido y lo que Claude
Code propuso primero, antes de leer `P-1`. Descartada porque es exactamente la
"carpeta paralela" que `P-1` prohíbe, y porque aislaría a Vitrinee justo de lo
que tiene que compartir con AgentPey: el workspace, el comprador de `apps/agent`
y la narrativa de una sola pila.

**Otra alternativa descartada: fusionar sin reubicar antes.** Habría producido
conflictos en `packages/core`, `apps/agent`, `apps/gateway`, `contracts/`,
`deployments/testnet.json`, `docs/DECISIONES.md` y todos los archivos de la raíz,
resueltos a mano en medio de un merge. Reubicar primero en un commit revisable
deja el merge limpio y cada decisión de ruta visible por separado.

---

### P-13 · Exponential como tablero de planificación, en un experimento contra el método de hitos T · `Vigente`
**Fecha:** 2026-09-23 · **Hito:** ninguno; afecta cómo se definen los hitos desde T103 · Decidido por el usuario; la forma, de Claude Code

**Qué cambia.** El usuario adopta Exponential (exponential.im) como tablero
visual de AgentPey: prioridad, orden y fechas de los hitos se manejan ahí. El
repo sigue siendo el registro: alcance, decisiones, bitácora y evidencia no se
mueven. Los dos se mantienen sincronizados a mano, con un ritual al abrir y al
cerrar cada sesión, descrito en
[`docs/planificacion-exponential/README.md`](planificacion-exponential/README.md).
La tabla de correspondencia entre hitos T y tickets vive en
[`SYNC.md`](planificacion-exponential/SYNC.md).

**Quién manda en qué.** Exponential manda en prioridad, orden, fechas y estado
de las tareas del usuario. El repo manda en alcance, decisiones y qué se hizo.
Si difieren, Claude Code lo muestra y el usuario decide; ninguna de las dos
herramientas sobreescribe a la otra sola.

**El experimento.** T100, T101 y T102, definidos en `C-130` con el método
anterior, son la línea base. Los hitos siguientes se planifican con
`/grill-with-docs`, `/to-prd` y `/to-expo`, con tickets verticales que continúan
la numeración T. Cada ticket se marca `ANTERIOR` o `EXPONENTIAL` en SYNC.md y se
mide con las métricas de
[`COMPARACION.md`](planificacion-exponential/COMPARACION.md). Cierra con tres
hitos de cada método o el 2026-10-31, lo que llegue primero. Los criterios para
quedarse con un método u otro están escritos antes de medir, en el mismo
archivo.

**Cómo se adaptan las skills.** Los tickets nacen con rama `cc/t<n>-<slug>`
(`P-2`), así `/start-ticket` la respeta. `/ship-ticket` solo abre el PR y pasa
el ticket a `QA`; el merge sigue siendo fast-forward manual después de la
revisión del usuario (regla 1 de `CLAUDE.md`), y `DONE` lo escribe Claude Code.
Los PRD se escriben en `docs/fase-<n>-…/prd/`, en español, antes de publicarse
en Exponential; si difieren, manda el repo.

**Qué se creó el 2026-09-23.** Producto `agentpey`; un Feature que agrupa T100
a T102 para el video del 29; los tres tickets con rama, dependencias y un
comentario que los marca como línea base; un ticket de deuda para la opción (b)
de `C-133`; dos metas ("Video demo SCF: 29 de septiembre" y "Primer partner
piloto real en testnet") con key results; y seis acciones con fecha, tres del
usuario y tres que le ponen fecha a los hitos. Los nueve tickets del producto
`vitrinee`, creados desde el repo viejo antes de `P-12`, quedaron `ARCHIVED`
con un comentario que apunta acá.

**Lo que no cambia.** `CLAUDE.md` tiene prioridad sobre cualquier skill. Codex
no toca Exponential: su protocolo (`P-4`, `P-5`) sigue por git y `AGENT_LOG.md`.

**Alternativa descartada: migrar la bitácora a Exponential y dejar el repo solo
con código.** Descartada porque `DECISIONES.md` y `BITACORA.md` son la
narrativa de la postulación a SCF y el contexto que un chat nuevo necesita; un
tablero no reemplaza un documento con motivos y alternativas.

**Otra alternativa descartada: un script de sincronización desde el primer
día.** Se pospone hasta ver qué se desincroniza de verdad en tres o cuatro
sesiones; escribirlo ahora sería diseñar contra un problema que todavía no se
vio.

---

### P-14 · AgentPey se reposiciona como implementación de referencia del comercio agéntico sobre Stellar: UCP, AP2 y x402 en vez de un protocolo propio · `Vigente`
**Fecha:** 2026-09-30 · **Hito:** abre la Fase 7 (T120 a T125) · Decidido por el usuario en el chat de estrategia del 2026-09-29; traspaso en `docs/traspaso-estandar-comercio-agentico.md` (archivo local del usuario, sin versionar)

**Qué cambia.** AgentPey deja de presentarse como "la capa de identidad y
permisos para agentes" y pasa a presentarse como la forma en que los
estándares que ya están ganando funcionan sobre Stellar, más lo que a esos
estándares les falta. No inventa un protocolo. Entra en alcance, a pedido
explícito del usuario:

1. Vitrinee publica su catálogo en formato **UCP** (Universal Commerce
   Protocol, spec `2026-04-08`), en `/.well-known/ucp` por comercio.
2. Un **payment handler de Stellar para UCP**: x402, USDC en testnet, pagado
   desde un `policy_rail`.
3. Exportar el Mandato como **mandatos AP2** (Verifiable Credentials). Si
   alcanza el tiempo.
4. **Disputas v0**, reviviendo Fallo (`~/fallo`) con otro nombre. Si alcanza
   el tiempo.

Lo que AgentPey aporta encima de los estándares: el handler de Stellar, los
recibos firmados y anclados (ya existen en Vitrinee), los comercios LATAM
fuera de Shopify (Vitrinee) y las disputas en la red. En paralelo, fuera de
este repo, se escribe un borrador de SEP ("Agentic Commerce on Stellar") del
que AgentPey es la implementación de referencia; el repo le entrega un anexo
técnico (T125).

**Motivo.** La capa de identidad y permisos para agentes ya está saturada en
Stellar: REAPP tiene SCF #43 con x402, políticas en Soroban y mandatos AP2;
CredioLabs y Policywright recibieron SCF #44 con constructores de políticas
para smart accounts; Stellar 8004 ofrece identidad de agentes en mainnet.
Mostrar AgentPass, PolicyRail y MandateVault como producto principal no
diferencia. El objetivo inmediato es la hackathon Find Your Way y después
HackMeridian (Lisboa, 25 y 26 de octubre, track Scale).

**Lo que no cambia.** Solo testnet. El perímetro de `P-10` sigue intacto:
nada de pagos, firma, fondos, autorización, contratos ni `checkMandate` se
delega a Codex. El enforcement de `scope.limits` y `perDay` no se toca: los
mandatos AP2 son una representación adicional del Mandato, no un reemplazo.
`receipt-registry` no se redespliega sin permiso del usuario, y cualquier
contrato nuevo (las disputas podrían pedir uno) necesita su decisión antes.
`agent-storefront.json` se mantiene para no romper a los clientes actuales.

**Alternativa descartada: un protocolo propio que cubra todo el flujo**
(descubrimiento, carrito, checkout, mandato, pago y recibo). Descartada
porque UCP, AP2 y x402 ya ganaron la adopción, y porque la demanda de
checkout dentro del agente todavía no despega: OpenAI cerró Instant Checkout
en marzo de 2026. Un protocolo más, de un equipo de una persona, no lo
adoptaría nadie; un handler que hace funcionar el estándar de otros sobre
Stellar sí tiene a quién servirle.

**Pendientes que quedan después de esto:** `C-154` (dos comercios por cuenta)
y `C-160` (más wallets que Freighter).

---

### P-15 · El trabajo se organiza como fase → spec → tareas → rama, commit y revisión, con `/estado`, `/tarea` y `/revisar` · `Vigente`
**Fecha:** 2026-09-30 · **Hito:** ninguno; rige desde T120 · Decidido por el usuario; la adaptación, de Claude Code

**Qué cambia.** El usuario adopta para AgentPey el método que usa en su
proyecto AgentSales. Cada fase tiene un **spec** (`SPEC.md` en la carpeta de
la fase) con objetivo, alcance, fuera de alcance, diseño y una lista de
tareas pequeñas con dependencias y criterios "Hecho cuando". No se implementa
nada que no esté en un spec **Aprobado** por el usuario. Cada tarea va en su
rama, con sus commits y una revisión antes de entrar a `main`. Cada sesión
sigue el mismo ciclo:

1. `/estado`: dónde estamos y cuál es el siguiente paso.
2. `/tarea T<n>`: rama, plan, implementación con tests, verificación,
   documentación y commit. Para y muestra el resultado.
3. `/revisar`: revisión del diff de la rama contra el spec, los criterios
   transversales y el perímetro de autorización, con el subagente `revisor`.
4. Merge a `main`, solo con el OK del usuario.

Además: `/fase-plan <n>` redacta o revisa el spec de una fase hasta dejarlo
aprobado, y `/fase-cerrar <n>` verifica los criterios de aceptación y cierra
la fase. Las skills viven en `.claude/skills/` y el revisor en
`.claude/agents/revisor.md`.

**Cómo se adaptó a lo que AgentPey ya tenía.** El método se monta sobre las
reglas existentes, no las reemplaza:

| En AgentSales | En AgentPey |
|---|---|
| `docs/ESTADO.md` | [`docs/ESTADO.md`](ESTADO.md), nuevo: fase, tabla de tareas, siguiente paso, pendientes del usuario. Corto. `BITACORA.md` de la fase sigue siendo la narrativa en lenguaje llano y `AGENT_LOG.md` sigue siendo la coordinación con Codex |
| `docs/specs/fase-N-*.md` | `docs/fase-<n>-…/SPEC.md`, en la carpeta de la fase, como el resto de sus documentos |
| IDs `F1-T01` | La numeración continua del proyecto: `T120`, `T121`… (elegido por el usuario) |
| Rama `<tipo>/<id>-<resumen>` | `cc/t<n>-<slug>`. El prefijo `cc/` es el que distingue a Claude Code de Codex (`P-5`) |
| ADR (`/adr`) | `DECISIONES.md` de la fase o `docs/DECISIONES.md` con prefijo `P-`. No se crea un segundo registro de decisiones |
| Commits en español | Commits en inglés que explican el porqué (regla 4 de `CLAUDE.md`) |
| PR con squash merge y CI obligatoria | PR y merge fast-forward manual después del OK del usuario, como hasta hoy (elegido por el usuario). Se conservan los commits intermedios |
| `pnpm check` | `pnpm check`, más `pnpm run vitrinee:check` si la tarea toca Vitrinee y `cargo test` si toca contratos. `test:integration` solo con permiso |

**Exponential se mantiene como espejo** (elegido por el usuario): `P-13`
sigue vigente en lo que dice del tablero. Cada tarea del spec tiene su ticket
`T<n> · …`, `/tarea` lo pasa a `IN_PROGRESS`, el cierre lo deja en `QA` y el
merge en `DONE`, con `pnpm run exp:sync` y la fila de `SYNC.md`. Lo que este
método reemplaza de `P-13` es **cómo se planifica**: el spec de la fase toma
el lugar del recorrido `/grill-with-docs` → `/to-prd` → `/to-expo`, y
`/tarea` y `/revisar` toman el lugar de `/start-ticket` y `/ship-ticket`. En
`SYNC.md` las tareas nuevas llevan el método `SPEC`.

**Lo que no cambia.** Las reglas de `CLAUDE.md`: parar al cerrar cada tarea,
no cambiar decisiones sin proponer y esperar, resumir en lenguaje llano,
idioma, y no construir fuera de alcance. El protocolo con Codex (`P-4`,
`P-5`, `P-10`). La evidencia cruda en `evidencia/T<n>.md`.

**Ojo con un nombre.** "F7" ya significa otra cosa en
`PLATAFORMA-PARTNERS.md` (la séptima de las diez fases del plano de
partners). La fase nueva se escribe siempre **Fase 7**, completa.

**Motivo.** Al usuario le funcionó en AgentSales: el spec aprobado evita
construir de más, la tarea pequeña con "Hecho cuando" deja claro cuándo
parar, y la revisión separada encuentra lo que quien escribió el código no
ve. En AgentPey el hito T ya existía, pero se definía sobre la marcha en la
bitácora; con el plazo de la hackathon, un spec corto con el orden y los
cortes ya decididos ("si falta tiempo, se corta T124 y después T123") vale
más que un hito bien narrado después.

**Alternativa descartada: copiar el método de AgentSales tal cual** (IDs
`F7-T01`, ramas `feat/…`, ADRs numerados, squash merge). Descartada porque
rompe la numeración T que usan el traspaso, el chat de estrategia y la
evidencia para SCF, borra el prefijo que separa a Claude Code de Codex, y
abriría un segundo registro de decisiones al lado de 160 entradas `C-`.

**Otra alternativa descartada: dejar Exponential en pausa** mientras dure la
hackathon. La recomendó Claude Code para evitar doble contabilidad; el
usuario prefirió mantener el tablero.

---

### P-16 · Se abre la Fase 8: agentes reales comprando en Stellar, y el estándar completo · `Vigente`
**Fecha:** 2026-10-03 · **Hito:** ninguno; rige desde T128 · Decidido por el usuario (traspaso del chat de estrategia, 3-oct)

**Qué cambia.** La Fase 7 dejó funcionando lo que su spec pedía, pero no lo
que ve el jurado de Find Your Way (entrega el 11-oct, solo se evalúa un
video): una compra hecha desde Claude o ChatGPT de verdad y no desde un script
propio, en una tienda de terceros, y poder decir con evidencia "cumplimos
UCP", "implementamos AP2" y "soportamos MPP". La Fase 8 lo construye, con una
regla de orden: primero lo que sale en el video, después el estándar completo,
al final las pruebas técnicas de resolutores externos.

**Entra en alcance** (todo en testnet):

1. Un servidor MCP remoto de AgentPey, conectado a Claude y a ChatGPT.
2. Correr la suite oficial de conformidad de UCP y migrar a UCP `2026-08-25`.
3. AP2 dentro del checkout UCP y mandatos cerrados.
4. MPP charge sobre Stellar como segunda forma de pago.
5. **Publicar en npm** un SDK del lado del agente. Sale de "sin fase"
   (`C-161`). Cada publicación, con permiso del usuario.
6. Un kit de conformidad abierto para el medio de pago de Stellar.
7. Pruebas técnicas de dos resolutores externos para AgentResolve: GenLayer
   (Internet Court) y Trustless Work (escrow con rol Dispute Resolver).
8. Más wallets que Freighter en las pantallas de firma (`C-160`), con Stellar
   Wallets Kit.
9. Los agentes "siempre activos" de 2026 como clientes de AgentPey: dots
   (OpenAI), Muse (Meta) y Grok Bot (xAI).
10. Que los equipos financiados por SCF paguen planes de IA y servicios en
    línea desde su tesorería en Stellar, con límites y recibos de AgentPey.
    En esta fase es **diseño y demo en testnet**: nada con dinero real.

**Sigue fuera.** Mainnet, rieles fiat y tarjetas reales; AgentGuard; el modo
Session de MPP (`C-122`); el modelo de cobro. `P-10` no cambia: el servidor
MCP guarda una llave que paga, así que es de Claude Code y no se delega.

**Motivo.** El ritmo real de la Fase 7 (ocho tareas en tres días) permite
intentar el estándar completo antes del video, y el usuario quiere llegar al
video pudiendo afirmar conformidad con UCP, AP2 y MPP con evidencia. El riesgo
de abarcar de más se controla con una línea de corte fijada de antemano: si el
7-oct en la noche el Bloque A no está completo, se corta en un orden ya
escrito en el spec, y eso no se renegocia el 10-oct.

**Alternativa descartada: una fase corta solo con el servidor MCP y la tienda
de terceros.** Aseguraba el video, pero dejaba las tres afirmaciones (UCP, AP2,
MPP) sin evidencia.

Spec aprobado por el usuario el 2026-10-03. Tareas T128 a T146, orden, cortes y preguntas abiertas en
[`fase-8-agentes-reales/SPEC.md`](fase-8-agentes-reales/SPEC.md). Decisiones
de la fase con prefijo `R-`.


---

### P-17 · El puerto público del servicio de Render se fija en `PORT=10000` · `Vigente`
**Fecha:** 2026-10-08 · **Origen:** incidente en producción · **Aprobado por el usuario**

**Qué pasó.** El deploy automático de `4ad8d9e` (solo documentación) falló el 8-oct a las 13:22 (hora de Chile). El
gateway abre el puerto público recién cuando las cinco apps responden, y esta vez tardaron. Mientras tanto, Render
tomó el puerto de RealOps ("Detected service running on port 4102") y desde ese momento mandó **todo** el tráfico de
todos los dominios a RealOps, sin pasar por el gateway: agentpey.com, el MCP, SignalDesk, Vitrinee y las tiendas
respondían con el login de RealOps (`/entrar`). Duró unas dos horas y media; no se perdió ni se movió nada.

**Se decide:** `PORT=10000` como variable del servicio, puesta desde el panel de Render el 8-oct (lo que manda,
porque el servicio no sincroniza `render.yaml`) y anotada en `render.yaml`. Con `PORT` definido, Render enruta a ese
puerto. Tras ponerla y redesplegar, los nueve chequeos de los dominios respondieron como se espera.

**El arreglo de código que se probó y se descartó (tras `/revisar`, el mismo día):** que el gateway abra el puerto
antes de esperar a las apps y responda `503` "starting" mientras suben. Sin un health check configurado, Render da
una instancia por lista apenas escucha: cada deploy dejaría todos los dominios en `503` hasta 45 s, y una app crítica
que no sube dejaría de ser un deploy fallido (con la versión anterior sirviendo) para ser una caída total. El orden
original, esperar y después escuchar, se mantiene.

**Pendiente, después de la hackatón:** un health check propio del gateway (por ejemplo `/__gateway/health`, 200 solo
con todas las apps críticas arriba) y `healthCheckPath` en Render. Con eso sí conviene escuchar primero, porque Render
esperaría a que la instancia nueva esté sana antes de pasarle el tráfico. Toca la configuración del servicio y pide
el OK del usuario.

**Alternativa descartada.** Dejar el puerto a la detección de Render (funcionaba por suerte de tiempos).

### P-18 · `/api/live` cuenta como compra solo lo que tiene su pago comprobado; el README pasa a describir el AgentPey de hoy · `Vigente`
**Fecha:** 2026-10-09 · **Origen:** revisión previa a contactar socios (Trustless Work, StellarSight, Fermah) · **Aprobado por el usuario**

**Qué pasó.** `/api/live` devolvía 33 compras, pero siete registros de Bazar Cordillera (22 y 23-sep) tenían
`items` y `payment_tx` en `null`. Están anclados en `receipt-registry`, pero la tienda ya no guarda esas órdenes
(404 en `/orders`, en el pedido UCP y en `/receipts/<hash>`), así que el recibo firmado, que es lo único que dice
cuál fue la transacción de pago, no se puede leer. El registro on-chain guarda solo comercio, monto, orden y hora.

**Se decide.**
1. Un registro sin `payment_tx` no es una compra: sale de `purchases` y de los totales, y se lista aparte en
   `incomplete` (con una nota en `/en-vivo`). No se borra ni se oculta nada anclado. Totales nuevos: 26 compras,
   52,7157903 USDC, 2 disputas resueltas, 1,5684211 USDC reembolsados.
2. **No se rellenan** los pagos. Sí se pueden *adivinar* en la red (monto igual y hora cercana: los siete tienen un
   candidato en la cuenta del comercio), pero sería una inferencia, no algo que la red avale con el hash del recibo;
   dos de ellos, además, tienen el mismo monto con un minuto de diferencia. `/api/live` solo muestra lo que se
   comprueba (`live-activity.ts`, encabezado).
3. El README de la raíz deja de describir solo la Fase 1: dice qué es AgentPey hoy, con evidencia, conformidad y
   limitaciones. El README anterior se conserva entero en `docs/README-ANTERIOR.md`.
4. Auditoría del facilitator x402 en `docs/partners/auditoria-facilitator.md`: es de un tercero (OpenZeppelin),
   global por proceso; cambiarlo es configuración si el otro es compatible.

**Alternativa descartada.** Rellenar `payment_tx` con la transacción más probable: parece completo, pero afirma algo
que la red no vincula a ese recibo.

**Límite conocido.** Un recibo que no se pudo leer *de forma pasajera* (la tienda no contestó) también queda en
`incomplete` hasta la siguiente lectura (reintento a los 10 minutos); vuelve a los totales solo.

---

### P-19 · Se abre la Fase 9: una compra protegida de punta a punta, con escrow en la red, para el Instaward · `Vigente`
**Fecha:** 2026-10-14 · **Hito:** ninguno; rige desde T157 · Decidido por el usuario

**Qué cambia.** El 7-oct se envió a Stellar Chile un Instaward (Stellar Passport, USD 4.000, 30 días desde el
13-oct) con tres entregables: pago y postventa conectados en la red, chat, comercio y despacho en un solo flujo de
postventa, y una compra protegida grabada de punta a punta. Hasta hoy las piezas que conecta (compra desde el chat,
recibos anclados, despacho, disputas) funcionan por separado, y las conexiones quedaron sin construir a propósito
para que su fecha pública fuera posterior al envío. El 14-oct el usuario dio inicio a la fase.

**Entra en alcance** (todo en testnet):

1. Un contrato nuevo, `purchase-escrow`, uno por tienda, que retiene el pago y lo libera o reembolsa por veredicto,
   con plazos aplicados por la red, y que ata cada recibo a su pago.
2. El checkout UCP que paga a ese contrato, y el agente que lo comprueba antes de firmar.
3. `open_claim` del MCP que abre la disputa en la red; la respuesta del comercio firmada como transacción desde su
   página; el despacho que abre la ventana de liberación; y los cambios de la disputa como webhooks firmados.
4. Despliegues nuevos en testnet para esto, cada uno con el OK del usuario.

**Sigue fuera.** Lo mismo que el texto enviado: mainnet, dinero real, rieles fiat, comercios o compradores reales,
áreas de producto nuevas (entre ellas el MCP con varias wallets, `R-33`, que diseña la Fase 8), resolutores
externos, plataformas de tienda nuevas, auditoría externa. No se tocan `checkMandate`, los topes ni `policy_rail`, ni
se redesplegan `agent-resolve` ni `receipt-registry`. T140 queda cortada. `P-10` no cambia: nada de esta fase se
delega a Codex.

**Convivencia.** La Fase 8 sigue en curso hasta su cierre (T138 y T139 como documentos, la tarea de `R-33` en el
spec, el borrador del SEP), en su propio worktree. `ESTADO.md` muestra las dos fases. La Fase 8 numera sus tareas
nuevas desde T171; esta fase usa T157 a T167 y reserva hasta T170.

**Motivo.** Es el compromiso enviado, y lo que falta para que AgentPey muestre una compra protegida entera en vez
de piezas sueltas, antes de postular al Build Award de SCF.

**Alternativa descartada: construir las conexiones dentro de la Fase 8.** Mezcla el cierre de la hackatón con un
compromiso aparte, con otros plazos y otra evidencia.

Spec en [`fase-9-compra-protegida/SPEC.md`](fase-9-compra-protegida/SPEC.md). Decisiones de la fase con prefijo `X-`.

---

### P-20 · La Fase 8 se cierra con T130 en pausa y T171 aprobada para una fase futura · `Vigente`
**Fecha:** 2026-10-17 · **Hito:** cierre de la Fase 8 (T128–T156) · Decidido por el usuario

**Qué cambia.** La Fase 8 cierra el 2026-10-17 con 27 de sus 29 tareas terminadas, T140 cortada (`P-19`) y dos que
pasan a una fase futura:

1. **T130 (la tienda de terceros real) sale de la Fase 8**, en pausa como decía `R-36`. Con ella queda **sin cumplir el
   criterio 1** de la fase: una compra desde Claude en una tienda que no es del usuario. La tienda existe
   (casastock.cl), pero sus productos cuestan unos 31 USDC y el rail del MCP permite 3 por compra. Retomarla pide lo
   que dice `R-36` y, mejor, T171, que deja elegir los topes de cada rail al desplegarlo.
2. **T171 (el MCP para una lista cerrada de wallets, `R-33`, etapa 1) queda aprobada** con el texto del spec de la
   Fase 8, para construirse en una fase futura después de T162 de la Fase 9, dueña de `open_claim` (`P-19`). Su ticket
   sigue en `READY_TO_PLAN`. La Fase 9 no la incluye: su spec deja `R-33` fuera de alcance.

**Motivo.** El usuario decidió el 16-oct cerrar la fase con T130 en pausa en lugar de retomarla, que competía con la
Fase 9 por tiempo y por el rail compartido. El criterio 1 se deja escrito como no cumplido, como `C-161` hizo con el
de F9, en vez de reescribirlo.

**Alternativas descartadas.** (a) Retomar T130 antes de cerrar: pide el acceso del dueño a Shopify, su wallet, un rail
nuevo con topes más altos y un Mandato nuevo, mientras corre la Fase 9. (b) Dejar la Fase 8 abierta hasta construir
T171: mantendría dos fases abiertas sin trabajo en una de ellas. (c) Mover T171 a la Fase 9: su spec la deja fuera
de alcance a propósito.

---

### P-21 · Las apps críticas del gateway tienen 120 s para arrancar; las no críticas siguen con 45 s · `Vigente` — extiende `R-32`
**Fecha:** 2026-10-17 · **Origen:** incidente en producción · Pedido por el usuario

**Qué pasó.** El 17-oct Render avisó "deploy failed". Fallaron cuatro deploys seguidos (`700192f`, `3970839`,
`2e25e4d`, `b628499`) con `Error: nothing answered on 127.0.0.1:4101 within 45000ms`: `web`, una app crítica, no
respondió en los 45 s que el gateway espera antes de escuchar. Render dejó en vivo `2e05c0f`, con el mismo código
(los cuatro eran solo documentos), así que producción no cayó, pero un cambio de código no habría llegado sin que
nadie lo notara. Un deploy manual de `b628499` pasó con `web` a 40 s y el MCP a 41 s: el arranque vive al borde del
límite. La causa: en la instancia de Render (1 CPU) las cinco apps compilan con `tsx` a la vez al arrancar.

**Se decide.**
1. **Las apps críticas (`web`, RealOps, SignalDesk) tienen 120 s.** `R-32` descartó subir a 90 s porque "cada deploy
   tarda más en quedar arriba", pero `waitForPort` vuelve apenas el puerto responde: un deploy sano tarda lo mismo, y
   el límite solo alarga el caso de falla. Mientras tanto Render sigue sirviendo la versión anterior (no hay
   `healthCheckPath`, `P-17`).
2. **Las no críticas (Vitrinee, el MCP) siguen con 45 s** y, si no llegan, se suman tarde como dice `R-32`, sin
   frenar a las demás.
3. **El log dice cuánto tardó cada app** (`gateway: web up after 40.2 s`), para vigilar el margen en vez de adivinarlo.
4. **Una app crítica que no llega cierra el gateway por `shutdown()`**, que también termina a las demás; antes el
   error llegaba al `await` de nivel superior y dejaba procesos huérfanos en local.

**Alternativas descartadas.**
- **Correr las apps desde `dist` con `node` en vez de `tsx`:** ataca la causa, pero cambia cómo arranca cada app y
  cómo se construye el servicio; queda como deuda en `ESTADO.md`, para cuando el margen se achique.
- **Escalonar el arranque (las críticas primero):** Vitrinee, que atiende a las tiendas, quedaría en `503` un rato
  después de cada deploy.
- **Un `healthCheckPath` en Render:** pendiente desde `P-17`; no resuelve el arranque lento.


---

### P-22 · `stellar-sdk` pasa a 17.4.0 (y 16.4.1 dentro de `@x402/stellar`) porque testnet subió al protocolo 30 · `Vigente`
**Fecha:** 2026-11-04 · **Tarea:** T163 (encontrado al correr su ensayo en testnet)

Stellar testnet corre el protocolo 30 (stellar-core 30.0.0). Las versiones que usaba el repo (`stellar-sdk` 17.0.1 y
17.1.0, y la 16.3.0 que trae `@x402/stellar`) no saben leer la cabecera de ledger nueva:
`getLatestLedger` falla con `LedgerHeader.scpValue.ext.v: unknown enum value 3`. Esa llamada fija el vencimiento de la
firma de un pago, así que **ningún agente podía armar un pago**: ni el MCP, ni el comprador UCP, ni los scripts. Las
lecturas y las simulaciones seguían funcionando, por eso `prod:check` daba verde.

- Todos los paquetes del workspace pasan a `stellar-sdk` 17.4.0 (manteniendo cada uno su forma de fijar la versión).
- `@x402/stellar` pide `^16.3.0`: un `override` en `pnpm-workspace.yaml` le fija la 16.4.1, la primera 16.x que lee el
  protocolo 30. Se quita cuando `@x402/stellar` pida una versión que ya lo lea.
- `@agentpey/ucp-stellar` está publicado en npm (0.2.0, con `~17.0.1`): quien lo instale hoy no puede pagar. Publicar
  una versión nueva le queda al usuario.
- `examples/reference-merchant` tiene su propio lockfile, fuera del workspace, y queda en 17.0.1: se actualiza aparte.

**Motivo.** Sin esto no hay pagos en testnet, así que no hay T163 en la red, ni T166, ni demo.

**Alternativa descartada: esperar a que `@x402/stellar` actualice.** Dejaba el piloto sin pagos por tiempo indefinido.

### P-23 · La Fase 9 suma dos tareas del código que la auditoría encontró: T180 (reconciliar pagos retenidos) y T181 (llamar `expire`) · `Vigente`
**Fecha:** 2026-11-09 · **Origen:** auditoría de código de la compra protegida; el usuario respondió "Sí, implementar"

Dos huecos de la compra protegida no estaban en el spec: un pago en duda (`payment_pending`) no se reconciliaba nunca, y
nadie llamaba `expire`. Se escribieron como T180 y T181 en `fase-9-compra-protegida/SPEC.md` antes del código (`P-15`) y
se decidieron como `X-32` y `X-33`. Siguen fuera: mainnet, la sesión varada del Instaward (solo se simula, la decide el
usuario) y publicar `@agentpey/ucp-stellar` 0.2.1 (`P-22`). **Alternativa descartada:** dejarlos como deuda anotada; el
primero hace perder el pedido de un comprador que ya pagó.

### P-24 · Se abre la Fase 10: compras protegidas con la comunidad y un tótem de llegada, para el Instaward de noviembre · `Vigente`
**Fecha:** 2026-11-10 · **Origen:** pedido del usuario (10-nov), pasado por la sesión de investigación y confirmado en este chat

El Instaward de noviembre (USD 4.000, Stellar Chile, enviado el 9-nov, sprint del 11-nov al 10-dic; el formulario sugería el 23-nov) promete tres entregables que no
están en el repo: la confirmación del comprador con evidencia sellada y una cuenta de gasto por persona; cinco o más compras reales
de la comunidad en la tienda Tapline; y un tótem de llegada para eventos con tarjeta NFC o QR rotativo. Entran en alcance, en
testnet: una versión nueva del contrato `purchase-escrow` (`confirm`), un escrow propio para Tapline, evidencia de reclamos,
cuenta por persona (reabre T171 y `R-33`, `Y-4`), las herramientas `confirm_purchase` y `attach_evidence` del MCP, la tienda
Tapline en Vitrinee, una página pública de compras, y el servicio, la vista del organizador, el lector y la carcasa del tótem, con
la lectura de Luma y de Passport y la huella de la asistencia en Stellar.

Spec en `docs/fase-10-instaward-comunidad/SPEC.md`, decisiones `Y-`, tareas T182 a T206. **El usuario aprobó el spec el 10-nov**: las tareas empiezan con el sprint (11-nov → 10-dic, según el usuario), y solo si el capítulo aprueba el Instaward (`P-15`). El anexo A es el texto exacto enviado (T201, la asistencia en Stellar, es un extra que no se prometió). Sigue fuera: mainnet, rieles fiat o de tarjeta, otras plataformas de
tienda, otros comercios, reemplazar Luma o Passport, reconocimiento facial. Si el capítulo no aprueba el Instaward, el spec queda
como plan y el usuario decide qué construir.

**Alternativa descartada: meter el tótem en la Fase 9.** La Fase 9 todavía no está cerrada en vivo y tiene su propio plazo.


### P-25 · La Fase 9 se cierra el 11-nov con su corrida en vivo; la aprueba el usuario · `Vigente`
**Fecha:** 2026-11-11 · **Origen:** el usuario ("eso lo apruebo yo"; "como esa fase no se ganó, la hice yo por mi cuenta")

Las tareas T157 a T167, más T180 y T181 (`P-23`), están en `main` o en sus PR, con la corrida de T166 en vivo: dos compras desde
Claude, un reclamo rechazado por el árbitro, una liberación sola y, aparte, una tercera compra con el reembolso por veredicto
(`fase-9-compra-protegida/evidencia/T166.md`). El Instaward de octubre no se ganó: el informe final de T167 no va a un líder de
capítulo, lo aprueba el usuario. Lo que queda sin demostrar está escrito como tal: T180 no se corrió contra la sesión varada del
8-nov (`95ea7770…`), que el usuario decidió no rescatar (plata de testnet). **Alternativa descartada:** dejar la fase abierta hasta
enviar el informe a alguien de afuera.

### P-26 · Exponential se pausa: ni tickets nuevos ni `exp:sync` · `Vigente` — pausa `P-13`
**Fecha:** 2026-11-11 · **Origen:** el usuario ("Exponential, no lo actualices por ahora… no lo vamos a seguir haciendo")

El tablero espejo (`P-13`, ajustado por `P-15`) deja de actualizarse: al cerrar una tarea o una fase no se corre
`pnpm run exp:sync` ni se crean tickets. El estado vive en `docs/ESTADO.md` y en la `BITACORA.md` de la fase. Se retoma solo si el
usuario lo pide. **Alternativa descartada:** seguir sincronizando por costumbre.

### P-27 · Fase 10 replanificada: sin tótem ni tarjetas NFC; AgentPey apoya a Cuenta global · `Vigente` — ajusta `P-24`
**Fecha:** 2026-12-02 · **Origen:** el usuario ("al final no vamos a hacer lo del tótem, lo de las tarjetas NFC, etcétera")

D3 de la Fase 10 (T196 a T204: servicio de llegada, vista del organizador, tarjeta NFC, lector, Luma y Passport, la asistencia en
Stellar, la carcasa, el ensayo y el evento) queda descartado. T192 y T194 se acotan a una persona simulada: se da de alta con una
cuenta patrocinada por AgentPey (sin XLM propio), recibe fondos de testnet y compra en Tapline con su asistente. T205 y T206
cierran la fase y las aprueba el usuario. AgentPey sirve el panel de Cuenta global en `agentpey.com/cuenta/` para la postulación de
diciembre, cuyo contenido todavía no está definido. **Alternativa descartada:** mantener D3 como compromiso, sin evento ni
hardware a la vista.

### P-28 · Fase 10 cerrada con D1 y D2 cumplidos y D3 sin hacer · `Vigente` — cierra `P-24`, `P-27`
**Fecha:** 2026-12-03 · **Origen:** el usuario ("cerremos la fase para poder comenzar bien el Instaward")

La Fase 10 se cierra el 3-dic, una semana antes del fin del sprint. D1 (protección de compras) y D2 (compras en Countab:
digital y física, confirmada, liberada y reembolsada por veredicto tras un reclamo con evidencia, página pública) quedan
cumplidos con evidencia en `evidencia/T190.md`, `T194.md` y `T205.md`. D3 (tótem) no se hizo (`P-27`). En D2 compraron el
autor y una persona simulada, no cinco miembros de la comunidad, y no hay grabaciones. El informe final
(`fase-10-instaward-comunidad/INFORME-FINAL.md`, en inglés `FINAL-REPORT.md`) lo dice así. La revisión con el líder del
capítulo está hecha; no hubo desembolso, así que D3 no deja un monto pendiente. **Alternativa descartada:** mantener la fase abierta hasta el 10-dic buscando compradores de la comunidad.

### P-29 · Fase 11: Cuenta global sincroniza su libreta cifrada en agentpey.com, a nombre de la wallet · `Vigente`
**Fecha:** 2026-12-04 · **Origen:** el usuario ("haz las dos", sobre la sincronía y que no se bloquee al cerrar Chrome; el 3-dic:
"que nosotros no tenemos sus claves, no las guardamos")

Entra en alcance la Fase 11 ([spec](fase-11-cuenta-global/SPEC.md)): `apps/web` guarda la libreta de Cuenta global ya cifrada
en el dispositivo, a nombre de la wallet de Stellar que firma el ingreso (SEP-53, el desafío de siempre), con un token de 30
días del que solo se guarda el hash. El servidor nunca recibe la frase, la llave ni la libreta en claro, y no hay contraseñas
en ella. Dos copias editadas a la vez se juntan en el cliente; el servidor solo rechaza una escritura sobre una revisión
vieja. **Alternativas descartadas:** ingreso con correo y contraseña (sería una clave más que AgentPey guarda); guardar la
libreta sin cifrar para poder mostrarla desde el servidor; una cuenta de Firebase u otro tercero.

### P-30 · Las tiendas de Vitrinee pueden nombrarse en el primer nivel (`<slug>-tienda.agentpey.com`) · `Vigente` — ajusta `C-142`
**Fecha:** 2026-12-22 · **Origen:** el usuario ("B", 22-dic: sacar AgentPey de Render y de Supabase sin pagar nada)

Detrás del túnel de Cloudflare, el certificado gratis cubre `agentpey.com` y `*.agentpey.com`, pero no
`*.vitrinee.agentpey.com`, que es de segundo nivel. Se elige que las tiendas pasen a `<slug>-tienda.agentpey.com`
(`agentcommerce-tienda.agentpey.com`, `bazar-cordillera-tienda.agentpey.com`, `mycokit-tienda.agentpey.com`,
`tapline-tienda.agentpey.com`). Es una variable, `VITRINEE_STORE_HOST_SUFFIX` (`-tienda.agentpey.com`); sin ella todo sigue como
antes (`<slug>.vitrinee.agentpey.com`), así que el código se puede mergear sin cambiar el servicio vivo. Con ella puesta
la forma original sigue resolviendo (enlaces y recibos viejos), pero el directorio, el portal, el catálogo de agentes, el MCP
y RealOps publican y aceptan la nueva. La regla sigue siendo estrecha: una etiqueta con forma de slug delante de un sufijo
fijo, el host entero comparado, nunca un prefijo ni una subcadena (se prueba el sufijo más largo primero). El receptor de
webhooks de la web y la página de respuesta del comercio (`/resolve/responder`) aceptan los dos formatos y nada más.
Los 74 registros viejos (46 sesiones de pago y 28 pedidos) guardan el host de antes y no se reescriben.
**Alternativas descartadas:** el certificado «Advanced Certificate Manager» de Cloudflare para `*.vitrinee.agentpey.com`
(US$10 al mes, y el usuario no paga); dominio propio para las tiendas (un registro y un cambio de DNS más, sin ventaja
sobre un subdominio de primer nivel).

