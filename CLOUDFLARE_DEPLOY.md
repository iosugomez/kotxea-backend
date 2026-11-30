# Migración de Kotxea a Cloudflare

Esta guía corresponde a la rama `feat/cloudflare-migration`. La aplicación actual de GitHub Pages y la API de Render siguen siendo las de producción hasta que se decida lo contrario. **No configures el proyecto de prueba para escribir en `main` si no quieres modificar los datos reales. No fusiones esta rama en `main` mientras GitHub Pages siga siendo la web activa:** el frontend de esta rama espera que la API `/api` la sirva Pages Functions.

La rama está preparada localmente. Para que Cloudflare pueda verla mediante la integración de GitHub, primero publícala con `git push -u origin feat/cloudflare-migration`. Eso publica la rama, pero no modifica `main` ni despliega la web actual.

## Arquitectura

- Cloudflare Pages sirve `index.html`, la PWA y los iconos.
- Pages Functions implementa la API en `functions/api/[[path]].js`, bajo el mismo dominio que la web.
- GitHub sigue siendo el almacenamiento y el historial de respaldos. Cada escritura de la aplicación crea un commit que incluye `datos/datos.json`, `datos/viajes.csv` y `datos/dinero.csv`.
- El backend llama a GitHub con `GITHUB_TOKEN`; el secreto nunca se entrega al navegador.
- `USR_TOKEN` mantiene la autenticación de las operaciones de escritura de la aplicación.
- Cloudflare Access se configura manualmente por el propietario. Al proteger el dominio de Pages, también se cubren las rutas `/api/*` del mismo host. Protege igualmente el dominio `pages.dev` o cualquier dominio propio que se vaya a usar.

**Access no protege el repositorio de GitHub.** Si el repositorio es público, los archivos de `datos/` y su historial también son públicos aunque la web esté detrás de Access. Además, el antiguo endpoint de Render seguirá siendo un acceso alternativo mientras siga activo; al terminar el cambio habrá que desactivarlo o protegerlo aparte.

## 1. Preparar GitHub

Para una primera prueba, lo más seguro es usar un repositorio de pruebas con una copia de los datos. Si decides usar este repositorio, configura `GITHUB_BRANCH` con una rama de prueba: **no uses `main` durante las pruebas de escritura**.

Crea un token de GitHub con permisos de contenido de repositorio **Read and write** para el repositorio seleccionado. Se usa desde Pages Functions y no debe guardarse en el código, en `index.html` ni en Git.

## 2. Crear el proyecto de Pages

1. En Cloudflare, abre **Workers & Pages → Create application → Pages → Connect to Git**.
2. Conecta `iosugomez/kotxea-backend` y selecciona `feat/cloudflare-migration` como rama de producción del proyecto de prueba.
3. Configura:
   - **Root directory:** `/` (raíz del repositorio).
   - **Build command:** vacío, porque el sitio no tiene proceso de build.
   - **Build output directory:** `.`.
4. Inicia el despliegue. `_routes.json` limita Pages Functions a `/api/*`; los recursos estáticos no pasan por la Function.

No conectes todavía un dominio de producción ni cambies el enlace de la PWA instalada.

## 3. Configurar Cloudflare Access manualmente

Access no se configura desde el código de esta rama. En Zero Trust, crea una política que permita únicamente a las personas autorizadas, por ejemplo mediante códigos de acceso enviados por correo.

- Cubre el hostname completo del proyecto de Pages. Las peticiones a `/api/*` usan el mismo hostname.
- Añade también el hostname `NOMBRE.pages.dev` si se va a poder acceder por esa dirección.
- Si añades un dominio propio, crea también una aplicación/política Access para ese hostname.
- Revisa las URLs de preview y no las dejes públicas si contienen datos de producción.

Prueba una ventana privada sin sesión: debe pedir autenticación antes de mostrar la página o responder a la API.

Hazlo antes de añadir credenciales de GitHub al proyecto o probar con datos reales.

## 4. Configurar las variables y secretos

En el proyecto de Pages, abre **Settings → Variables and Secrets** y añade los valores tanto para **Preview** como para **Production**, según corresponda:

| Nombre | Tipo | Valor |
|---|---|---|
| `GITHUB_TOKEN` | Secret | Token con permiso de contenido de repositorio Read and write |
| `USR_TOKEN` | Secret | La clave de aplicación actual, o una nueva elegida por ti |
| `GITHUB_REPOSITORY` | Variable | `usuario/repositorio`; por defecto, `iosugomez/kotxea-backend` |
| `GITHUB_BRANCH` | Variable | Rama cuyos datos debe leer y actualizar; `main` solo al hacer el cambio real |

Después de cambiar valores, vuelve a desplegar el proyecto. No compartas los secretos en el chat ni los pongas en un archivo del repositorio.

## 5. Validación antes de cambiar producción

1. Comprueba que la página carga los recursos y que `GET /api/datos` devuelve la lista.
2. Sin iniciar sesión en Access, confirma que la web y la API están bloqueadas.
3. Inicia sesión, introduce `USR_TOKEN` y comprueba que se valida.
4. Con datos de prueba, añade, edita, borra y guarda registros. Comprueba que un único commit incluye el JSON y ambos CSV en la rama configurada.
5. Prueba recarga, funcionamiento sin conexión y la instalación de la PWA.
6. Si se usa el dominio `pages.dev` y uno propio, prueba Access en ambos.

Las pruebas locales disponibles son `node --test tests/cloudflare_api.test.mjs` y `python -m pytest tests/`.

Las escrituras de Pages generan commits en la rama de datos configurada. Si Pages despliega automáticamente cada commit de esa rama, los commits de datos también pueden provocar despliegues; revisa **Build watch paths** en Pages para ignorar cambios que solo afecten a `datos/`, si está disponible para el proyecto.

## 6. Cambio y vuelta atrás

Cuando la prueba esté aprobada, el cambio real requiere configurar los secretos de producción para el repositorio y `main`, configurar Access para el hostname definitivo y decidir cuándo se comparte la nueva URL. Antes del corte, sincroniza las operaciones pendientes en móviles y evita que la gente siga editando simultáneamente desde la app antigua: el almacenamiento local de la antigua URL no se comparte con el nuevo dominio.

Render y GitHub Pages deben mantenerse disponibles hasta confirmar que la migración funciona. Después, desactiva o protege la API antigua de Render para que no se pueda saltar Access usando su URL directa. Si los datos deben ser privados, verifica también que el repositorio de GitHub sea privado. Esta rama no realiza el cambio de DNS, no publica la aplicación y no desactiva los servicios actuales.
