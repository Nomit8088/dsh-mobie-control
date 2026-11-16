import { runCommand } from './remote.mjs';

// Generic SSH diagnostics only; the Gateway no longer forwards mobile traffic.
const command = process.argv[2] || 'uname -a && whoami && which dsh || echo "no dsh in PATH"';
runCommand(command).then(({ code }) => {
  process.exitCode = code ?? 1;
}).catch((error) => {
  console.error('SSH connection failed:', error.message);
  process.exitCode = 1;
});
