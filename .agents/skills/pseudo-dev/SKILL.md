---
name: pseudo-dev
description: Lint, test, and build the Pseudo (AnonDesk) React + TypeScript + Vite pseudonymizer app.
---
# Pseudo Development Runbook

## Install Dependencies

```bash
npm install --legacy-peer-deps --no-audit --no-fund
```

## Verify TypeScript, Unit Tests, and Production Build

```bash
npm run lint
npx tsx --test src/utils/validators.test.ts src/utils/pseudonymizer.test.ts src/utils/windowsGenerator.test.ts
npm run build
```

All test data must be strictly synthetic (no real PII).
