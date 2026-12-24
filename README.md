# AGENDA

Aplicación web progresiva (PWA) de uso personal. El sitio se publica como contenido estático mediante GitHub Pages. Los datos de los módulos se guardan primero en el navegador; la sincronización en la nube es manual y requiere autenticación y conexión a Internet.

## Módulos implementados

- **Calendario y actividades:** calendario mensual, actividades con hora inicial/final, recurrencias con fecha límite, finalización, confirmación de borrado y excepciones por ocurrencia.
- **Diario:** notas escritas locales y notas de voz con audio/transcripción cuando el navegador lo admite. La transcripción local depende de la disponibilidad de `SpeechRecognition.processLocally` y paquetes de idioma del navegador.
- **Finanzas:** movimientos, deudas, abonos como registros separados, saldos, ahorros, presupuestos, reportes y una pestaña para la tarjeta de crédito terminación 4852. Registra pagos domiciliados y depósitos, limita los cargos al crédito de $2,000 y conserva estos movimientos en IndexedDB, respaldos JSON y sincronización financiera. La pestaña de Recordatorios de pago fue retirada de la navegación; el tipo de registro y su soporte de almacenamiento/respaldo permanecen por compatibilidad con datos existentes. Los abonos huérfanos se pueden asociar o eliminar individualmente y la eliminación queda marcada para sincronización.
- **Contactos:** agenda propia en IndexedDB; no importa ni modifica la agenda nativa del teléfono.
- **Bóveda:** IndexedDB y Web Crypto (AES-GCM, PBKDF2-SHA-256); el PIN no se guarda en texto plano.
- **Imágenes:** incorporación manual mediante “Elegir fotos”; originales y miniaturas en IndexedDB, búsqueda por nombre, favoritas, paginación de 60, visor, zoom y eliminación individual.
- **Juegos:** Tetris, Space Invaders y Pong con recursos locales, sin anuncios ni cuenta.
- **Configuración:** idioma, tema y respaldo/restauración local.

## Almacenamiento y respaldo local

Cada módulo conserva su mecanismo local: SQLite en el navegador para calendario/actividades/notas escritas; IndexedDB independiente para Finanzas, Contactos, Bóveda, Diario de voz e Imágenes; `localStorage` para preferencias y la sesión de sincronización.

En **Configuración → Respaldo y restauración** se crea un archivo ZIP local cifrado con AES-256-GCM y derivación PBKDF2-SHA-256. Incluye las bases y almacenes compatibles, originales y miniaturas de fotos, preferencias y datos de voz si existen. Restaurar ofrece reemplazo completo o incorporación y genera una copia de seguridad previa. No es sincronización. El archivo ZIP usa formato clásico, no ZIP64; no se ha certificado para respaldos mayores de 4 GB ni para bibliotecas de 100,000 imágenes. El navegador también impone límites de memoria/cuota.

## Sincronización manual

La sincronización está implementada mediante **Supabase Auth y tablas protegidas por RLS**, con un **Cloudflare Worker** que valida la sesión, proxifica las rutas de Supabase y sirve objetos de un bucket R2 privado. GitHub Pages no contiene claves privadas de Supabase/R2; la clave publicable del proyecto no es una clave de servicio. El bucket no es público.

Se inicia al pulsar **Sincronizar ahora** (o **Sincronizar solo Finanzas**) en cada dispositivo. Incluye la base SQLite de Calendario/Diario, Finanzas, Contactos, Expediente médico, Bóveda cifrada, Diario de voz, preferencias e Imágenes. El Expediente médico sincroniza registros y referencias de archivos privados; requiere aplicar la migración `20261224112000_add_health_module_to_manual_sync.sql` en Supabase para habilitar el módulo en la validación del servidor. Los archivos de Imágenes se transmiten por separado a R2 con verificación SHA-256. En Finanzas, cada dispositivo guarda la huella de la última copia común: si solo cambió la nube, al sincronizar se incorporan los cambios remotos; si solo cambió el dispositivo, se envían; si cambiaron ambos, pide confirmación y conserva el conflicto si se cancela. No es sincronización en segundo plano: para que el PC reciba cambios, hay que abrir Agenda y pulsar sincronizar también en el PC.

**Migración del Expediente médico:** antes de sincronizar Salud, aplica `supabase/migrations/20261224112000_add_health_module_to_manual_sync.sql` en el SQL Editor del proyecto Supabase (o mediante `supabase db push`). GitHub Pages publica el frontend, pero no ejecuta migraciones SQL. Esta migración habilita `health` en la validación y conserva las filas existentes.

La sesión de Supabase se conserva en `localStorage` para renovar acceso en el dispositivo. Esto facilita el acceso persistente, pero no equivale a una cookie `HttpOnly`; protege el dispositivo y evita extensiones/scripts de origen no confiables. La contraseña no se escribe en el repositorio.

Debajo del estado de dispositivos se muestran accesos a las páginas oficiales de uso/facturación de Supabase, Cloudflare y GitHub. Los cargos reales requieren iniciar sesión en cada proveedor; no se guardan tokens administrativos en la PWA ni se presentan estimaciones como facturación.

**Los respaldos y la sincronización son dos funciones distintas:** el respaldo cifrado es un archivo portable que el usuario mueve manualmente; la sincronización manual utiliza Supabase y R2.

## Capacidad y límites conocidos

- La galería consulta páginas de 60 y no mantiene todas las imágenes originales en memoria. La base tiene índices por fecha, favoritos y nombre. La búsqueda aproximada actual examina metadatos locales y ordena los resultados en memoria; todavía no es una consulta de texto paginada con índice invertido.
- **100,000 fotografías es una meta de diseño no validada.** No se ejecutó una prueba con 100,000 originales en Chrome Android, ni se dispone de mediciones de memoria, cuota o tiempos para ese volumen. El almacenamiento disponible depende del navegador y del dispositivo; no se garantiza capacidad ilimitada.
- El respaldo ZIP clásico y su lector en memoria tienen límites adicionales, aunque la galería local pueda contener más registros.
- Las notificaciones locales requieren permisos y que el navegador/PWA ejecute la comprobación; no se garantiza la entrega con la aplicación cerrada o suspendida.
- No hay un módulo **Call Center** en el repositorio. Antes de construirlo hacen falta especificaciones del proveedor/modelo de IA, credenciales y dónde configurarlas, flujo de texto/voz, límites de visitante, política de duración, moderación/abuso y tratamiento/retención de datos. No se debe inventar un servicio ni poner secretos en el frontend.

## Arquitectura del repositorio

- `index.html`, `app.js`, `finance.js`, `contacts.js`, `vault.js`, `photo-library.js`, `backup.js`, `cloud-sync.js` y scripts relacionados: módulos de la PWA.
- `supabase/migrations/`: esquema y políticas de sincronización.
- `cloudflare/agenda-sync/worker.js`: gateway de autenticación, Supabase y objetos privados en R2.
- `.github/workflows/pages.yml`: publicación de GitHub Pages al actualizar `main` o `github-pages-deploy`.
- `server/`: servidor Node heredado para desarrollo/compatibilidad. No es el despliegue de producción de GitHub Pages y no debe desplegarse en Railway.

## Desarrollo local

Para servir los archivos estáticos, utiliza cualquier servidor local disponible y abre `index.html` desde `localhost`. Para el servidor heredado, el paquete raíz declara `npm start`; no forma parte del flujo de GitHub Pages. Las APIs de cámara/micrófono y almacenamiento persistente dependen de HTTPS o localhost.

## Publicación

La publicación de la aplicación es exclusivamente mediante el workflow de GitHub Pages. El Worker de sincronización se despliega por su configuración de Cloudflare Workers Builds desde la rama conectada; ese servicio no sustituye GitHub Pages ni Railway.
