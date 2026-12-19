FROM node:20-slim
WORKDIR /app
COPY package.json tsconfig.json ./
RUN npm install --omit=dev --no-audit --no-fund
# Compiled ZK artifacts: proving keys, verifier keys, ZKIR and the generated
# TypeScript bindings. Produced by `compact compile` and committed to the repo
# so the image never has to compile at boot.
COPY contracts/ contracts/
COPY scripts/ scripts/
COPY src/ src/
EXPOSE 8000
CMD ["npx", "tsx", "src/index.ts"]
