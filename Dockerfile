# HDD production image: Node (for the Express server + Vite build) plus
# the toolchains for every language the Gym/samples runner supports
# (languageRunners.js) - JDK+kotlinc for Kotlin, the same JDK's javac for
# Java, python3 for Python, g++ for C++ - compiling/running submissions
# directly instead of depending on a third-party execution API.
FROM node:22-slim AS build

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build

FROM node:22-slim

# OpenJDK 17 (the newest LTS available in Debian bookworm's default repos -
# 21 isn't packaged there; fully supports Kotlin 2.0.21) covers both Kotlin
# (via kotlinc below) and Java (javac/java are already part of the JDK).
# python3 and g++ are Debian's standard CPython/GCC packages - no separate
# download step needed, unlike Kotlin's compiler which isn't in apt at all.
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        openjdk-17-jdk-headless curl unzip ca-certificates python3 g++ \
    && rm -rf /var/lib/apt/lists/*

ENV KOTLIN_VERSION=2.0.21
RUN curl -sL -o /tmp/kotlin-compiler.zip \
        "https://github.com/JetBrains/kotlin/releases/download/v${KOTLIN_VERSION}/kotlin-compiler-${KOTLIN_VERSION}.zip" \
    && unzip -q /tmp/kotlin-compiler.zip -d /opt \
    && rm /tmp/kotlin-compiler.zip
ENV PATH="/opt/kotlinc/bin:${PATH}"

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY --from=build /app/dist ./dist
COPY server.js judge0.js localKotlinRunner.js languageRunners.js outputNormalize.js kotlinLibrary.js cfStatementParser.js gymRunner.js ./

# gymData/ (the Gym feature's real NEERC test data) is NOT committed to git -
# it's a few hundred MB of static binary data that was making the repo's
# .git grow by ~200-400MB per contest-year batch, which only costs local
# clones (confirmed: Railway's own build process never materializes a real
# .git directory at all, so this never actually cost anything at deploy
# time - see docs/gym-test-data-storage-research.md). Instead it's
# published as a GitHub Release asset and fetched here at build time.
#
# IMPORTANT: bump GYM_DATA_URL (and re-run scripts/packageGymDataRelease.sh)
# whenever gymData/ changes locally, e.g. after running
# scripts/ingestNeercContest.mjs - otherwise new problems won't reach
# production. Docker's build cache is keyed on this ARG's value, so
# changing it (not just the data behind an unchanged URL) is what
# correctly busts the cache for this layer.
ARG GYM_DATA_URL=https://github.com/enlorik/HDD/releases/download/gym-data-v1/gymData-v1.tar.gz
RUN curl -sL -o /tmp/gymData.tar.gz "${GYM_DATA_URL}" \
    && tar -xzf /tmp/gymData.tar.gz -C /app \
    && rm -f /tmp/gymData.tar.gz

# Run as a non-root user - this app has exactly one trusted operator, but
# there's no reason the Kotlin compile/run step needs root, so don't give
# it root.
RUN useradd --create-home --shell /bin/false hdd \
    && chown -R hdd:hdd /app
USER hdd

EXPOSE 3000
CMD ["node", "server.js"]
