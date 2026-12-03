# HDD production image. User code is compiled and run on the isolated judge.
FROM node:22-slim AS build

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build

FROM node:22-slim

# Java runs only the organizer's trusted, prebuilt Gym checkers.
RUN apt-get update \
    && apt-get install -y --no-install-recommends openjdk-17-jre-headless curl ca-certificates \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY --from=build /app/dist ./dist
COPY server.js judge0.js localKotlinRunner.js judge0Remote.js outputNormalize.js kotlinLibrary.js cfStatementParser.js gymRunner.js ./

# gymData/ (the Gym feature's real NEERC test data) is NOT committed to git -
# it's a few hundred MB of static binary data that was making the repo's
# .git grow by ~200-400MB per contest-year batch, which only costs local
# clones (confirmed: Railway's own build process never materializes a real
# .git directory at all, so this never actually cost anything at deploy
# time - see docs/gym-test-data-storage-research.md). Instead it's
# published as a GitHub Release asset and fetched here at build time.
#
# Updating the release requires both URL and SHA-256 changes. The runtime
# uses the digest receipt to authorize export of this public NEERC bundle.
ARG GYM_DATA_URL=https://github.com/enlorik/HDD/releases/download/gym-data-v1/gymData-v1.tar.gz
ARG GYM_DATA_SHA256=21e3a3472916f1747ca2b0bd694f40aad7e5c71e1f526e40aec2aadffc6e0359
RUN curl --fail --show-error --location -o /tmp/gymData.tar.gz "${GYM_DATA_URL}" \
    && echo "${GYM_DATA_SHA256}  /tmp/gymData.tar.gz" | sha256sum -c - \
    && tar -xzf /tmp/gymData.tar.gz -C /app \
    && printf '%s\n' "${GYM_DATA_SHA256}" > /app/gymData/.archive-sha256 \
    && rm -f /tmp/gymData.tar.gz

# Keep the server and trusted checkers non-root, with read-only app files.
RUN useradd --create-home --shell /bin/false hdd
USER hdd

EXPOSE 3000
CMD ["node", "server.js"]
