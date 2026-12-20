# 6529SEIZE ADMIN

API PORT: 4000

# Setup

## Install

```
npm ci
```

Include `vendor/admin-form-parser` with the manifests and build output on the PM2 host.
AdminJS 6 uses `@adminjs/express` 5, which loads form middleware from this private package.
Only the authenticated distribution route writes uploads to disk. Run `npm test` on Node 22 or newer
to exercise forms and uploads with a local test server and synthetic data.

## Build

```
npm run build
```

# Services

## LOCAL

```
npm run admin:local
```

## STAGING

```
npm run admin:dev
```

PM2

```
pm2 start npm --name=6529admin -- run admin:dev
```

## LIVE

```
npm run admin:prod
```

PM2

```
pm2 start npm --name=6529admin -- run admin:prod
```
