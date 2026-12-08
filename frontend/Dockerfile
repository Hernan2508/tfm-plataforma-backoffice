FROM node:24.21.0-alpine@sha256:ebfe2f90462722a7a4de65e91990e97fe0d401c70e0e762c5b53302f905ec1c1 AS quality
WORKDIR /app
ENV SCARF_ANALYTICS=false
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
EXPOSE 5173
CMD ["npm", "run", "dev"]

FROM quality AS builder
ARG INC001_SOURCE_FINGERPRINT
RUN npm run build && node tools/dist-manifest.mjs

FROM nginxinc/nginx-unprivileged:stable-alpine@sha256:f5116ed4606f3eb015dd4a8e28cb9b351476dc0ad4bc6e9f93b19cec130cdf03 AS runtime
ENV NGINX_ENVSUBST_OUTPUT_DIR=/tmp \
    NGINX_ENVSUBST_FILTER=^TFM_PRIVATE_HOST$ \
    TFM_PRIVATE_HOST=""
COPY --from=builder /app/dist /opt/tfm-public
COPY --from=builder /app/build-evidence/dist-manifest.json /opt/tfm-build/dist-manifest.json
COPY nginx/default.conf.template /etc/nginx/templates/default.conf.template
COPY nginx/proxy-common.conf /etc/nginx/tfm-proxy-common.conf
EXPOSE 5173 5174
CMD ["nginx", "-c", "/tmp/default.conf", "-g", "daemon off;"]
