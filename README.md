# Reproductor IPTV

Reproductor de listas M3U para Windows y Mac. Pegas el enlace de tu lista una vez, se descarga y queda guardada en el equipo: las siguientes veces se abre al momento, sin volver a descargarla.

La aplicación no incluye canales ni listas. Usa solo listas a las que tengas derecho a acceder.

## Descargar

En la página de **Releases** del repositorio:

| Sistema | Archivo |
|---|---|
| Windows de 64 bits, con instalador | `ReproductorIPTV-Instalador-x.y.z.exe` |
| Windows de 64 bits, sin instalar | `ReproductorIPTV-Portable-x.y.z.exe` |
| Mac con chip Apple (M1 o posterior) | `ReproductorIPTV-Mac-arm64-x.y.z.dmg` |
| Mac con procesador Intel | `ReproductorIPTV-Mac-x64-x.y.z.dmg` |

Los programas no están firmados, así que el sistema avisa la primera vez:

- **Windows:** pulsa «Más información» y «Ejecutar de todas formas».
- **Mac:** arrastra la app a Aplicaciones e intenta abrirla. Después ve a Ajustes del Sistema > Privacidad y seguridad y pulsa «Abrir igualmente».

## Qué hace

- Búsqueda, grupos y favoritos, también con listas de más de 100.000 canales.
- Canales HLS y MPEG-TS, y películas en MP4, MKV y AVI.
- Sonido Dolby (AC3 y E-AC3), DTS y MP2 en canales MPEG-TS y películas: se convierte al vuelo sin tocar la imagen.
- Reconexión automática si se corta un canal.
- Margen de carga de unos segundos en los directos MPEG-TS, para aguantar los baches de la conexión.
- Panel con la resolución, los fotogramas, el códec, los bits por segundo y los cortes.
- Selección de audio y subtítulos en los canales HLS que los ofrezcan.
- Botón para abrir el canal en VLC, si está instalado, para otros formatos no admitidos.

## Atajos

| Acción | Tecla o ratón |
|---|---|
| Pausar o seguir | Espacio o clic en el vídeo |
| Pantalla completa | F o doble clic |
| Silenciar | M |
| Información del vídeo | I |
| Volumen | Rueda del ratón, o ↑ ↓ en pantalla completa |
| Avanzar o retroceder 10 segundos | → ← |
| Cambiar de canal | RePág y AvPág |
| Buscar | Ctrl + F |

## Privacidad

La lista y su enlace se guardan sin cifrar en la carpeta de datos de la aplicación de tu usuario. Si el enlace incluye usuario y contraseña, no lo compartas ni lo pegues en una incidencia.

## Desarrollo

Requiere Node.js 20 o posterior.

```bash
npm install
npm start
npm test
npm run build
```

`npm run build` genera los paquetes de Windows y Mac en `dist/` y necesita un Mac. Para uno solo, usa `npm run build:win` o `npm run build:mac`.

## FFmpeg

La aplicación incluye una versión mínima de [FFmpeg](https://ffmpeg.org) 9.1 como programa independiente, bajo la licencia [LGPL 2.1 o posterior](vendor/ffmpeg/COPYING.LGPLv2.1) y sin componentes GPL. FFmpeg no está modificado. Su código fuente está en https://ffmpeg.org/releases/ffmpeg-9.1.tar.xz y se compila con [scripts/build-ffmpeg.sh](scripts/build-ffmpeg.sh), que contiene la configuración exacta:

```bash
ZIG=ruta/a/zig scripts/build-ffmpeg.sh carpeta-de-trabajo
```
