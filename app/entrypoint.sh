#!/bin/sh
# Container Manager shows no output with the json-file driver, so start-up lines go to the log file too.
say() { echo "$(date "+%Y-%m-%d %H:%M:%S") $*" | tee -a /logs/converter.log; }
# Pick a VAAPI driver that really encodes on this machine, otherwise go software only.
if [ "$USE_VAAPI" = "true" ]; then
    WORKS=
    if [ -e /dev/dri/renderD128 ]; then
        for d in iHD i965; do
            if LIBVA_DRIVER_NAME=$d ffmpeg -v error -init_hw_device vaapi=va:/dev/dri/renderD128 -filter_hw_device va \
                -f lavfi -i testsrc2=s=1280x720:d=1 -vf format=nv12,hwupload,scale_vaapi=w=640:h=360 -c:v h264_vaapi -f null - 2>/tmp/va.$d; then
                export LIBVA_DRIVER_NAME=$d; WORKS=1; break
            fi
            say "VAAPI driver $d: $(tail -n 1 /tmp/va.$d)"
        done
    fi
    if [ -n "$WORKS" ]; then say "VAAPI: using $LIBVA_DRIVER_NAME"; else say "VAAPI does not work here, using software encoding"; export USE_VAAPI=false; fi
fi
echo "${CRON_INTERVAL:-0 3 * * *} run-converter" > /tmp/crontab
# Work through the backlog right after a start or a NAS reboot, then nightly. A lock keeps the two apart.
if [ "$RUN_ON_START" != "false" ]; then (sleep "${START_DELAY:-120}"; run-converter) & fi
exec supercronic -passthrough-logs /tmp/crontab
