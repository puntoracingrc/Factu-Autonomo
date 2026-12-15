# ADR-0005: Fiabilidad de la nube y Google Drive

- Estado: aceptado
- Versión: 27
- Fecha: 2026-12-15

En V27, ADR-0004 V10 incorpora Word y Excel al buzón. Los originales privados
de V22 también admiten ODT, ODS y facturas XML/XSIG. Todos estos documentos
se ofrecen para descarga y revisión manual, sin ejecutar ni mostrar su
contenido en la web. El archivo conserva el límite de tamaño, el aislamiento
por empresa y la verificación de bytes y SHA-256. No cambia la custodia en Drive.

En V26, la captura móvil solicitada por el propietario usa el archivo privado de V22. El servidor verifica los bytes, su tamaño y su huella antes de confirmar la recepción. El buzón y la lectura posterior se rigen por ADR-0004 V9. Los importes se incorporan al gasto al guardar la revisión.

> Desde V12, la parte de sincronización genérica descrita históricamente en
> este ADR queda reemplazada por ADR-0010 y ADR-0011. Siguen vigentes sus
> contratos de dispositivos, copias JSON, Google Drive y durabilidad local.
> No existe rollback al escritor genérico del navegador. Desde V13, la
> durabilidad local de una cuenta bajo ADR-0011 es caché reconstruible o
> recuperación técnica de una respuesta ambigua: nunca confirma por sí sola
> una escritura operativa ni habilita un guardado offline. Desde V14, el
> registro y el límite de dispositivos se aíslan por empresa aunque varias
> empresas compartan propietario de facturación. Desde V15, las copias JSON de
> Drive se archivan y retienen en una subcarpeta estable por empresa. Desde
> V16, los planes con nube no limitan la cantidad de dispositivos; cada uno
> sigue registrado, revocable y ligado a una sesión verificada.

## Contexto

La aplicación conserva datos locales y sincroniza cambios por entidad con la
nube de la cuenta. De forma opcional, el usuario puede guardar copias JSON y
originales fiscales seleccionados expresamente en su propio Google Drive. Son
funciones distintas: la nube mantiene el estado operativo entre dispositivos y
Drive conserva archivos bajo custodia del usuario.

Los disparadores automáticos, el botón manual, el regreso a una pestaña y la
descarga completa pueden coincidir. También puede haber timeouts, cortes de red,
tokens caducados o respuestas aceptadas sin una lectura posterior del archivo.
Un estado visual «sincronizado» no es suficiente para confirmar durabilidad.

## Decisión

### Recuperar un navegador desde el servidor (V25)

Cuando falta la base de IndexedDB de una empresa ya vinculada, la persona
autenticada puede solicitar una nueva lectura de esa empresa. La app prepara
el histórico, los eventos de negocio, las facturas y el expediente fiscal en
memoria, con los controles de acceso, integridad y paginación de cada lectura.
Exige contenido confirmado y un cursor de negocio que cubra el último
recibido en ese navegador. Archiva el fragmento original por empresa con
lectura de verificación y prepara una nueva copia íntegra en IndexedDB.
Comprueba de nuevo sesión, empresa, fragmento y cola antes de cambiar la
referencia local. Toda operación pendiente, cambio concurrente o descarga
fallida conserva el bloqueo. La descarga no propaga el fragmento al servidor.

### Recepción ligera e indicador de recuperación (V24)

Corrección compatible del 2026-10-21: la precondición local reconoce también
la proyección persistida exacta, comparando todos sus campos antes de derivar
el modelo de lectura. Releer puede elevar un contador o añadir una señal de
integridad sin escribir; perder la caché de referencias no convierte esos
mismos bytes en una edición concurrente. No se elige por fecha ni se ignoran
campos: una diferencia real, otra clave de empresa o un estado indeterminado
siguen bloqueados. El borrado confirmado sigue recibiendo ambos outboxes con
CAS y readback, sin reenviar el comando ni adelantar el cursor.
Regresión: `central-invoice-authority/management-storage-roundtrip.test.ts`.

La solicitud del propietario del 2026-10-20 simplifica la coordinación del
cliente sin retirar permisos, CAS, idempotencia ni readback. Un fallo de acceso,
dispositivo, negocio, facturas o expediente fiscal se sigue por separado. Solo
una lectura autenticada y aplicada de su área retira su error; las lecturas
centrales de negocio/facturas también acreditan la recuperación del acceso y
dispositivo que esas APIs vuelven a validar. Exportar un ZIP, recibir una señal
Realtime o completar otra área no confirma facturas pendientes ni limpia colas.
Los resultados de una empresa anterior no actualizan el indicador de la actual.

Los registros simultáneos de un mismo dispositivo, empresa, token de sesión y
tipo de heartbeat comparten únicamente la petición en curso. No se cachea una
autorización terminada: la siguiente operación vuelve a validar en servidor.
Renovar el objeto User de la misma cuenta no repite por sí solo el registro.
Los errores de API conservan su mensaje/estado en lugar de ocultar un 401/429
como fallo genérico. La marca auxiliar final de última sincronización se hace
en segundo plano después de confirmar las lecturas obligatorias; no sustituye
la comprobación de dispositivo previa ni permite escrituras sin autorización.

El expediente fiscal se combina sobre la base vigente al regresar su lectura,
con el mismo merge monotónico, CAS y readback. Solo retira los pendientes
efectivamente confirmados; una lectura vacía sin pendientes no reescribe AppData.
Una lectura auxiliar lenta no bloquea el receptor de presupuestos y maestros.

Regresiones: `central-authority/sync-health.test.ts`,
`cloud/device-client.test.ts`, `central-realtime-reception.test.ts` y las
regresiones obligatorias de este ADR. No hay migración de datos ni esquema.

### Nube de la cuenta

1. Toda secuencia de subida, descarga, combinación o reemplazo usa una única
   operación exclusiva por cliente. Una segunda ejecución no empieza mientras
   la anterior siga activa.
2. El bloqueo se libera siempre con `finally`, incluso si falla autorización,
   construcción de cambios, red, Supabase, CAS, normalización o publicación en
   memoria.
3. Los cambios pendientes se conservan hasta que la escritura remota haya sido
   confirmada y el estado local haya incorporado el resultado. Un fallo nunca
   se presenta como sincronizado ni vacía silenciosamente la cola.
4. Antes de descargar se intenta subir la cola local. Si no se puede confirmar,
   la descarga no pisa esos cambios. La descarga completa sigue siendo una
   acción explícita del usuario.
5. Los cambios recibidos se normalizan y combinan mediante los contratos por
   entidad existentes. Integridad documental, tenant, expedientes fiscales y
   overlays monotónicos permanecen fail-closed.
6. **Reparar con la copia de la nube** es un reemplazo autoritativo separado de
   la sincronización ordinaria. Pausa inmediatamente las subidas automáticas,
   solicita primero una copia cifrada del estado local y no sube la cola local
   antes del pull completo.
7. La reparación solo publica el snapshot cloud en memoria y limpia el marcador
   pendiente después de que el almacenamiento local confirme escritura y
   readback exacto. Un fallo, una precondición obsoleta o un estado durable
   indeterminado conserva los datos anteriores y mantiene la nube en pausa.
8. Restaurar una copia JSON con sesión iniciada pausa la sincronización antes
   del commit local. El contenido restaurado no se sube automáticamente: el
   usuario debe revisarlo y elegir expresamente guardarlo en su cuenta.
9. Una divergencia determinista entre las cabezas fiscales local y remota es un
   estado terminal revisable, no un fallo transitorio. Conserva la cola y el
   marcador local, persiste únicamente su código saneado y detiene los
   reintentos automáticos de esa cuenta en ese navegador.
10. La UI identifica ese estado como `fiscal_workspace_diverged`, explica que
    ninguna de las dos cabezas fiscales ha sido sobrescrita y sustituye el
    reintento inútil por un acceso a la resolución en Cuenta. Un timeout,
    desconexión u otro fallo transitorio mantiene el reintento ordinario.
11. La única resolución disponible en V11 es conservar la nube mediante
    **Reparar con la copia de la nube**: solicita una copia cifrada local, hace
    pull completo sin push previo y solo limpia el conflicto después del commit
    durable y readback exacto. Conservar el dispositivo o combinar historiales
    requieren una transición fiscal versionada, CAS remoto, copias de ambas
    cabezas y confirmación explícita; no se simulan con un upsert forzado.
12. La observabilidad distingue profundidad de cola, cantidad y modo de subida,
    presencia de expediente fiscal, conteos por tipo de entidad y comparación
    de marcas temporales. Nunca incluye IDs, payloads ni contenido fiscal.
13. Una reparación fija la identidad y generación de autenticación que la
    inició. Cerrar sesión, cambiar de cuenta, renovar a otra sesión o desmontar
    el proveedor invalida la operación; se revalida después de la copia, tras
    cada lectura remota y justo antes del reemplazo durable. Una operación
    invalidada no reemplaza datos ni limpia cola o conflicto.
    El preflight de plan/dispositivo y las subidas o descargas ordinarias usan
    la misma generación y no publican ni limpian resultados de una sesión
    obsoleta.
14. El código de revisión se coordina entre pestañas del mismo navegador por un
    evento de almacenamiento filtrado por cuenta. La recepción del bloqueo
    corta también los timers de la otra pestaña e incrementa una generación que
    invalida operaciones anteriores incluso si el issue vuelve después a
    `null`. La retirada solo ocurre tras una reparación durable o un borrado
    explícito del dispositivo; antes de desbloquear, la otra pestaña exige un
    snapshot compartido sin cola, flag ni timestamp pendiente. La adopción es
    solo en memoria y vuelve a comparar tanto el estado durable como la
    referencia vigente y su último baseline durable en la pestaña; nunca
    reescribe el almacenamiento. Una edición concurrente o aún no persistida
    mantiene el conflicto en pausa.
15. Antes de ofrecer el reemplazo, la reparación hace una lectura completa y
    solo informativa de ambos estados. Muestra fecha y hora registradas,
    revisión del expediente fiscal y recuentos separados de clientes,
    documentos, gastos, maestros y Notificaciones. Fechas y cantidades son
    pistas para el usuario: nunca prueban equivalencia, deduplican, confirman
    relaciones ni autorizan por sí solas una reducción.
16. Toda categoría con menos elementos en la nube queda destacada y exige una
    aceptación explícita adicional; las reducciones documentales o fiscales se
    identifican como protegidas. Un snapshot que no se pueda clasificar de
    forma cerrada, una cuenta fiscal no verificable o un `ownerScope` distinto
    bloquean la reparación sin reemplazo.
17. La vista previa queda ligada a huellas exactas de negocio local y cloud y a
    las generaciones vigentes de sesión y revisión. Al confirmar se revalida el
    estado local durable, se solicita la copia cifrada y se vuelve a leer la
    nube completa. Si cualquiera de las dos huellas cambió, no se reemplaza,
    no se limpia cola ni conflicto y el usuario debe comparar de nuevo.
18. La descarga web acredita el JSON exacto y que el navegador recibió la
    solicitud, no que el sistema operativo terminara de escribirlo. La UI
    muestra el nombre `factu-autonomo-backup-antes-restaurar-…json` y aclara que
    debe buscarse en Descargas o en la carpeta configurada en el navegador.
19. El estado operativo de una incidencia y su archivo administrativo son
    transiciones distintas. Una acción genérica sin error, una cola vacía o la
    ausencia de un evento nuevo nunca confirman recuperación. Una subida solo
    confirma fallos transitorios de subida después de escritura remota,
    aplicación local y limpieza de cola; un ciclo completo puede confirmar
    fallos transitorios de pull. `fiscal_workspace_diverged` solo se confirma
    después de **Reparar con la copia de la nube** con commit durable, readback
    exacto y retirada real del bloqueo. La señal se liga a la cuenta autenticada
    capturada y al mismo dispositivo mediante el hash server-side de su token de
    nube; el token nunca se persiste ni se devuelve. Los eventos anteriores a
    V11, que no tienen esa huella, mantienen una compatibilidad acotada a la
    cuenta. La señal solo contiene un código cerrado; no incluye IDs de evento,
    documentos, payloads, identidad ni contenido fiscal. Admin conserva la
    fecha y el origen de esa confirmación y permite archivarla después sin
    borrar el historial.
20. Un `quota_exceeded` al recibir facturas centrales puede archivar copias
    técnicas de recuperación de las empresas accesibles en la sesión en el
    vault IndexedDB existente. Cada original se conserva íntegro, con empresa,
    clave de origen y SHA-256, y solo se libera de `localStorage` después del
    readback exacto y de comprobar que no cambió durante la copia. Nunca se
    retiran workspaces activos, colas, comandos ni datos de otras cuentas.
    Solo después de liberar espacio se reintenta una vez el mismo commit CAS;
    un cambio de empresa o precondición obsoleta bloquea el reintento. El cursor
    sigue avanzando únicamente después de confirmar el guardado de la página.
21. La representación de caché `factu-gzip-utf16-v1` conserva los mismos bytes
    gzip en caracteres UTF-16 de 15 bits en lugar de Base64. Reduce el tamaño de
    esa representación aproximadamente un 60%, no los datos de negocio. Se
    activa solo tras un rechazo de cuota que dejó intacto el original, se
    mantiene en los guardados posteriores y sigue exigiendo readback exacto,
    precondición y rollback seguro. JSON y gzip Base64 anteriores siguen siendo
    legibles; el nuevo formato exige una versión actualizada de la aplicación.
    Nunca se reducen colecciones, snapshots, PDF, colas ni evidencia fiscal
    para hacer caber la copia. Si tampoco cabe el formato compacto, el fallo
    sigue bloqueado y visible, sin adelantar cursores ni reemitir documentos.
22. V21 elimina el techo pequeño de `localStorage` para la recepción central:
    si el commit falla por cuota, conserva el snapshot completo en una base
    IndexedDB estable, separada de las cachés derivadas regenerables. Confirma
    transacción, JSON exacto, empresa y SHA-256 antes de publicar un puntero
    pequeño con CAS y readback en `localStorage`. Los guardados síncronos
    posteriores conservan solo un delta exacto contra esa base inmutable;
    nunca recortan documentos, snapshots, borradores ni pendientes. La carga
    asíncrona hidrata/verifica la base antes de normalizar, también en workers
    y tras un cambio de otra pestaña. Una base ausente o inválida no se convierte
    en un workspace vacío ni se reescribe como cuarentena. Cambiar empresa o
    editar durante la espera aborta el reemplazo. La autoridad sigue en
    PostgreSQL: IndexedDB solo es almacenamiento del cliente y no confirma
    escrituras centrales. El cursor sigue avanzando tras el commit verificado.

### Planes y dispositivos de nube

1. Gratis conserva los datos solo en el navegador actual y no crea registros
   de dispositivo cloud. Sus protecciones son la copia manual y, de forma
   opcional, Google Drive; ninguna de las dos convierte el JSON en estado vivo.
2. Pro, Pro+ y la prueba Pro admiten dispositivos activos sin límite de
   cantidad. El plan se resuelve desde el propietario de facturación de la
   empresa y se aplica en servidor; un navegador no puede atribuirse acceso a
   nube por información aportada por el cliente.
3. Cada navegador genera un token aleatorio local. El servidor solo conserva
   su SHA-256, nombre corto, tipo aproximado y marcas de actividad; no persiste
   IP, user-agent completo, NIF ni fingerprint de hardware.
4. Alta, listado y revocación pasan por API autenticada con email confirmado.
   La tabla es privada al servidor y cada fila se liga al `data_owner_id` de la
   empresa activa. Si se pierde un dispositivo, una sesión nueva puede listar
   solo los dispositivos de esa empresa y revocar el perdido para retirar su
   acceso.
5. Las APIs y tablas centrales exigen a la vez propietario, plan con nube y
   token de dispositivo activo. La comprobación se realiza en servidor para
   que un cliente manipulado no pueda saltarse el plan ni la revocación.
6. El alta se serializa por empresa en base de datos. Dos navegadores que
   registren el mismo token a la vez obtienen una única fila idempotente; la
   actividad de otra empresa queda aislada.
7. Un downgrade a un plan sin nube bloquea la sincronización de todos los
   dispositivos. Cambiar entre planes con nube no desactiva dispositivos por
   cantidad y todos siguen visibles para su revocación.
8. Un rechazo de plan, token o sesión se trata como fallo de sincronización:
   mantiene la cola local, no confirma estado remoto y permite reintentar tras
   recuperar la autorización.
9. «Cerrar y borrar este dispositivo» confirma primero la subida pendiente y
   revoca su plaza antes de cerrar una sesión con nube. Si cualquiera de esas
   operaciones falla, no borra los datos locales. En Gratis omite esas
   precondiciones remotas y elimina también el token local del navegador.
10. Cada operación cloud renueva una concesión exclusiva de 2 minutos entre el
    token del dispositivo y el `session_id` verificado de Supabase. Ambos se
    persisten solo como SHA-256 con dominios separados; no se guarda el
    identificador de sesión en claro, IP, user-agent completo ni fingerprint.
11. Las pestañas de una misma sesión comparten concesión. Una sesión distinta
    que reutilice el mismo token no obtiene acceso cloud mientras la concesión
    siga viva. El rechazo solo pausa la nube, conserva íntegra la cola local y
    se reintenta cuando la sesión propietaria cierre o venza el plazo.
12. El cierre de sesión ordinario intenta liberar su concesión antes de
    invalidar el JWT, sin revocar la plaza ni borrar el token del dispositivo.
    Si el navegador desaparece sin cerrar sesión, el vencimiento acotado evita
    un bloqueo permanente. El despliegue de esta exigencia usa primero una
    ventana de compatibilidad versionada y la cierra con una migración separada
    una vez que el cliente capaz de reclamar concesiones está en producción.
13. La sesión de acceso persiste con el almacenamiento y renovación del SDK
    Supabase, sin cambiar su clave existente ni prolongar la validez del JWT.
    Reabrir la PWA recupera la sesión con `getSession`; esto solo hidrata la UI,
    nunca sustituye la verificación de usuario, sesión, empresa y permisos en
    servidor. Un fallo de red al renovar o un `INITIAL_SESSION` vacío no se
    interpreta como cierre: se reintenta sin borrar credenciales ni datos,
    también al recuperar conexión o volver a primer plano. Un cierre real o
    revocación `SIGNED_OUT` invalida inmediatamente el estado de esta sesión.
    «Cerrar sesión» y «Cerrar y borrar este dispositivo» usan `scope: local`:
    no revocan sesiones de otros navegadores o equipos. Las pestañas que
    comparten la misma sesión sí reciben su cierre. Drive conserva su token
    temporal separado y no se vuelve persistente por este cambio.

### Copias en Google Drive

1. Drive es un archivo adicional bajo custodia del usuario, no una segunda base
   de datos ni una fuente de merge automático o de verdad fiscal.
2. El permiso permanece limitado a `drive.file`. OAuth exige callback propio,
   `state` vigente, cuenta confirmada y origen permitido. El token temporal no
   se persiste fuera de la sesión del navegador.
3. Solo se declara una copia válida cuando la app relee el archivo recién
   creado y su contenido coincide exactamente con el JSON exportado.
4. La copia manual, automática, la creada al volver de OAuth y el archivado de
   originales fiscales comparten una exclusión mutua. No pueden generar dos
   archivos simultáneos desde la misma sesión.
5. Un fallo automático no actualiza `lastBackupAt` ni la firma de éxito y
   programa un reintento. Un timeout o token caducado queda visible y permite
   reconectar.
6. La retención se ejecuta después de verificar la copia nueva, solo sobre
   archivos JSON creados por la app dentro de su carpeta y con su prefijo. Un
   fallo de limpieza no invalida la copia verificada.
7. Cada empresa usa una subcarpeta propia bajo `Factu - copias de seguridad`,
   ligada a su `ownerScope` mediante propiedades privadas de la app. El mismo
   alcance se marca también en cada JSON y se vuelve a comprobar antes de la
   retención. Las diez copias se calculan por empresa: una empresa nunca envía
   a la papelera copias de otra. Las copias antiguas de la carpeta general se
   conservan sin mover, reescribir ni incluir en la limpieza nueva.
8. Abrir/reabrir la aplicación, montar Cuenta o ejecutar una copia automática
   nunca inicia OAuth de Google. `prompt: ""` no es una renovación silenciosa:
   puede abrir el selector de cuenta. Recuperar Drive al arrancar solo consulta
   el permiso temporal ya vigente; sin él, las copias quedan pendientes y se
   muestra «Reconectar Drive», sin alterar la sesión Supabase ni la nube de
   Factu. Solo conectar/reconectar o guardar manualmente por acción del usuario
   puede solicitar un permiso nuevo. Si el token caduca entre el gate y el
   timer automático, la operación falla de forma visible y reintentable, sin
   abrir Google ni actualizar `lastBackupAt` o la firma de éxito. Con un token
   vigente se conserva el flujo automático, cifrado, aislamiento, exclusión
   mutua, readback exacto y retención anteriores.

### Guardado de los escáneres en Factu

1. Guardar una ficha de Notificaciones o un gasto escaneado persiste únicamente
   sus datos estructurados en Factu. Ninguno de los dos flujos consulta, conecta
   ni sube un original a Google Drive antes o después del commit.
2. El alta de Notificaciones construye la transición sobre el `AppData` vigente
   en el instante del clic. No reutiliza la precondición de identidad capturada
   antes del análisis ni compara de nuevo toda la cuenta contra una referencia
   antigua. Conserva owner scope, validación estructural, proyección privada,
   protección anti-vaciado, límites de almacenamiento y readback de la escritura.
3. Un estado durable indeterminado continúa bloqueando nuevas escrituras. Una
   escritura real fallida, cuota agotada, serialización inválida, storage no
   disponible o readback distinto nunca se convierte en éxito.
4. El gasto escaneado toma el estado vigente al guardar y no mantiene una espera
   asíncrona de Drive entre la revisión y el commit. El buzón solo se cierra
   después de confirmar la ficha en Factu.
5. En el escáner local, el PDF o imagen original vive únicamente en memoria durante el análisis y se
   descarta al terminar. La huella SHA-256 sigue impidiendo duplicar una ficha,
   pero volver a seleccionar un documento registrado no ofrece archivarlo.

### Archivo privado de originales de gastos (V22)

Decisión expresa del propietario el 2026-10-20: conservar el documento recibido
por email y permitir adjuntarlo al introducir o editar un gasto manualmente.
Esta excepción no reactiva Drive en los escáneres ni modifica Notificaciones.

1. Los bytes se guardan en `factu-expense-originals`, bucket privado exclusivo
   de servidor. `expense_original_files` mantiene vínculos inmutables por
   empresa y gasto, o por empresa y hash del adjunto del buzón. No contiene
   importes y no modifica la entidad financiera ni su CAS.
2. Toda lectura/subida exige sesión confirmada, miembro vigente de la empresa
   seleccionada, plan con nube, dispositivo autorizado, límites de frecuencia
   y respuestas privadas `no-store`. RLS y una política restrictiva impiden
   acceso directo desde Storage con roles anónimo o autenticado. No hay URLs
   públicas ni enlaces firmados compartibles.
3. Se admiten PDF, PNG/JPEG/WebP/GIF y Word/Excel, hasta 4 MiB, con extensión y
   firma binaria compatibles. Word/Excel se descargan, nunca se ejecutan o
   interpretan. Archivo content-addressed, sin `upsert`, con readback de tamaño,
   MIME y SHA-256 antes de confirmar; la descarga vuelve a verificar SHA-256.
4. El gasto manual se confirma primero. Si falla el archivo, la pantalla indica
   que el gasto está guardado y reintenta únicamente el adjunto sobre ese ID;
   no repite el alta. Seleccionar un archivo no lo introduce en `AppData`,
   IndexedDB, localStorage, snapshots, copias JSON ni outboxes.
5. Adjuntar un archivo distinto a un gasto que ya tiene original devuelve
   conflicto, nunca sustituye ni elimina el anterior. Borrar el gasto no borra
   automáticamente su archivo. Los archivos históricos de Drive no se mueven,
   reescriben ni se incorporan silenciosamente a este almacén. La exportación
   ZIP de Drive mantiene su contrato anterior.
6. La lista consulta estados por lotes, sin descargar archivos. El canal privado
   existente de ADR-0011 solo despierta esa consulta con `expense_originals`;
   no transmite binarios, importes, nombres o enlaces ni recarga formularios.
   No se añade un temporizador de polling por gasto.
7. El fingerprint del buzón conserva su formato histórico `sha256:<hex>`.
   Solo la clave de búsqueda del archivo se normaliza a los 64 dígitos hex;
   no se reescribe el buzón, el gasto ni su procedencia. Las pruebas cubren
   tanto la lectura de un archivo ya guardado como la recuperación antigua.

Regresiones: `expense-originals/*.test.ts`, contratos del buzón/Drive,
`auxiliary-wakeups.test.ts`, typecheck, lint y aceptación local sintética de
Storage/API, incluyendo separación entre empresas y descarga sin permisos.

### Paquete mensual para gestoría (V23)

Por solicitud expresa del propietario, el resumen fiscal permite descargar y
preparar el envío de un ZIP conjunto de uno a tres meses. Conserva los listados
PDF/CSV y las reglas fiscales anteriores, incluyendo los tramos internos de IRPF.
Cada mes agrupa las facturas emitidas (PDF desde su evidencia fiscal conservada)
y los originales de gastos en su formato real, verificados desde Factu o Drive.
Los gastos sin archivo quedan identificados en un índice, sin fabricar PDFs.
Un archivo conocido no recuperable, integridad pendiente, cambio de empresa o
límite de memoria bloquea el paquete completo. Solo las acciones explícitas
de exportación leen binarios; no hay almacenamiento local persistente ni nuevas
escrituras de negocio. Se reutilizan permisos de miembro, plan, dispositivo y
sesión de las APIs de originales; no se amplían permisos ni se cambia el esquema.
Gmail y mailto preparan un borrador y exigen adjuntar el ZIP; Compartir incluye
el archivo si el dispositivo lo admite. Nunca se afirma que ya se ha enviado.
El envío a clientes y las exportaciones específicas de cada listado conservan
su alcance anterior; los justificantes nunca se añaden a un envío al cliente.

Regresiones: `billing/advisor-package*.test.ts`, `expense-originals/client.test.ts`,
exportadores de facturas/gastos, resúmenes, ADR-0012 y contratos protegidos.

### Originales archivados anteriormente en Drive

1. Se retira la creación de nuevos originales de Notificaciones y Gastos desde
   los escáneres. La preferencia histórica de originales de gastos deja de
   mostrarse y no se consulta durante el guardado.
2. Los recibos `driveArchives` y `originalArchive` ya persistidos se conservan
   byte-semánticamente. El cambio no borra, mueve ni reescribe archivos del
   usuario y tampoco elimina los helpers de lectura verificada necesarios para
   abrir o exportar originales anteriores.
3. El detalle puede seguir abriendo un original histórico por su ID opaco. Una
   exportación relee y verifica política, carpeta, procedencia, MIME, tamaño y
   SHA-256 antes de incluirlo; un fallo bloquea el paquete completo.
4. Eliminar una ficha conserva Drive por omisión. Para un original histórico
   exclusivo, la elección separada de enviarlo a la papelera mantiene las
   comprobaciones de ID, política y SHA-256, usa `trashed: true`, relee el estado
   y restaura el archivo si falla después la eliminación local.
5. Las copias JSON manuales o automáticas de la cuenta en Drive siguen siendo
   una función independiente y no cambian por esta decisión.

## Consecuencias

- La aplicación evita carreras entre sincronización manual y automática.
- Las funciones expresamente locales que aún queden fuera de ADR-0011 pueden
  conservar su cola; una escritura operativa central no se presenta como
  guardada offline. El expediente auxiliar fiscal pendiente mantiene su
  contrato propio.
- Una reparación no puede sobrescribir la nube con el estado atascado que
  pretende sustituir ni declarar éxito antes del guardado local verificado.
- El panel Admin no obliga a interpretar una acción correcta como prueba de
  recuperación: primero muestra la confirmación técnica y después permite
  archivar el evento conservado.
- El usuario ve qué categorías aumentan o disminuyen y las fechas registradas
  antes de conservar la nube; una vista previa antigua no puede autorizar un
  snapshot distinto, aunque sus recuentos coincidan.
- Una restauración histórica queda local hasta una decisión explícita, evitando
  que un temporizador anterior la publique como estado vigente de la cuenta.
- Una divergencia fiscal no genera reintentos periódicos ni aparenta ser un
  error reparable con el mismo botón; ambos historiales quedan intactos hasta
  una resolución explícita y verificable.
- Cerrar sesión o cambiar de cuenta durante una reparación no puede publicar el
  snapshot de la sesión anterior, y una segunda pestaña no puede continuar
  reintentando un conflicto ya detectado en el mismo navegador.
- Gratis no depende de la nube de Factu y los planes con nube admiten todos los
  dispositivos registrados; las policies siguen exigiendo plan, token activo y
  sesión verificada.
- Perder un dispositivo no bloquea la cuenta: el usuario puede revocarlo desde
  una sesión nueva para retirar su acceso.
- Copiar el token local no permite sincronizar simultáneamente desde otra
  sesión; las pestañas normales comparten token y un cierre
  inesperado solo retiene la concesión durante un máximo de 2 minutos.
- Drive no puede mostrar una copia como válida basándose únicamente en la
  aceptación de la subida.
- Dos empresas conectadas al mismo Google Drive conservan carpetas y retención
  independientes; adoptar el nuevo esquema no mueve ni elimina las copias
  anteriores de la carpeta general.
- Guardar desde los escáneres no espera a Drive ni vuelve a comparar toda la
  cuenta contra una referencia capturada antes del análisis.
- Factu conserva la ficha o el gasto estructurado, pero no el original; los
  archivos archivados en Drive antes de V5 permanecen bajo custodia del usuario.
- Borrar una ficha y retirar su original son decisiones independientes; la
  segunda es reversible desde la papelera de Drive y nunca afecta a archivos
  ajenos o compartidos.
- Ningún mecanismo puede prometer disponibilidad absoluta de proveedores
  externos, pero los fallos quedan acotados, observables y reintentables.

## Regresiones obligatorias

Los cambios en nube, AppStore, almacenamiento, Supabase, Drive, OAuth o copias
deben superar:

- `src/lib/cloud-drive-sync-reliability-contract.test.ts`
- `src/lib/supabase/persistent-session.test.ts`
- `src/lib/supabase/persistent-session-sdk.test.ts`
- `src/lib/app-data-durability.test.ts`
- `src/lib/indexed-app-data-storage.test.ts`
- `src/lib/fiscal-notifications/structured-review-save-command.v1.test.ts`
- `src/components/fiscal-notifications/FiscalNotificationIntakeView.test.tsx`
- `src/lib/cloud/sync-errors.test.ts`
- `src/lib/cloud/sync-queue.test.ts`
- `src/lib/cloud/legacy-sync-retirement.test.ts`
- `src/lib/cloud/devices.test.ts`
- `src/lib/cloud/device-client.test.ts`
- `src/lib/cloud/device-token.test.ts`
- `src/lib/cloud/device-policy-contract.test.ts`
- `src/lib/billing/server-auth.test.ts`
- `src/app/api/cloud/devices/session/route.test.ts`
- `src/lib/supabase-rls-table-audit.test.ts`
- `src/lib/google-drive/operation.test.ts`
- `src/lib/google-drive/backup.test.ts`
- `src/lib/google-drive/fiscal-notification-original-archive.v1.test.ts`
- `src/lib/google-drive/fiscal-notification-original-delete.v1.test.ts`
- `src/lib/google-drive/expense-original-archive.v1.test.ts`
- `src/lib/google-drive/expense-original-download.v1.test.ts`
- `src/lib/google-drive/expense-original-archive-client.test.ts`
- `src/lib/expense-original-archive-persistence.test.ts`
- `src/app/api/expense-inbox/[id]/original/route.test.ts`
- `src/lib/fiscal-notifications/drive-original-archive.v1.test.ts`
- `src/lib/fiscal-notifications/drive-original-archive-command.v1.test.ts`

Una auditoría o refactor no puede retirar estas garantías sin una nueva decisión
de producto versionada.
