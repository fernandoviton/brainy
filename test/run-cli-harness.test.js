// The shared CLI harness (test/helpers/run-cli.js) must report what a real run
// would: a real process.exit stops at the first call, so nothing main()'s
// catch-all does afterwards (log "Error: ...", exit(1) again) may show up.
const { runCLI } = require('./helpers/run-cli');

// The shape of backend/cli.js's main(): everything runs inside a try whose
// catch logs the error and exits 1.
function cliLike(body) {
  return async () => {
    try {
      await body();
    } catch (err) {
      console.error(`Error: ${err.message}`);
      process.exit(1);
    }
  };
}

describe('runCLI harness', () => {
  test('stderr holds only what was printed before the first exit', async () => {
    const main = cliLike(() => {
      console.error('bad flag --priorty');
      process.exit(1);
    });

    const { errors, exitCode } = await runCLI(main, [], { join: true });

    expect(exitCode).toBe(1);
    expect(errors).toBe('bad flag --priorty');
  });

  test('an exit-1 path that prints nothing leaves stderr empty', async () => {
    const main = cliLike(() => process.exit(1));

    const { errors, exitCode } = await runCLI(main, []);

    expect(exitCode).toBe(1);
    expect(errors).toEqual([]);
  });

  test('the first exit code wins over the catch-all exit(1)', async () => {
    const main = cliLike(() => {
      console.log('Integrity check failed:');
      process.exit(2);
    });

    const { output, errors, exitCode } = await runCLI(main, []);

    expect(exitCode).toBe(2);
    expect(output).toEqual(['Integrity check failed:']);
    expect(errors).toEqual([]);
  });

  test('a real error is still reported through the catch-all', async () => {
    const main = cliLike(() => { throw new Error('network down'); });

    const { errors, exitCode } = await runCLI(main, []);

    expect(exitCode).toBe(1);
    expect(errors).toEqual(['Error: network down']);
  });

  test('an error that escapes main() fails the run instead of vanishing', async () => {
    const main = async () => { throw new Error('escaped'); };

    await expect(runCLI(main, [])).rejects.toThrow('escaped');
    expect(typeof console.error).toBe('function');
    expect(process.argv).not.toContain('backend/cli.js');
  });

  test('an inner catch that swallows the exit and prints fails the run', async () => {
    const main = cliLike(() => {
      try {
        console.error('bad value');
        process.exit(1);
      } catch (err) {
        console.error(`could not parse: ${err.message}`);
      }
      process.exit(1);
    });

    await expect(runCLI(main, [])).rejects.toThrow(/code ran after process\.exit\(1\)/);
  });

  test('an inner catch that swallows the exit and lets main() return fails the run', async () => {
    const main = cliLike(() => {
      try { process.exit(1); } catch (_) { /* swallowed */ }
    });

    await expect(runCLI(main, [])).rejects.toThrow(/main\(\) returned normally/);
  });

  test('a swallowed exit that is followed by a second exit fails the run', async () => {
    const main = cliLike(() => {
      try { process.exit(2); } catch (_) { /* swallowed */ }
      process.exit(1);
    });

    await expect(runCLI(main, [])).rejects.toThrow(/code ran after process\.exit\(2\)/);
  });

  test('process.exit() with no code exits with process.exitCode, or 0', async () => {
    const saved = process.exitCode;
    try {
      process.exitCode = undefined;
      const plain = await runCLI(cliLike(() => process.exit()), []);
      process.exitCode = 3;
      const preset = await runCLI(cliLike(() => process.exit()), []);
      expect([plain.exitCode, preset.exitCode]).toEqual([0, 3]);
    } finally {
      process.exitCode = saved;
    }
  });

  test('passes argv and piped stdin, then restores process state', async () => {
    const before = { exit: process.exit, isTTY: process.stdin.isTTY, on: process.stdin.on };
    let seen;
    const main = async () => {
      seen = { argv: process.argv.slice(2), isTTY: process.stdin.isTTY, chunks: [] };
      process.stdin.on('data', (c) => seen.chunks.push(c));
      process.stdin.on('end', () => {});
    };

    await runCLI(main, ['todo', 'list'], { stdin: 'piped' });

    expect(seen).toEqual({ argv: ['todo', 'list'], isTTY: false, chunks: ['piped'] });
    expect({ exit: process.exit, isTTY: process.stdin.isTTY, on: process.stdin.on }).toEqual(before);
  });
});
