import { registerHooks } from 'node:module';

// The server image has no @napi-rs/canvas (server/Dockerfile copies only pdf.js's own build), so
// pdf.js warns as it loads. Loaded first (--import), this takes the package away here too.
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === '@napi-rs/canvas') throw new Error('Cannot find module @napi-rs/canvas');
    return next(specifier, context);
  },
});
