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
- Canales HLS y MPEG-TS, y películas en MP4 y otros formatos que admita Chromium.
- Reconexión automática si se corta un canal.
- Selección de audio y subtítulos en los canales HLS que los ofrezcan.
- Botón para abrir el canal en VLC, si está instalado, para formatos no admitidos como el audio AC3.

## Atajos

| Acción | Tecla o ratón |
|---|---|
| Pausar o seguir | Espacio o clic en el vídeo |
| Pantalla completa | F o doble clic |
| Silenciar | M |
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
