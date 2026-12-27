const { spawnSync } = require('node:child_process');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');

function run(command, args) {
  const result = spawnSync(command, args, { stdio: 'inherit' });
  if (result.error) {
    throw result.error;
  }
  return result.status ?? 1;
}

function serve() {
  const certificate = ['dev-certs', 'https'];
  if (run('dotnet', [...certificate, '--check', '--trust']) !== 0 &&
      run('dotnet', [...certificate, '--trust']) !== 0) {
    throw new Error('Trust the ASP.NET localhost development certificate to continue.');
  }

  const directory = mkdtempSync(join(tmpdir(), 'steamapp-https-'));
  try {
    const cert = join(directory, 'localhost.pem');
    const key = join(directory, 'localhost.key');
    if (run('dotnet', [...certificate, '--export-path', cert, '--format', 'PEM', '--no-password']) !== 0) {
      throw new Error('Unable to export the local HTTPS certificate.');
    }

    const cli = join(__dirname, 'node_modules', '@angular', 'cli', 'bin', 'ng.js');
    return run(process.execPath, [cli, 'serve', '--ssl', '--ssl-cert', cert, '--ssl-key', key, ...process.argv.slice(2)]);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

process.exitCode = serve();
