# VORTEX Android app: tests, then a signed .apk. Everything is built inside Docker,
# so the Jenkins machine needs nothing but Docker (no Android Studio, no SDK).
# Run from the mobile/ folder:
#   docker build --target test .                      -> runs the tests (fails the build if one fails)
#   docker build --target apk --output out \
#     --build-arg VERSION_CODE=7 \
#     --secret id=keystore,src=vortex-release.jks \
#     --secret id=keystore_password,env=KEYSTORE_PASSWORD .   -> out/vortex.apk

# ---- web part: the app's screens and logic, plus Capacitor
FROM node:24.22.2-trixie-slim AS web
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY capacitor.config.json ./
COPY www ./www
COPY tests ./tests
COPY scripts/copy-vendor.mjs ./scripts/
RUN npm run vendor   # bundles the pdf.js viewer into www/vendor (pinned in package.json)

# ---- tests (Jenkins "Test" stage)
FROM web AS test
RUN npm test

# ---- copy the screens into the Android project
FROM web AS synced
COPY android ./android
RUN npx cap sync android

# ---- Android SDK + JDK 21, then build and sign the .apk
FROM eclipse-temurin:21.0.12.1_1-jdk-noble AS android
ENV ANDROID_HOME=/opt/android-sdk
ARG CMDLINE_TOOLS=commandlinetools-linux-16111833_latest.zip
ARG CMDLINE_SHA1=e025545c62a8e64c7559119566a569fb1dec5f60
# Installing the SDK means accepting the Android SDK licence (https://developer.android.com/studio/terms),
# which the project owner has agreed to. --no-metrics stops the tool sending usage statistics to Google.
# build-tools 35.0.0 is the version Android Gradle Plugin 8.13 uses.
RUN apt-get update && apt-get install -y --no-install-recommends curl unzip && rm -rf /var/lib/apt/lists/* \
 && curl -fsSLo /tmp/tools.zip "https://dl.google.com/android/repository/${CMDLINE_TOOLS}" \
 && echo "${CMDLINE_SHA1}  /tmp/tools.zip" | sha1sum -c - \
 && unzip -q /tmp/tools.zip -d /tmp && mkdir -p "$ANDROID_HOME/cmdline-tools" \
 && mv /tmp/cmdline-tools "$ANDROID_HOME/cmdline-tools/latest" && rm /tmp/tools.zip \
 && "$ANDROID_HOME/cmdline-tools/latest/bin/android" --no-metrics --sdk="$ANDROID_HOME" \
      sdk install platforms/android-36 build-tools/35.0.0

WORKDIR /app
COPY --from=synced /app /app
COPY scripts/check-apk.sh /usr/local/bin/check-apk
ARG VERSION_CODE=1
# The signing key and its password come in as build secrets: they are never saved in the image.
RUN --mount=type=cache,target=/root/.gradle \
    --mount=type=secret,id=keystore,target=/run/secrets/keystore,required=true \
    --mount=type=secret,id=keystore_password,env=VORTEX_KEYSTORE_PASSWORD,required=true \
    cd android \
 && VERSION_CODE="$VERSION_CODE" VORTEX_KEYSTORE=/run/secrets/keystore ./gradlew --no-daemon -q assembleRelease \
 && cp app/build/outputs/apk/release/app-release.apk /vortex.apk \
 && check-apk /vortex.apk   # refuses risky permissions/settings (see scripts/check-apk.sh)

# ---- only the .apk, for `docker build --output`
FROM scratch AS apk
COPY --from=android /vortex.apk /vortex.apk
