# Production Dockerfile for Rego & PPSR Automation Dashboard
# Sole production HTTP surface: Express on port 3050 (see README.md).
FROM node:20-bookworm

# Install Python 3, pip, and utilities
RUN apt-get update && apt-get install -y \
    python3 \
    python3-pip \
    python3-venv \
    curl \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Copy package configuration
COPY package*.json ./

# Install Node dependencies
RUN npm ci

# Copy requirements configuration
COPY requirements.txt ./

# Setup Python virtual environment and install pip dependencies
RUN python3 -m venv venv && \
    ./venv/bin/pip install --no-cache-dir -r requirements.txt

# Configure Playwright to use a global browsers directory
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright

# Install Playwright browser binaries and system libraries
RUN npx playwright install --with-deps chromium

# Copy project workspace (secrets/data excluded via .dockerignore)
COPY . .

# Compile TypeScript → dist/...
RUN npm run build && npm prune --omit=dev

# Expose Express server port (sole production HTTP surface)
EXPOSE 3050

# Configure production environment variables
ENV NODE_ENV=production
ENV PATH="/app/venv/bin:$PATH"
# LOGIN_PASSWORD must be provided at runtime (not baked into the image)

# Unauthenticated readiness probe (no cookie required)
HEALTHCHECK --interval=30s --timeout=10s --start-period=60s --retries=3 \
    CMD curl -f http://localhost:3050/api/ready || exit 1

# Start application — path must match package.json "start" / tsc outDir
CMD ["node", "dist/server.js"]
