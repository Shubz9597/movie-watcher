// This app's version and build number, stamped at build time by
// build-info.mjs. Build 0 is a local/development build: it never asks for
// updates.
declare const __TORWATCH_VERSION__: string | undefined;
declare const __TORWATCH_BUILD__: number | undefined;

export const APP_VERSION: string = typeof __TORWATCH_VERSION__ === 'string' ? __TORWATCH_VERSION__ : '0.0.0';
export const APP_BUILD: number = typeof __TORWATCH_BUILD__ === 'number' ? __TORWATCH_BUILD__ : 0;
