# Alpine 3.25.1, pinned. HEIC lives in separate packages since libheif became plugin based.
FROM alpine:3.25.1@sha256:deacde40308b959536d03736c06b3d40e090189155a25fe244ec5c606cf9dc2e
RUN apk add --no-cache tzdata nodejs supercronic ffmpeg \
      imagemagick imagemagick-jpeg imagemagick-heic libheif libheif-libde265 \
      libva-intel-driver intel-media-driver
COPY app/package.json app/package-lock.json /app/
RUN apk add --no-cache --virtual .npm npm && cd /app && npm ci --omit=dev --ignore-scripts && apk del .npm && rm -rf /root/.npm
COPY app/ /app/
RUN chmod 755 /app/entrypoint.sh /app/run-converter /app/setup && ln -s /app/run-converter /app/setup /usr/local/bin/
WORKDIR /app
ENTRYPOINT ["/app/entrypoint.sh"]
