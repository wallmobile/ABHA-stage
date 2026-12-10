import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ConfigService } from '@nestjs/config';
import { LocalEncryptedFileStore, detectContentType, safeFileName } from './file-store';

const KEY = Buffer.alloc(32, 7).toString('base64');
const config = (values: Record<string, string | undefined>) => ({ get: (k: string) => values[k] }) as unknown as ConfigService<never, true>;

describe('LocalEncryptedFileStore', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'hms-files-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const files = () => readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name));

  it('round-trips bytes and stores them encrypted, under a random name', async () => {
    const store = new LocalEncryptedFileStore(config({ FILE_STORAGE_DIR: dir, FILE_DATA_KEY: KEY }));
    const data = Buffer.from('%PDF-1.4 patient Ravi Kumar haemoglobin 13.5');
    const { key, sha256 } = await store.put(data);
    expect(key).toMatch(/^[0-9a-f-]{36}$/);
    expect(sha256).toHaveLength(64);
    expect(await store.get(key)).toEqual(data);
    const [file] = files();
    expect(file.endsWith(key)).toBe(true);
    expect(readFileSync(file).includes(Buffer.from('Ravi'))).toBe(false);
    expect(files().some((f) => f.endsWith('.tmp'))).toBe(false);
  });

  it('detects tampering and a file moved under another name', async () => {
    const store = new LocalEncryptedFileStore(config({ FILE_STORAGE_DIR: dir, FILE_DATA_KEY: KEY }));
    const a = await store.put(Buffer.from('first file'));
    const b = await store.put(Buffer.from('second file'));
    const [fa, fb] = [a.key, b.key].map((k) => files().find((f) => f.endsWith(k))!);
    writeFileSync(fa, readFileSync(fb));
    await expect(store.get(a.key)).rejects.toThrow();
    const raw = readFileSync(fb);
    raw[raw.length - 1] ^= 1;
    writeFileSync(fb, raw);
    await expect(store.get(b.key)).rejects.toThrow();
  });

  it('uses a different key from the ABDM field encryption, and refuses to work without a key', async () => {
    const fromAbdm = new LocalEncryptedFileStore(config({ FILE_STORAGE_DIR: dir, ABDM_DATA_KEY: KEY }));
    const own = new LocalEncryptedFileStore(config({ FILE_STORAGE_DIR: dir, FILE_DATA_KEY: Buffer.alloc(32, 9).toString('base64') }));
    const { key } = await fromAbdm.put(Buffer.from('x'));
    await expect(own.get(key)).rejects.toThrow();
    const none = new LocalEncryptedFileStore(config({ FILE_STORAGE_DIR: dir }));
    await expect(none.put(Buffer.from('x'))).rejects.toThrow('File storage is not configured');
  });

  it('never reads outside its folder', async () => {
    const store = new LocalEncryptedFileStore(config({ FILE_STORAGE_DIR: dir, FILE_DATA_KEY: KEY }));
    await expect(store.get('../../etc/passwd')).rejects.toThrow('Invalid storage key');
  });
});

describe('file checks', () => {
  it('recognises PDF, PNG and JPEG by their bytes only', () => {
    expect(detectContentType(Buffer.from('%PDF-1.7\n'))).toBe('application/pdf');
    expect(detectContentType(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]))).toBe('image/png');
    expect(detectContentType(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg');
    expect(detectContentType(Buffer.from('<html><script>alert(1)</script>'))).toBeNull();
    expect(detectContentType(Buffer.from('MZ\x90\x00'))).toBeNull();
  });

  it('makes names safe for storage and headers, with the real extension', () => {
    expect(safeFileName('C:\\Users\\x\\CBC "report".exe', 'application/pdf')).toBe('CBC _report_.pdf');
    expect(safeFileName('../../x-ray chest.PNG', 'image/png')).toBe('x-ray chest.png');
    expect(safeFileName(undefined, 'image/jpeg')).toBe('file.jpg');
    expect(safeFileName('रिपोर्ट.pdf', 'application/pdf')).toMatch(/^[\w.\- ]+\.pdf$/);
  });
});
