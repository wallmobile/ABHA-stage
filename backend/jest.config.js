/** @type {import('jest').Config} */
module.exports = {
  rootDir: '.',
  setupFiles: ['<rootDir>/test/setup-env.ts'],
  testEnvironment: 'node',
  testMatch: ['<rootDir>/src/**/*.spec.ts', '<rootDir>/test/**/*.e2e-spec.ts'],
  transform: { '^.+\\.ts$': ['ts-jest', { diagnostics: { ignoreCodes: [151001] } }] },
  moduleFileExtensions: ['ts', 'js', 'json'],
  // e2e setup hashes several staff passwords; 5 s was too tight on a busy machine.
  testTimeout: 20000,
};
