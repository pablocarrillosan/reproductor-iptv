#!/bin/bash
# Compila el FFmpeg mínimo que usa la aplicación (LGPL, sin componentes GPL)
# para Windows x64, Mac arm64 y Mac x64. Se ejecuta en un Mac con Xcode.
#
#   scripts/build-ffmpeg.sh CARPETA_DE_TRABAJO
#
# Necesita Zig para el binario de Windows: ZIG="ruta/a/zig" (por defecto, zig).
set -euo pipefail

VERSION=9.1
SHA256=1a4d394ae63d190a526cd052eb4415c156b5c5e2df37efab41a7de0b8fde2433
ROOT=$(cd "$(dirname "$0")/.." && pwd)
WORK=${1:?Indica una carpeta de trabajo}
ZIG=${ZIG:-zig}
mkdir -p "$WORK"
WORK=$(cd "$WORK" && pwd)
SOURCE="$WORK/ffmpeg-$VERSION"

if [ ! -d "$SOURCE" ]; then
  curl -fsSL "https://ffmpeg.org/releases/ffmpeg-$VERSION.tar.xz" -o "$WORK/ffmpeg.tar.xz"
  echo "$SHA256  $WORK/ffmpeg.tar.xz" | shasum -a 256 -c -
  tar -xf "$WORK/ffmpeg.tar.xz" -C "$WORK"
fi

COMMON=(
  --disable-everything --disable-autodetect --disable-doc --disable-debug
  --disable-ffplay --disable-ffprobe --disable-avdevice --disable-x86asm
  --enable-small --enable-static --disable-shared
  --enable-protocol=http,https,tcp,tls,pipe,file
  --enable-demuxer=mpegts,matroska,mov,avi
  --enable-muxer=mpegts,mp4
  --enable-parser=h264,hevc,ac3,aac,aac_latm,mpegaudio,mpeg4video,mpegvideo,dca,mlp,vc1
  --enable-bsf=h264_mp4toannexb,hevc_mp4toannexb,aac_adtstoasc,extract_extradata
  --enable-decoder=ac3,eac3,mp2,mp3,aac,aac_latm,dca,truehd,mlp,flac,opus,vorbis,pcm_s16le
  --enable-decoder=h264,hevc,mpeg4,msmpeg4v2,msmpeg4v3,mpeg1video,mpeg2video,vc1,wmv3
  --enable-encoder=aac
  --enable-filter=scale,format,aformat,aresample,null,anull
)

build() {
  local name=$1 binary=$2
  shift 2
  mkdir -p "$WORK/$name"
  cd "$WORK/$name"
  "$SOURCE/configure" "${COMMON[@]}" "$@" > configure.log 2>&1 || { tail -20 configure.log ffbuild/config.log; return 1; }
  make -j4 "$binary" > make.log 2>&1 || { grep -m5 -iE 'error' make.log; return 1; }
  mkdir -p "$ROOT/vendor/ffmpeg/$name"
  cp "$binary" "$ROOT/vendor/ffmpeg/$name/"
}

MAC=(--enable-securetransport --enable-videotoolbox --enable-encoder=h264_videotoolbox)
build mac-arm64 ffmpeg "${MAC[@]}" --arch=arm64 --cc="clang -arch arm64 -mmacosx-version-min=12.0" &
A=$!
build mac-x64 ffmpeg "${MAC[@]}" --arch=x86_64 --enable-cross-compile --target-os=darwin \
  --cc="clang -arch x86_64 -mmacosx-version-min=12.0" &
B=$!

# El enlazador de Zig no conoce una opción que FFmpeg añade para Windows; el
# ejecutable ya sale reubicable sin ella.
for tool in cc c++; do
  cat > "$WORK/zig-$tool" <<EOF
#!/bin/bash
args=()
for arg in "\$@"; do
  case "\$arg" in *--pic-executable*) ;; *) args+=("\$arg") ;; esac
done
exec "$ZIG" $tool -target x86_64-windows-gnu "\${args[@]}"
EOF
  chmod +x "$WORK/zig-$tool"
done
build win-x64 ffmpeg.exe --enable-schannel --enable-mediafoundation --enable-encoder=h264_mf \
  --arch=x86_64 --enable-cross-compile --target-os=mingw32 \
  --cc="$WORK/zig-cc" --cxx="$WORK/zig-c++" \
  --ar="$ZIG ar" --ranlib="$ZIG ranlib" --windres="$ZIG rc" --disable-stripping --extra-ldflags=-s &
C=$!
STATUS=0
for job in $A $B $C; do wait "$job" || STATUS=1; done
cp "$SOURCE/COPYING.LGPLv2.1" "$ROOT/vendor/ffmpeg/"
ls -lh "$ROOT"/vendor/ffmpeg/*/
exit $STATUS
