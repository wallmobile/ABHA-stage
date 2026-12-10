// Checks our record encryption (src/abdm/hip/fidelius.ts) against NHA's Java reference tool, Fidelius CLI.
//
//   FIDELIUS_SRC=<folder with the upstream .java files> FIDELIUS_BC_JAR=<bcprov-jdk18on-*.jar> npm run fidelius:crosscheck
//
// FIDELIUS_SRC holds Utils.java, EncryptionController.java, DecryptionController.java and KeyPairGenController.java
// (https://github.com/mgrmtech/fidelius-cli). The small files in ./fidelius-crosscheck (constants, request classes and a
// command-line entry) are ours; the upstream sources are not copied into this repository.
// Needs a JDK 17+ (JAVA_HOME or on the PATH). Uses random keys and synthetic text only.
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';

const root = new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const src = process.env.FIDELIUS_SRC;
const bc = process.env.FIDELIUS_BC_JAR;
const upstream = ['Utils.java', 'EncryptionController.java', 'DecryptionController.java', 'KeyPairGenController.java'];
if (!src || !bc || !existsSync(bc) || upstream.some((f) => !existsSync(join(src, f)))) {
  console.error('Set FIDELIUS_SRC (folder with the upstream .java files) and FIDELIUS_BC_JAR (BouncyCastle bcprov jar).');
  process.exit(2);
}
const bin = (name) => (process.env.JAVA_HOME ? join(process.env.JAVA_HOME, 'bin', process.platform === 'win32' ? `${name}.exe` : name) : name);
const ours = join(root, 'scripts', 'fidelius-crosscheck');
const work = mkdtempSync(join(tmpdir(), 'hms-fidelius-'));
try {
  const layout = {
    'Utils.java': ['', src], 'Constants.java': ['', ours], 'Main.java': ['', ours],
    'EncryptionController.java': ['encryption', src], 'EncryptionRequest.java': ['encryption', ours], 'EncryptionResponse.java': ['encryption', ours],
    'DecryptionController.java': ['decryption', src], 'DecryptionRequest.java': ['decryption', ours], 'DecryptionResponse.java': ['decryption', ours],
    'KeyPairGenController.java': ['keypairgen', src], 'KeyMaterial.java': ['keypairgen', ours],
  };
  const files = [];
  for (const [file, [pkg, from]] of Object.entries(layout)) {
    const dir = join(work, 'src', 'com', 'mgrm', 'fidelius', pkg);
    mkdirSync(dir, { recursive: true });
    copyFileSync(join(from, file), join(dir, file));
    files.push(join(dir, file));
  }
  const classes = join(work, 'classes');
  mkdirSync(classes);
  const c = spawnSync(bin('javac'), ['-encoding', 'UTF-8', '-cp', bc, '-d', classes, ...files], { encoding: 'utf8' });
  if (c.status) { console.error(c.stdout, c.stderr); process.exit(1); }

  const jest = join(dirname(createRequire(join(root, 'package.json')).resolve('jest/package.json')), 'bin', 'jest.js');
  const r = spawnSync(process.execPath, [jest, '--runInBand', '--forceExit', 'src/abdm/hip/fidelius.java.spec.ts'], {
    cwd: root, stdio: 'inherit', env: { ...process.env, FIDELIUS_JAVA: bin('java'), FIDELIUS_CLASSPATH: [classes, bc].join(delimiter) },
  });
  process.exit(r.status ?? 1);
} finally {
  rmSync(work, { recursive: true, force: true });
}
