// Shared runCLI harness for the CLI tests: runs backend/cli.js's main() with
// the given argv, capturing stdout/stderr and intercepting process.exit.
//
// A real process.exit stops the process at the first call. The fake can only
// throw, and the throw unwinds into main()'s catch-all, which would log
// "Error: <message>" and call exit(1) again. That made every exit-1 path's
// stderr non-empty (and turned every exit code into 1) whatever the CLI really
// printed. So, like the real thing, the first exit is the one that counts: its
// code is the exit code, and stderr/stdout hold only what was printed before it.
//
// After the first exit the only thing main() may still do is that catch-all:
// print exactly "Error: process.exit(<code>) called" and exit(1). Anything
// else (other output, more exits, or main() returning normally) means an inner
// catch swallowed the exit and the CLI kept running, which a real exit would
// never allow, so runCLI rejects and the test fails.

class CliExit extends Error {
  constructor(code) {
    super(`process.exit(${code}) called`);
    this.name = 'CliExit';
    this.code = code;
  }
}

// main: the CLI's main(). args: argv after `node backend/cli.js`.
// Options:
//   stdin: text or bytes to deliver as piped stdin (isTTY = false)
//   tty:   set process.stdin.isTTY when no stdin is piped (e.g. true for an
//          interactive terminal, so --stdin sees no pipe)
//   join:  return output/errors as '\n'-joined strings instead of line arrays
// Resolves { output, errors, exitCode }; exitCode is 0 if exit was never called.
// process.exit() with no code exits with process.exitCode, or 0, as in Node.
function runCLI(main, args, { stdin, tty, join = false } = {}) {
  const saved = {
    argv: process.argv,
    exit: process.exit,
    log: console.log,
    error: console.error,
    isTTY: process.stdin.isTTY,
    on: process.stdin.on,
    setEncoding: process.stdin.setEncoding,
  };

  const output = [];
  const errors = [];
  let exitCode = 0;
  let exited = false;
  const afterExit = []; // what ran after the first exit, as [kind, value] pairs

  process.argv = ['node', 'backend/cli.js', ...args];
  console.log = (...a) => {
    if (exited) afterExit.push(['stdout', a.join(' ')]);
    else output.push(a.join(' '));
  };
  console.error = (...a) => {
    if (exited) afterExit.push(['stderr', a.join(' ')]);
    else errors.push(a.join(' '));
  };
  process.exit = (code) => {
    const resolved = code === undefined ? (process.exitCode ?? 0) : code;
    if (exited) afterExit.push(['exit', resolved]);
    else { exited = true; exitCode = resolved; }
    throw new CliExit(resolved);
  };

  // Nothing after the first exit, or exactly main()'s catch-all reacting to it.
  const swallowedExit = (returnedNormally) => {
    const catchAll = [['stderr', `Error: ${new CliExit(exitCode).message}`], ['exit', 1]];
    const ok = !returnedNormally
      && (afterExit.length === 0 || JSON.stringify(afterExit) === JSON.stringify(catchAll));
    if (ok) return null;
    return new Error(
      `code ran after process.exit(${exitCode}), which a real exit never allows: a catch that swallowed it, ` +
      `a finally that prints, or a catch that logs and re-throws around exiting code. ` +
      `After the exit: ${JSON.stringify(afterExit)}` +
      `${returnedNormally ? ', then main() returned normally' : ''}.`,
    );
  };

  if (stdin !== undefined) {
    process.stdin.isTTY = false;
    process.stdin.on = (event, cb) => {
      if (event === 'data') cb(stdin);
      if (event === 'end') cb();
      return process.stdin;
    };
    process.stdin.setEncoding = () => {};
  } else if (tty !== undefined) {
    process.stdin.isTTY = tty;
  }

  const restore = () => {
    process.argv = saved.argv;
    process.exit = saved.exit;
    console.log = saved.log;
    console.error = saved.error;
    if (stdin !== undefined || tty !== undefined) process.stdin.isTTY = saved.isTTY;
    if (stdin !== undefined) {
      process.stdin.on = saved.on;
      process.stdin.setEncoding = saved.setEncoding;
    }
  };

  return main()
    .then(() => true, (err) => {
      // The fake exit's throw is how main() stops; anything else escaped
      // main() for real and must fail the test rather than vanish.
      if (!(err instanceof CliExit)) { restore(); throw err; }
      return false;
    })
    .then((returnedNormally) => {
      restore();
      const swallowed = exited && swallowedExit(returnedNormally);
      if (swallowed) throw swallowed;
      return join
        ? { output: output.join('\n'), errors: errors.join('\n'), exitCode }
        : { output, errors, exitCode };
    });
}

module.exports = { runCLI, CliExit };
