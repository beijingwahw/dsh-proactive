// Alternate run with separate per-instance timing, reversing arm order once.
process.argv[3]='--meter';
await import('./run.mjs');
