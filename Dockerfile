# syntax=docker/dockerfile:1.7
FROM node:24.22.1-alpine@sha256:06d7adf3e0ef61a13f1d28682726366f97a15aa1888c934d3ecec86c33918b53 AS node

FROM golang:1.26.5-bookworm@sha256:53eeac89074db483fdf0ab3be1df32bf6e47562263d2d0d6baa7f26acb4957dd AS build
ENV GOMAXPROCS=2
WORKDIR /src
COPY go.mod go.sum ./
RUN --mount=type=cache,target=/go/pkg/mod go mod download
COPY api api
COPY scripts/openapi-bundle scripts/openapi-bundle
RUN --mount=type=cache,target=/go/pkg/mod --mount=type=cache,target=/root/.cache/go-build \
    mkdir -p internal/httpapi/generated .cache/generated \
    && go run ./scripts/openapi-bundle -input api/openapi.yaml -output .cache/generated/openapi.bundle.yaml \
    && for config in api/codegen/*.yaml; do \
      go run github.com/oapi-codegen/oapi-codegen/v2/cmd/oapi-codegen@v2.8.0 --config "$config" .cache/generated/openapi.bundle.yaml; \
    done
COPY cmd cmd
COPY internal internal
COPY migrations migrations
RUN --mount=type=cache,target=/go/pkg/mod --mount=type=cache,target=/root/.cache/go-build \
    CGO_ENABLED=0 go build -trimpath -ldflags='-s -w' -o /out/retrom ./cmd/retrom

# Build a minimal ffmpeg for runtime media normalization (e.g. Artemis legacy videos -> H.264/AAC MP4)
# without pulling full distro multimedia/GPU/LLVM dependency trees into the release image.
FROM alpine:3.24@sha256:f59abe656b692d901e184be3445e084786602108599d2a51d229c0f5a48c71bf AS ffmpeg-toolchain
RUN apk add --no-cache build-base curl pkgconf tar xz x264-dev zlib-dev \
    && if [ "$(uname -m)" = "x86_64" ]; then apk add --no-cache nasm; fi

FROM ffmpeg-toolchain AS ffmpeg-build
ARG FFMPEG_VERSION=8.1.2
ARG FFMPEG_SHA256=464beb5e7bf0c311e68b45ae2f04e9cc2af88851abb4082231742a74d97b524c
RUN --mount=type=cache,target=/var/cache/ffmpeg-src \
    mkdir -p /tmp/ffmpeg /out \
    && archive="/var/cache/ffmpeg-src/ffmpeg-${FFMPEG_VERSION}.tar.xz" \
    && if ! echo "${FFMPEG_SHA256}  ${archive}" | sha256sum -c - >/dev/null 2>&1; then \
         curl -fsSL "https://ffmpeg.org/releases/ffmpeg-${FFMPEG_VERSION}.tar.xz" -o "${archive}"; \
       fi \
    && echo "${FFMPEG_SHA256}  ${archive}" | sha256sum -c - \
    && tar -xJf "${archive}" -C /tmp/ffmpeg --strip-components=1 \
    && cd /tmp/ffmpeg \
    && ./configure \
        --prefix=/usr/local \
        --enable-gpl \
        --enable-libx264 \
        --enable-zlib \
        --disable-debug \
        --disable-doc \
        --disable-ffplay \
        --disable-network \
        --disable-autodetect \
        --disable-everything \
        --enable-protocol=file,pipe \
        --enable-indev=lavfi \
        --enable-demuxer=asf,avi,mpegps,mpegts,mpegvideo,m4v,ogg,mov,matroska,flv,wav,mp3,aac,flac,rawvideo,image2 \
        --enable-muxer=mp4,mov,matroska,webm,ogg,wav,asf,null \
        --enable-decoder=wmv1,wmv2,wmv3,vc1,msmpeg4v1,msmpeg4v2,msmpeg4v3,mpeg1video,mpeg2video,mpeg4,theora,vp3,vp6,vp6a,vp6f,vp8,vp9,h264,hevc,mjpeg,mjpegb,cinepak,indeo2,indeo3,indeo4,indeo5,svq1,svq3,huffyuv,ffvhuff,utvideo,bink,smacker,truemotion1,truemotion2,qtrle,msrle,rawvideo,wrapped_avframe,png,bmp,webp,gif,zlib,zmbv,lagarith,fraps,camtasia,tscc2 \
        --enable-decoder=wmav1,wmav2,wmapro,wmalossless,wmavoice,mp1,mp1float,mp2,mp2float,mp3,mp3float,mp3adu,mp3adufloat,mp3on4,mp3on4float,aac,aac_latm,ac3,eac3,vorbis,opus,flac,alac,binkaudio_dct,binkaudio_rdft,smackaud,'pcm_*','adpcm_*' \
        --enable-parser=mpegvideo,mpeg4video,mpegaudio,h264,hevc,vc1,vp3,vp8,vp9,aac,aac_latm,ac3,vorbis,opus,mjpeg,flac \
        --enable-encoder=libx264,aac,wmv2,wmav2,pcm_s16le,wrapped_avframe \
        --enable-filter=scale,format,aformat,aresample,null,anull,fps,setpts,asetpts,pad,crop,transpose,hflip,vflip,volume,color,anullsrc \
        --enable-bsf=aac_adtstoasc,h264_mp4toannexb,dump_extra,extract_extradata \
    && make -j"$(nproc)" ffmpeg ffprobe \
    && strip ffmpeg ffprobe \
    && install -m 0555 ffmpeg ffprobe /out/ \
    && rm -rf /tmp/ffmpeg

# Explicit BuildKit contexts runtime-tool and runtime-dependencies are mandatory. Providers are not in
# the image: the backend installs the manifest's pinned artifacts into the data volume at startup.
# Keep the first three runtime layers identical to web/Dockerfile so both images share them on disk.
FROM alpine:3.24@sha256:f59abe656b692d901e184be3445e084786602108599d2a51d229c0f5a48c71bf
RUN apk add --no-cache libgcc libstdc++
COPY --from=node --chmod=0555 /usr/local/bin/node /usr/local/bin/node
ARG IMAGE_INPUT_DIGEST
LABEL io.retrom.image-input-sha256=$IMAGE_INPUT_DIGEST
RUN apk add --no-cache x264-libs \
    && addgroup -g 1000 retrom \
    && adduser -D -H -u 1000 -G retrom retrom \
    && mkdir -p /var/lib/retrom && chown 1000:1000 /var/lib/retrom
COPY --from=ffmpeg-build --chmod=0555 /out/ffmpeg /usr/local/bin/ffmpeg
COPY --from=ffmpeg-build --chmod=0555 /out/ffprobe /usr/local/bin/ffprobe
COPY --from=build --chmod=0555 /out/retrom /usr/local/bin/retrom
# The Go backend downloads Provider artifacts over HTTPS and trusts only the system roots;
# take them from the pinned build stage rather than installing ca-certificates tooling.
COPY --from=build /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
COPY --from=runtime-tool / /opt/retrom/runtime-tool/
COPY --chmod=0444 data/runtime-inputs.json /opt/retrom/runtime-inputs.json
COPY --from=runtime-dependencies /auth/password-blocklists/ /opt/retrom/dependencies/auth/password-blocklists/
RUN chmod -R a=rX /opt/retrom/dependencies
COPY web/public/runtime-isolation/ /opt/retrom/web/public/runtime-isolation/
ENV RETROM_MODE=release \
    RETROM_HTTP_ADDR=0.0.0.0:8080 \
    RETROM_PUBLIC_ORIGIN=https://retrom.invalid \
    RETROM_DATA_DIR=/var/lib/retrom \
    RETROM_DEPENDENCY_ROOT=/opt/retrom/dependencies \
    RETROM_RUNTIME_ROOT=/opt/retrom/runtime-tool \
    RETROM_PROVIDER_INPUTS=/opt/retrom/runtime-inputs.json \
    RETROM_PROVIDER_ROOT=/var/lib/retrom/providers \
    RETROM_WEB_ROOT=/opt/retrom/web \
    RETROM_NODE=/usr/local/bin/node
USER 1000:1000
EXPOSE 8080
ENTRYPOINT ["/usr/local/bin/retrom"]
