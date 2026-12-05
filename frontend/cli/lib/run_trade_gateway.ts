const path = require('node:path');

const gateway = require(path.join(__dirname, '..', '..', '..', 'backend', 'execution', 'src', 'index.ts'));

Promise.resolve(gateway.main())
  .then(() => {
    process.exitCode = Number.isInteger(process.exitCode) ? process.exitCode : 0;
  })
  .catch((error) => {
    console.error(error && (error.stack || error.message) ? (error.stack || error.message) : error);
    process.exitCode = 1;
  });
