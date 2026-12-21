// Deliberate host fault after the original collector completed its full suite.
// All business stages run unchanged. No retry, synthetic report, or goal override.
await import('./run-file-budgeted-native.mjs');
process.exitCode=7;
