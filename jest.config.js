/** @type {import('ts-jest').JestConfigWithTsJest} **/
module.exports = {
  testEnvironment: 'node',
  maxWorkers: 1,
  transform: {
    // type:check and build already check the entire project, including tests.
    '^.+.tsx?$': ['ts-jest', { isolatedModules: true }],
  },
}
