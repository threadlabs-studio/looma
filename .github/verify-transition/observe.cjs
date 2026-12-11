const { writeSync } = require('node:fs');

function mark(event, code) {
  const observation = {
    event,
    at: new Date().toISOString(),
    pid: process.pid,
    node: process.version,
    code,
  };
  writeSync(1, 'verify-transition ' + JSON.stringify(observation) + '\n');
}

mark('start');
process.once('beforeExit', code => mark('beforeExit', code));
process.once('exit', code => mark('exit', code));
