# The tools image for 2.0's one-off ECS tasks on 1.0's Aurora: migrate-aurora (2.0's migrations) and migrate-tenant
# (the 1.0 -> 2.0 copy). Node, psql and the scripts, without the web app. See docs/DEPLOY_2X_PRODUCTION_PLAN.md.
#
#   docker build -f scripts/aurora/Dockerfile -t forge2-tools .
#
# Built from the repo root. scripts/aurora/Dockerfile.dockerignore replaces the root .dockerignore for this build.
# The default command applies migrations; the copy overrides it, e.g.
#   ["scripts/legacy-migration/migrate-tenant.cjs", "plan", "--tenant", "...", "--org", "...", "--out", "s3://..."]

FROM node:22-bookworm-slim

# psql 15, matching Aurora PostgreSQL 15.
RUN apt-get update \
  && apt-get install -y --no-install-recommends postgresql-client-15 ca-certificates \
  && rm -rf /var/lib/apt/lists/*

# Amazon RDS's certificate authorities. With a root certificate present, libpq's sslmode=require also verifies the
# server's certificate chain (verify-ca); set <prefix>_SSLMODE=verify-full to check the host name too.
ADD --chmod=644 https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem /etc/ssl/certs/rds-global-bundle.pem
ENV PGSSLROOTCERT=/etc/ssl/certs/rds-global-bundle.pem

WORKDIR /app

# Secrets Manager for the database secrets; S3 for the copy's mapping file and reports. Same SDK release as the web
# app's S3 client.
RUN npm init -y >/dev/null \
  && npm install --omit=dev --no-audit --no-fund @aws-sdk/client-secrets-manager@3.1161.0 @aws-sdk/client-s3@3.1161.0 \
  && npm cache clean --force

# Same paths as in the repo, so the scripts' relative requires resolve.
COPY integration/aurora/00_platform_shim.sql integration/aurora/00_platform_shim.sql
COPY apps/web/supabase/migrations apps/web/supabase/migrations
# Every forge*Rules.ts, so a rules file the copy starts loading needs no Dockerfile change (tools-image.test.cjs).
COPY apps/web/src/lib/forge*Rules.ts apps/web/src/lib/
# The label renderer (and its QR encoder), whose layout and field readers the printing copy uses (port slice 32e).
COPY apps/web/src/lib/forgeLabelRender.ts apps/web/src/lib/forgeQrSvg.ts apps/web/src/lib/
COPY scripts/portability/sql.cjs scripts/portability/sql.cjs
COPY scripts/legacy-migration/migrate-tenant.cjs scripts/legacy-migration/forge1xMap.ts scripts/legacy-migration/evidence-store.cjs scripts/legacy-migration/catch-up.cjs scripts/legacy-migration/dockerPsqlSession.cjs scripts/legacy-migration/
COPY scripts/aurora/connection.cjs scripts/aurora/files.cjs scripts/aurora/migrate-aurora.cjs scripts/aurora/

USER node
ENTRYPOINT ["node", "--experimental-strip-types", "--no-warnings"]
CMD ["scripts/aurora/migrate-aurora.cjs"]
